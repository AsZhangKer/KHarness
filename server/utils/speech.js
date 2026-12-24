// 语音转写（OpenAI 兼容 /audio/transcriptions）的上游请求与响应解析。
// 语音模型独立存放在 ai_voice_models，不参与 Chat Completions 路由，也不出现在普通模型目录里。
const crypto = require('node:crypto');
const proxy = require('./proxy');

function trimBase(url) { return String(url || '').trim().replace(/\/+$/, ''); }

function transcriptionUrl(baseUrl) {
  const base = trimBase(baseUrl);
  if (/\/audio\/transcriptions$/i.test(base)) return base;
  return `${base}/audio/transcriptions`;
}

function cleanHeaderValue(raw, fallback = '') {
  const s = String(raw ?? '').replace(/[\r\n"\\]/g, '_').trim();
  return s || fallback;
}

// multipart/form-data：手工拼边界，避免不同 Node/undici 版本对 FormData 实例判定不一致。
function multipart(fields) {
  const boundary = '----KHarnessVoice' + crypto.randomBytes(12).toString('hex');
  const parts = [];
  for (const field of fields || []) {
    const name = cleanHeaderValue(field.name);
    const filename = field.filename ? cleanHeaderValue(field.filename, 'audio.webm') : '';
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
    if (filename) head += `; filename="${filename}"`;
    head += '\r\n';
    if (filename) head += `Content-Type: ${cleanHeaderValue(field.contentType, 'application/octet-stream')}\r\n`;
    head += '\r\n';
    parts.push(Buffer.from(head, 'utf8'));
    parts.push(Buffer.isBuffer(field.value) ? field.value : Buffer.from(String(field.value ?? ''), 'utf8'));
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

function buildTranscriptionRequest(row, audio, opts = {}) {
  const model = String(opts.model ?? row?.model_id ?? '').trim();
  if (!model) throw new Error('未填写语音模型 ID');
  if (!audio || !Buffer.isBuffer(audio.buffer) || !audio.buffer.length) throw new Error('录音内容为空');
  const base = trimBase(row?.base_url);
  if (!/^https?:\/\//i.test(base)) throw new Error('语音模型的 Base URL 无效');

  const fields = [
    {
      name: 'file',
      value: audio.buffer,
      filename: audio.filename || 'voice.webm',
      contentType: String(audio.mime || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream',
    },
    { name: 'model', value: model },
  ];
  const language = String(opts.language ?? row?.language ?? '').trim();
  if (language) fields.push({ name: 'language', value: language });
  const prompt = String(opts.prompt ?? row?.prompt ?? '').trim();
  if (prompt) fields.push({ name: 'prompt', value: prompt });

  const form = multipart(fields);
  return {
    url: transcriptionUrl(base),
    method: 'POST',
    headers: {
      Authorization: `Bearer ${String(row?.api_key || '')}`,
      Accept: 'application/json',
      'Content-Type': form.contentType,
    },
    body: form.body,
  };
}

function textFromObject(obj, depth = 0) {
  if (obj == null || depth > 4) return '';
  if (typeof obj === 'string') return obj;
  if (Array.isArray(obj)) return obj.map((item) => textFromObject(item, depth + 1)).join('');
  if (typeof obj !== 'object') return '';
  for (const key of ['text', 'transcript', 'transcription', 'content']) {
    if (typeof obj[key] === 'string') return obj[key];
  }
  if (typeof obj.delta === 'string') return obj.delta;
  if (typeof obj.result === 'string') return obj.result;
  for (const key of ['data', 'result', 'transcription']) {
    if (obj[key] && typeof obj[key] === 'object') {
      const nested = textFromObject(obj[key], depth + 1);
      if (nested) return nested;
    }
  }
  return '';
}

function parseTranscriptResponse(rawBody, contentType = '') {
  const raw = String(rawBody ?? '').trim();
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    return textFromObject(data).trim();
  } catch (e) { /* 有些兼容接口直接回纯文本 */ }
  if (/text\/event-stream/i.test(contentType) || /^data:/m.test(raw)) {
    const pieces = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = /^data:\s*(.*)$/i.exec(line.trim());
      if (!m || !m[1] || m[1] === '[DONE]') continue;
      try { pieces.push(textFromObject(JSON.parse(m[1]))); } catch (e) { /* 忽略非 JSON 的 SSE 帧 */ }
    }
    if (pieces.length) return pieces.join('').trim();
  }
  return raw;
}

function upstreamErrorMessage(rawBody, statusText = '') {
  const raw = String(rawBody || '').trim();
  if (raw) {
    try {
      const data = JSON.parse(raw);
      const error = data?.error ?? data;
      const msg = typeof error === 'string' ? error
        : (error?.message || error?.detail || error?.error_description || data?.message || '');
      if (msg) return String(msg).replace(/\s+/g, ' ').slice(0, 500);
    } catch (e) {
      const plain = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (plain) return plain.slice(0, 500);
    }
  }
  return String(statusText || '').slice(0, 200);
}

function silentWav(seconds = 1, sampleRate = 16000) {
  const samples = Math.max(1, Math.floor(sampleRate * Number(seconds || 1)));
  const data = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function transcribe(row, audio, opts = {}) {
  const request = buildTranscriptionRequest(row, audio, opts);
  const timeoutMs = Math.min(600000, Math.max(5000, Number(opts.timeoutMs) || 180000));
  const logRow = { ...row, provider_name: row?.name || '', display_name: row?.name || row?.model_id || '' };
  let resp;
  try {
    ({ resp } = await proxy.fetchViaProxy(logRow, request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
    }));
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error(`请求超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`);
    }
    throw new Error(`连接上游失败：${String(e?.message || e).slice(0, 300)}`);
  }
  const raw = await resp.text().catch(() => '');
  if (!resp.ok) {
    const detail = upstreamErrorMessage(raw, resp.statusText);
    throw Object.assign(
      new Error(`上游返回 HTTP ${resp.status}${detail ? `：${detail}` : ''}`),
      { upstreamStatus: resp.status }
    );
  }
  return { text: parseTranscriptResponse(raw, resp.headers.get('content-type') || '') };
}

module.exports = {
  transcriptionUrl,
  multipart,
  buildTranscriptionRequest,
  parseTranscriptResponse,
  upstreamErrorMessage,
  silentWav,
  transcribe,
};
