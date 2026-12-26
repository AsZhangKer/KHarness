import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('模型 → 语音 与输入框语音按钮接线', () => {
  const router = read('client/src/router/index.js');
  const shell = read('client/src/layouts/AppShell.vue');
  const voicePage = read('client/src/features/voice/VoiceModelsPage.vue');
  const composer = read('client/src/features/chat/ChatComposer.vue');
  const chatPage = read('client/src/features/chat/ChatPage.vue');
  const prefs = read('client/src/stores/prefs.js');
  const settings = read('server/routes/settings.js');
  const db = read('server/database.js');
  const index = read('server/index.js');

  it('侧栏「模型」分组下新增独立的「语音」入口与路由', () => {
    expect(router).toMatch(/path:\s*'\/voice'/);
    expect(shell).toMatch(/\{\s*to:\s*'\/voice',\s*label:\s*'语音模型',\s*icon:\s*'fas fa-microphone'\s*\}/);
  });

  it('语音模型页独立注册 /audio/transcriptions 模型（不进普通模型目录）', () => {
    expect(voicePage).toContain('voiceApi.getModels');
    expect(voicePage).toContain('voiceApi.createModel');
    expect(voicePage).toContain('voiceApi.setDefault');
    expect(voicePage).toContain('form.model_id');
    expect(voicePage).toContain('form.base_url');
    expect(voicePage).toContain('gpt-live-transcribe');
    expect(voicePage).toContain('设为默认');
  });

  it('输入框有语音按钮：点击开始/停止录音，转写结果插入输入框', () => {
    expect(composer).toContain('voice-btn');
    expect(composer).toContain('fa-microphone');
    expect(composer).toContain('@click="toggleVoice"');
    expect(composer).toContain('voiceApi.transcribe(buildVoiceForm(blob))');
    expect(composer).toContain('createVoiceRecorder');
    expect(composer).toContain('insertTranscript(text)');
    expect(composer).toContain("emit('open-voice-models')");
    expect(composer).toContain('voiceState === \'recording\'');
    expect(chatPage).toContain('@open-voice-models="router.push(\'/voice\')"');
  });

  it('默认语音模型存入设置，前后端白名单与校验一致', () => {
    expect(db).toMatch(/CREATE TABLE IF NOT EXISTS ai_voice_models/);
    expect(settings).toMatch(/voice_model_row_id:\s*v\s*=>/);
    expect(prefs).toMatch(/voiceModelId:\s*''/);
    expect(prefs).toContain("voiceModelId: 'voice_model_row_id'");
    expect(prefs).toContain('state.voiceModelId =');
    expect(index).toContain("app.use('/api/voice', require('./routes/voice'));");
  });
});
