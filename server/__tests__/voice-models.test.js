import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const require = createRequire(import.meta.url);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-voice-'));
process.env.KH_DATA_DIR = path.join(home, 'data');
fs.mkdirSync(process.env.KH_DATA_DIR);
const { db, initDatabase } = require('../database');
initDatabase();
const voiceRouter = require('../routes/voice');
const settingsRouter = require('../routes/settings');
const speech = require('../utils/speech');

let local, upstream, host;
let requests = [];
let reply = { status: 200, body: { text: '你好，世界' }, type: 'json' };
const listen = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });

beforeAll(async () => {
  const fake = express();
  fake.post('/v1/audio/transcriptions', async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    requests.push({ headers: req.headers, body, url: req.url });
    if (reply.type === 'text') return res.type('text/plain').send(reply.body);
    res.status(reply.status).json(reply.body);
  });
  upstream = await listen(fake);
  const base = `http://127.0.0.1:${upstream.address().port}/v1`;
  const app = express();
  app.use(express.json());
  app.use('/api/voice', voiceRouter);
  app.use('/api/settings', settingsRouter);
  local = await listen(app);
  host = `http://127.0.0.1:${local.address().port}`;
});

afterAll(async () => {
  for (const s of [local, upstream]) if (s) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const BASE = () => `http://127.0.0.1:${upstream.address().port}/v1`;
const json = async (url, body, method = 'POST') => {
  const resp = await fetch(host + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { status: resp.status, body: await resp.json() };
};
const modelBody = (over = {}) => ({
  name: '语音一号',
  base_url: BASE(),
  api_key: 'voice-secret',
  model_id: 'gpt-4o-transcribe',
  language: 'zh',
  prompt: 'KHarness',
  ...over,
});

describe('语音转写请求与响应解析', () => {
  it('拼出 multipart/form-data，字段与鉴权头齐全', () => {
    const req = speech.buildTranscriptionRequest(
      { base_url: 'http://example.test/v1/', api_key: 'k', model_id: 'gpt-live-transcribe', language: 'zh', prompt: '专名' },
      { buffer: Buffer.from('audio-bytes'), filename: 'voice.webm', mime: 'audio/webm;codecs=opus' }
    );
    expect(req.url).toBe('http://example.test/v1/audio/transcriptions');
    expect(req.headers.Authorization).toBe('Bearer k');
    expect(req.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    const text = req.body.toString('utf8');
    expect(text).toContain('name="file"; filename="voice.webm"');
    expect(text).toContain('Content-Type: audio/webm');
    expect(text).toContain('name="model"\r\n\r\ngpt-live-transcribe');
    expect(text).toContain('name="language"\r\n\r\nzh');
    expect(text).toContain('name="prompt"\r\n\r\n专名');
  });

  it('允许直接填写完整 /audio/transcriptions 地址', () => {
    expect(speech.transcriptionUrl('https://api.example.com/v1/audio/transcriptions')).toBe('https://api.example.com/v1/audio/transcriptions');
    expect(speech.transcriptionUrl('https://api.example.com/v1/')).toBe('https://api.example.com/v1/audio/transcriptions');
  });

  it('兼容常见 JSON 形状、SSE 片段与纯文本', () => {
    expect(speech.parseTranscriptResponse('{"text":"你好"}')).toBe('你好');
    expect(speech.parseTranscriptResponse('{"transcript":"hello"}')).toBe('hello');
    expect(speech.parseTranscriptResponse('{"data":{"text":"嵌套"}}')).toBe('嵌套');
    expect(speech.parseTranscriptResponse('plain words')).toBe('plain words');
    expect(speech.parseTranscriptResponse('data: {"delta":"你"}\n\ndata: {"delta":"好"}\n\ndata: [DONE]\n', 'text/event-stream')).toBe('你好');
  });

  it('从上游错误 JSON 中提取可读原因', () => {
    expect(speech.upstreamErrorMessage('{"error":{"message":"Incorrect API key"}}', 'Unauthorized')).toBe('Incorrect API key');
    expect(speech.upstreamErrorMessage('<html>Bad Gateway</html>', 'Bad Gateway')).toBe('Bad Gateway');
  });
});

describe('模型 → 语音 注册与转写接口', () => {
  it('校验必填项并保存，首个模型自动设为默认', async () => {
    requests = [];
    const bad = await json('/api/voice/models', modelBody({ base_url: '', model_id: '' }));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('模型 ID');

    const first = await json('/api/voice/models', modelBody());
    expect(first.status).toBe(200);
    const firstId = first.body.data.id;
    expect(first.body.data.active_id).toBe(firstId);

    const list = await json('/api/voice/models', undefined, 'GET');
    expect(list.body.data.list).toHaveLength(1);
    expect(list.body.data.active_id).toBe(firstId);
    expect(list.body.data.list[0]).toMatchObject({ model_id: 'gpt-4o-transcribe', language: 'zh', prompt: 'KHarness' });

    const second = await json('/api/voice/models', modelBody({ name: '语音二号', model_id: 'gpt-live-transcribe' }));
    const secondId = second.body.data.id;
    expect(second.body.data.active_id).toBe(firstId);

    const madeDefault = await json(`/api/voice/models/${secondId}/default`, {});
    expect(madeDefault.status).toBe(200);
    expect(madeDefault.body.data.active_id).toBe(secondId);

    const settings = await json('/api/settings', { voice_model_row_id: String(secondId) }, 'PUT');
    expect(settings.status).toBe(200);
    const badSetting = await json('/api/settings', { voice_model_row_id: '999999' }, 'PUT');
    expect(badSetting.status).toBe(400);
  });

  it('测试接口向 /v1/audio/transcriptions 发送 wav 示例并返回延迟', async () => {
    requests = [];
    reply = { status: 200, body: { text: '示例' }, type: 'json' };
    const list = await json('/api/voice/models', undefined, 'GET');
    const id = list.body.data.active_id;
    const r = await json(`/api/voice/models/${id}/test`, {});
    expect(r.status).toBe(200);
    expect(r.body.data.text).toBe('示例');
    expect(Number.isInteger(r.body.data.latency_ms)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('/v1/audio/transcriptions');
    expect(requests[0].headers.authorization).toBe('Bearer voice-secret');
    const raw = requests[0].body.toString('utf8');
    expect(raw).toContain('name="file"; filename="test.wav"');
    expect(raw).toContain('Content-Type: audio/wav');
    expect(raw).toContain('name="model"\r\n\r\ngpt-live-transcribe');
    expect(raw).toContain('RIFF');
  });

  it('转写默认模型：上传 audio/webm 并解析上游文本；上游报错时返回可读 502', async () => {
    requests = [];
    reply = { status: 200, body: { text: '  转写结果  ' }, type: 'json' };
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('fake-webm-data')], { type: 'audio/webm;codecs=opus' }), 'voice.webm');
    const resp = await fetch(host + '/api/voice/transcribe', { method: 'POST', body: form, signal: AbortSignal.timeout(10000) });
    const body = await resp.json();
    expect(resp.status).toBe(200);
    expect(body.data.text).toBe('转写结果');
    expect(body.data.model_id).toBe('gpt-live-transcribe');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.toString('utf8')).toContain('filename="voice.webm"');
    expect(requests[0].body.toString('utf8')).toContain('gpt-live-transcribe');

    reply = { status: 401, body: { error: { message: 'Incorrect API key provided' } }, type: 'json' };
    const form2 = new FormData();
    form2.append('file', new Blob([Buffer.from('fake-webm-data')], { type: 'audio/webm' }), 'voice.webm');
    const r2 = await fetch(host + '/api/voice/transcribe', { method: 'POST', body: form2, signal: AbortSignal.timeout(10000) });
    const b2 = await r2.json();
    expect(r2.status).toBe(502);
    expect(b2.message).toContain('语音转写失败');
    expect(b2.message).toContain('HTTP 401');
    expect(b2.message).toContain('Incorrect API key provided');
  });

  it('纯文本响应也能转写；编辑与删除默认模型后自动顺延', async () => {
    reply = { status: 200, body: 'plain transcript', type: 'text' };
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('fake-ogg-data')], { type: 'audio/ogg' }), 'voice.ogg');
    const r = await fetch(host + '/api/voice/transcribe', { method: 'POST', body: form, signal: AbortSignal.timeout(10000) });
    expect((await r.json()).data.text).toBe('plain transcript');

    const list = (await json('/api/voice/models', undefined, 'GET')).body.data;
    const active = list.active_id;
    const target = list.list.find((m) => m.id !== active);
    const updated = await json(`/api/voice/models/${target.id}`, { ...target, name: '已改名', model_id: 'gpt-transcribe' }, 'PUT');
    expect(updated.status).toBe(200);

    const removed = await json(`/api/voice/models/${active}`, undefined, 'DELETE');
    expect(removed.status).toBe(200);
    expect(removed.body.data.active_id).toBe(target.id);
    const after = (await json('/api/voice/models', undefined, 'GET')).body.data;
    expect(after.list).toHaveLength(1);
    expect(after.list[0]).toMatchObject({ name: '已改名', model_id: 'gpt-transcribe' });
    expect(after.active_id).toBe(target.id);
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'voice_model_row_id'").get();
    expect(Number(setting.value)).toBe(target.id);
  });
});
