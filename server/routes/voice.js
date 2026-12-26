// 模型 → 语音：注册兼容 /v1/audio/transcriptions 的语音模型，并提供输入框转写接口。
const express = require('express');
const multer = require('multer');
const { db } = require('../database');
const { ok, fail, wrap } = require('../utils/respond');
const { sanitizeText } = require('../utils/sanitize');
const speech = require('../utils/speech');

const router = express.Router();

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});

function activeIdRaw() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'voice_model_row_id'").get();
    const id = parseInt(row?.value, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch (e) { return null; }
}

function activeRow() {
  const id = activeIdRaw();
  let row = id ? db.prepare('SELECT * FROM ai_voice_models WHERE id = ?').get(id) : null;
  if (!row) row = db.prepare('SELECT * FROM ai_voice_models ORDER BY id ASC LIMIT 1').get();
  return row || null;
}

function setActive(id) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('voice_model_row_id', ?) " +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP'
  ).run(String(id ?? ''));
}

function validateVoiceModelBody(body) {
  const b = body || {};
  const modelId = sanitizeText(String(b.model_id ?? ''), 120);
  if (!modelId) return { error: '请填写模型 ID' };
  const name = sanitizeText(String(b.name ?? ''), 80) || modelId;
  const baseUrl = String(b.base_url ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/\S+$/i.test(baseUrl) || baseUrl.length > 400) {
    return { error: 'Base URL 格式不正确（需以 http(s):// 开头，填到 /v1，或直接填写完整转写地址）' };
  }
  const apiKey = String(b.api_key ?? '').trim();
  if (!apiKey) return { error: '请填写 API Key' };
  if (apiKey.length > 1000) return { error: 'API Key 过长（最多 1000 字符）' };

  const language = String(b.language ?? '').trim();
  if (language && (!/^[A-Za-z0-9-]{1,32}$/.test(language))) {
    return { error: '识别语言只能是简短代码（如 zh、en、ja），留空表示自动识别' };
  }
  const prompt = sanitizeText(String(b.prompt ?? ''), 1000);

  const proxyEnabled = b.proxy_enabled ? 1 : 0;
  let proxyHost = '';
  let proxyPort = 0;
  if (proxyEnabled) {
    proxyHost = sanitizeText(String(b.proxy_host ?? ''), 200);
    proxyPort = parseInt(b.proxy_port, 10);
    if (!proxyHost || !Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
      return { error: '启用代理时需填写正确的代理 IP 和端口（1-65535）' };
    }
  }
  return {
    value: {
      name,
      base_url: baseUrl,
      api_key: apiKey,
      model_id: modelId,
      language,
      prompt,
      proxy_enabled: proxyEnabled,
      proxy_host: proxyHost,
      proxy_port: proxyPort,
    },
  };
}

router.get('/models', wrap((req, res) => {
  const list = db.prepare('SELECT * FROM ai_voice_models ORDER BY id ASC').all().map((row) => {
    const { api_key: key, ...rest } = row;
    return { ...rest, has_key: !!key };
  });
  const active = activeRow();
  ok(res, { list, active_id: active?.id ?? null });
}));

router.post('/models', wrap((req, res) => {
  const v = validateVoiceModelBody(req.body);
  if (v.error) return fail(res, 400, v.error);
  const m = v.value;
  const result = db.prepare(
    'INSERT INTO ai_voice_models (name, base_url, api_key, model_id, language, prompt, proxy_enabled, proxy_host, proxy_port) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(m.name, m.base_url, m.api_key, m.model_id, m.language, m.prompt, m.proxy_enabled, m.proxy_host, m.proxy_port);
  const id = Number(result.lastInsertRowid);
  if (!activeIdRaw()) setActive(id);
  ok(res, { id, active_id: activeRow()?.id ?? id }, '已添加语音模型');
}));

router.put('/models/:id', wrap((req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的语音模型 ID');
  const existing = db.prepare('SELECT * FROM ai_voice_models WHERE id = ?').get(id);
  if (!existing) return fail(res, 404, '语音模型不存在');
  const body = { ...(req.body || {}) };
  if (!String(body.api_key ?? '').trim()) delete body.api_key;
  const v = validateVoiceModelBody({ ...existing, ...body });
  if (v.error) return fail(res, 400, v.error);
  const m = v.value;
  db.prepare(
    'UPDATE ai_voice_models SET name = ?, base_url = ?, api_key = ?, model_id = ?, language = ?, prompt = ?, proxy_enabled = ?, proxy_host = ?, proxy_port = ? WHERE id = ?'
  ).run(m.name, m.base_url, m.api_key, m.model_id, m.language, m.prompt, m.proxy_enabled, m.proxy_host, m.proxy_port, id);
  ok(res, { id, active_id: activeRow()?.id ?? null }, '已保存');
}));

router.delete('/models/:id', wrap((req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的语音模型 ID');
  const result = db.prepare('DELETE FROM ai_voice_models WHERE id = ?').run(id);
  if (!result.changes) return fail(res, 404, '语音模型不存在');
  if (activeIdRaw() === id) setActive(activeRow()?.id || '');
  ok(res, { active_id: activeRow()?.id ?? null }, '已删除语音模型');
}));

router.post('/models/:id/default', wrap((req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的语音模型 ID');
  const row = db.prepare('SELECT id FROM ai_voice_models WHERE id = ?').get(id);
  if (!row) return fail(res, 404, '语音模型不存在');
  setActive(id);
  ok(res, { active_id: id }, '已设为默认语音模型');
}));

router.post('/models/:id/test', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的语音模型 ID');
  const row = db.prepare('SELECT * FROM ai_voice_models WHERE id = ?').get(id);
  if (!row) return fail(res, 404, '语音模型不存在');
  const started = Date.now();
  try {
    const r = await speech.transcribe(row, {
      buffer: speech.silentWav(1),
      filename: 'test.wav',
      mime: 'audio/wav',
    }, { timeoutMs: 60000 });
    ok(res, { latency_ms: Date.now() - started, text: r.text }, r.text ? `接口可用：${r.text.slice(0, 40)}` : '接口可用');
  } catch (e) {
    fail(res, 502, `测试失败：${String(e.message || e).slice(0, 360)}`);
  }
}));

router.post('/transcribe', wrap(async (req, res) => {
  try {
    await new Promise((resolve, reject) => {
      audioUpload.single('file')(req, res, (err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    const msg = err?.code === 'LIMIT_FILE_SIZE' ? '录音文件最大 25MB，请缩短录音后再试' : '录音上传失败';
    return fail(res, 400, msg);
  }
  const file = req.file;
  if (!file || !file.buffer?.length) return fail(res, 400, '没有收到录音文件');
  const mime = String(file.mimetype || '').toLowerCase();
  if (!(mime.startsWith('audio/') || mime === 'video/webm' || mime === 'application/octet-stream')) {
    return fail(res, 400, '仅支持音频录音');
  }
  const row = activeRow();
  if (!row) return fail(res, 400, '还没有配置语音模型，请先在「模型 → 语音」添加语音模型');
  const started = Date.now();
  try {
    const r = await speech.transcribe(row, {
      buffer: file.buffer,
      filename: file.originalname || 'voice.webm',
      mime: file.mimetype || 'audio/webm',
    });
    ok(res, {
      text: r.text,
      model_id: row.model_id,
      model_name: row.name,
      latency_ms: Date.now() - started,
    });
  } catch (e) {
    fail(res, 502, `语音转写失败：${String(e.message || e).slice(0, 360)}`);
  }
}));

module.exports = router;
module.exports._internal = { validateVoiceModelBody, activeRow };
