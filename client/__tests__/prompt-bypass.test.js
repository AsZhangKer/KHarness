import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('/prompt-bypass（/pb）忽略系统提示词', () => {
  const store = read('client/src/features/chat/chatStore.js');
  const composer = read('client/src/features/chat/ChatComposer.vue');
  const message = read('client/src/features/chat/ChatMessage.vue');
  const ai = read('server/routes/ai.js');
  const history = read('server/utils/chat-history.js');
  const database = read('server/database.js');

  it('输入框补全包含 /prompt-bypass 与简写 /pb', () => {
    expect(composer).toContain("name: 'prompt-bypass'");
    expect(composer).toContain("name: 'pb'");
  });

  it('发送时识别 /pb 前缀、从消息正文剥掉命令并带上 prompt_bypass', () => {
    expect(store).toMatch(/const m = \/\^\\\/\(\?:prompt-bypass\|pb\)/);
    expect(store).toContain('prompt_bypass: bypassSystem || undefined');
    expect(store).toMatch(/pushMessage\(\{ role: 'user', content: preview, prompt_bypass: bypassSystem \? 1 : 0 \}\)/);
    expect(store).toContain('bypassSystem: item.bypassSystem');
  });

  it('服务端丢弃系统提示词、不进入工具循环，并把标记随消息持久化', () => {
    expect(ai).toContain('const promptBypass = !continueMode && req.body?.prompt_bypass === true;');
    expect(ai).toContain('const agent = !promptBypass && !!req.body?.agent;');
    expect(ai).toMatch(/const plainAgentsBlock = async \(\) => \{\s*if \(promptBypass\) \{ setTurnContext\(\{\}\); return '';/);
    expect(ai).toContain('insertUserMsg.run(chatId, content, userSpeaker, promptBypass ? 1 : 0,');
    expect(ai).toContain('user_prompt_bypass: promptBypass ? 1 : 0');
    expect(database).toContain('ALTER TABLE ai_chat_messages ADD COLUMN prompt_bypass INTEGER DEFAULT 0');
    expect(history).toContain('msg.prompt_bypass');
  });

  it('消息旁展示黄色感叹号与「不含系统提示词」', () => {
    expect(message).toContain('v-if="promptBypass" class="bypass-mark"');
    expect(message).toContain('不含系统提示词');
    expect(message).toMatch(/\.bypass-mark \{[^}]*color:\s*var\(--warn\)/);
  });
});
