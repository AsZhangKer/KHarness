import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-mcp-image-'));
process.env.KH_DATA_DIR = path.join(dir, 'data');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAQSURBVBhXY/jPwPCfARkAAB7zAf+x9MCaAAAAAElFTkSuQmCC';
const JPG = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8rZ55LmaSaaRpZZGLvI7EszE5JJPUmiiis6fwL0OvF/7xU/xP8z//2Q==';
const png = { type: 'image', mimeType: 'image/png', data: PNG };
const jpg = { type: 'resource', resource: { uri: 'file:///fixture.jpg', mimeType: 'image/jpg', blob: JPG } };
const requests = [];
let server, db, mcp, media, protocols, origin, toolName, modelId;

beforeAll(async () => {
  const express = require('express');
  const database = require('../database');
  database.initDatabase();
  db = database.db;
  mcp = require('../utils/mcp');
  media = require('../utils/shotfeed');
  protocols = require('../utils/protocols');
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.post('/mcp', (req, res) => {
    const { id, method } = req.body;
    if (id === undefined) return res.sendStatus(202);
    const result = method === 'initialize' ? { serverInfo: { name: 'fixture' } }
      : method === 'tools/list' ? { tools: [{ name: 'inspect', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
      : { content: [png, jpg, { type: 'text', text: '两张示例图' }] };
    res.json({ jsonrpc: '2.0', id, result });
  });
  app.post('/model/chat/completions', (req, res) => {
    requests.push(req.body);
    const afterTool = req.body.messages.some(m => m.role === 'tool');
    const delta = afterTool ? { content: '图片收到。' } : {
      tool_calls: [{ index: 0, id: 'images-1', type: 'function', function: { name: toolName, arguments: '{}' } }],
    };
    res.setHeader('Content-Type', 'text/event-stream');
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: afterTool ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  app.use('/api/ai', require('../routes/ai'));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const row = mcp.create({ name: 'vision_fixture', transport: 'http', url: `${origin}/mcp` });
  const connected = await mcp.connect(mcp.rowOf(row.id));
  [toolName] = connected.tools;
  const gate = require('../utils/toolgate');
  gate.upsert(toolName, true, {});
  const id = db.prepare('INSERT INTO ai_providers (name, base_url, api_key) VALUES (?, ?, ?)').run('fixture', `${origin}/model`, 'fixture').lastInsertRowid;
  modelId = Number(db.prepare("INSERT INTO ai_models (provider_id, model_id, display_name, tool_style) VALUES (?, 'vision', 'fixture', 'native')").run(id).lastInsertRowid);
});

afterAll(() => {
  mcp?.shutdownAll();
  server?.closeAllConnections();
  server?.close();
  db?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('外部 MCP 图片回喂', () => {
  it('PNG 和内嵌 JPEG 从 MCP 走到真实出站请求，前端和数据库不收到 Base64', async () => {
    const response = await fetch(`${origin}/api/ai/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(9000),
      body: JSON.stringify({ content: '查看图片', agent: true, model_row_id: modelId, cwd: dir }),
    });
    expect(response.ok).toBe(true);
    const stream = await response.text();
    const events = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    expect(events.filter(e => e.t === 'error')).toEqual([]);
    const result = events.find(e => e.t === 'tool_result' && e.name === toolName);
    expect(result?.output).toBe('两张示例图');
    expect(result?.image_token).toMatch(/^[a-f0-9]+$/);
    expect(stream).not.toContain(PNG);
    expect(stream).not.toContain(JPG);
    const preview = await fetch(`${origin}/api/ai/chat/image/${result.image_token}`);
    expect(preview.headers.get('content-type')).toContain('image/png');
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(Buffer.from(PNG, 'base64'));
    const toolPayload = requests.find(p => p.messages.some(m => m.role === 'tool'));
    const tool = toolPayload.messages.find(m => m.role === 'tool');
    expect(tool.tool_call_id).toBe('images-1');
    expect(typeof tool.content).toBe('string');
    const urls = toolPayload.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(p => p.type === 'image_url').map(p => p.image_url.url);
    expect(urls).toEqual([`data:image/png;base64,${PNG}`, `data:image/jpeg;base64,${JPG}`]);
    const saved = db.prepare("SELECT payload FROM ai_chat_parts WHERE kind = 'tool_result'").all();
    expect(saved.some(r => r.payload.includes(`[[img:${result.image_token}]]`))).toBe(true);
    expect(JSON.stringify(saved)).not.toMatch(/iVBORw0K|\/9j\/4AAQ/);
  }, 10000);

  it('坏图、超限、文件 URI 只有文字说明，不读取 URI 或挤掉有效图', () => {
    const images = [];
    const text = mcp.flattenResult({ content: [
      { ...png, data: 'x'.repeat(4 * Math.ceil(media.MAX_BYTES / 3) + 1) },
      { ...png, data: PNG.slice(0, 100) },
      { ...png, data: JPG },
      { ...png, data: 'not-base64!!!' },
      { ...jpg, resource: { ...jpg.resource, blob: undefined } },
      png, jpg, png,
    ] }, images);
    expect(images).toHaveLength(2);
    expect(text).toContain('超过单张 4 MB');
    expect(text).toContain('图片 Base64 数据无效');
    expect(text).toContain('不完整或与声明格式不符');
    expect(text).toContain('图片数据为空');
    expect(text).toContain('最多带 2 张图');
    expect(text).not.toContain(PNG);
    expect(text).not.toContain('file:///');
  });

  it('本地查看小 PNG/JPG 仍可用，并按实际格式标记改过扩展名的图片', () => {
    for (const [name, data, mime] of [['pixel.jpg', PNG, 'image/png'], ['pixel.png', JPG, 'image/jpeg']]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      const result = media.shotFromFile(file, url => { expect(url).toBe(`data:${mime};base64,${data}`); return 'abcd'; }, { allowAny: true });
      expect(result).toMatchObject({ token: 'abcd', mime });
    }
  });

  it('Anthropic 直接收到嵌在 tool_result 里的两张图片', () => {
    const messages = [
      { role: 'assistant', tool_calls: [{ id: 'c1', function: { name: 'inspect', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${JPG}` } },
      ] },
    ];
    const req = protocols.buildChatRequest({ api_style: 'anthropic', base_url: origin }, { model: 'fixture', messages });
    const receipt = req.body.messages[1].content[0];
    expect(receipt.type).toBe('tool_result');
    expect(receipt.content.map(p => p.source.media_type)).toEqual(['image/png', 'image/jpeg']);
  });
});
