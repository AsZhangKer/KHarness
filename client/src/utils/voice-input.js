// 输入框语音输入：浏览器录音（MediaRecorder）与上传表单构造。
// 录音格式优先 webm/opus，其他浏览器回退到 ogg / mp4，文件名与 MIME 一起交给上游 /audio/transcriptions。

export const VOICE_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

export function pickRecorderMime(isSupported) {
  const test = typeof isSupported === 'function' ? isSupported : () => false;
  let found = '';
  for (const mime of VOICE_MIME_CANDIDATES) {
    try {
      if (test(mime)) { found = mime; break; }
    } catch (e) { /* 某个浏览器识别该类型时报错就继续试下一个 */ }
  }
  return found;
}

export function voiceFileInfo(mime = '') {
  const base = String(mime || '').toLowerCase().split(';')[0].trim();
  if (base === 'audio/ogg') return { ext: 'ogg', mime: 'audio/ogg' };
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return { ext: 'm4a', mime: 'audio/mp4' };
  if (base === 'audio/wav' || base === 'audio/x-wav') return { ext: 'wav', mime: 'audio/wav' };
  if (base === 'audio/mpeg' || base === 'audio/mp3') return { ext: 'mp3', mime: 'audio/mpeg' };
  return { ext: 'webm', mime: base.startsWith('audio/') ? base : 'audio/webm' };
}

export function buildVoiceForm(blob, mime = '') {
  const info = voiceFileInfo(mime || blob?.type || '');
  const form = new FormData();
  form.append('file', blob, `voice.${info.ext}`);
  return form;
}

export function voiceInputError(err) {
  const code = String(err?.code || err?.name || '');
  if (code === 'unsupported' || code === 'NotSupportedError') {
    return '当前页面不支持麦克风录音（请使用桌面端，或通过 localhost / HTTPS 打开）';
  }
  if (code === 'NotAllowedError' || code === 'PermissionDeniedError' || code === 'SecurityError') {
    return '麦克风权限被拒绝，请在系统隐私设置中允许 KHarness 使用麦克风';
  }
  if (code === 'NotFoundError' || code === 'DevicesNotFoundError') return '没有找到可用的麦克风';
  if (code === 'NotReadableError' || code === 'TrackStartError') return '麦克风被其他程序占用或无法读取';
  return String(err?.message || '').trim() || '录音失败';
}

export function formatVoiceTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * 创建一次录音会话。start() 申请麦克风并开始录音；stop() 返回录好的 Blob；cancel() 立即停止并丢弃。
 * 依赖可注入，便于测试。
 */
export function createVoiceRecorder(opts = {}) {
  const mediaDevices = opts.mediaDevices ?? globalThis.navigator?.mediaDevices;
  const Recorder = opts.Recorder ?? globalThis.MediaRecorder;
  let stream = null;
  let recorder = null;
  let chunks = [];
  let mimeType = '';
  let stopPromise = null;

  function cleanup() {
    try {
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onerror = null;
      }
    } catch (e) { /* ignore */ }
    try { stream?.getTracks?.().forEach((t) => t.stop?.()); } catch (e) { /* ignore */ }
    stream = null;
  }

  async function start() {
    if (!mediaDevices?.getUserMedia || typeof Recorder !== 'function') {
      throw Object.assign(new Error('当前环境不支持录音'), { code: 'unsupported' });
    }
    stream = await mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    const picked = pickRecorderMime((m) => (typeof Recorder.isTypeSupported === 'function' ? Recorder.isTypeSupported(m) : false));
    try {
      recorder = picked ? new Recorder(stream, { mimeType: picked }) : new Recorder(stream);
    } catch (e) {
      if (!picked) { cleanup(); throw e; }
      recorder = new Recorder(stream);
    }
    mimeType = recorder.mimeType || picked || 'audio/webm';
    chunks = [];
    stopPromise = null;
    recorder.ondataavailable = (event) => {
      if (event?.data && event.data.size) chunks.push(event.data);
    };
    recorder.start(250);
    return { mimeType };
  }

  function stop() {
    if (!recorder) return Promise.resolve(new Blob([], { type: mimeType || 'audio/webm' }));
    if (stopPromise) return stopPromise;
    stopPromise = new Promise((resolve, reject) => {
      const current = recorder;
      const finish = () => {
        const type = current.mimeType || mimeType || 'audio/webm';
        cleanup();
        try { resolve(new Blob(chunks, { type })); } catch (e) { reject(e); }
      };
      if (current.state === 'inactive') { finish(); return; }
      current.onstop = finish;
      current.onerror = (event) => {
        cleanup();
        reject(event?.error || new Error('录音中断'));
      };
      try { current.stop(); } catch (e) { cleanup(); reject(e); }
    });
    return stopPromise;
  }

  function cancel() {
    try {
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.stop();
      }
    } catch (e) { /* ignore */ }
    cleanup();
  }

  return { start, stop, cancel, get state() { return recorder?.state || 'inactive'; } };
}
