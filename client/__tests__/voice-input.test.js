import { describe, it, expect, vi } from 'vitest';
import {
  pickRecorderMime,
  voiceFileInfo,
  buildVoiceForm,
  voiceInputError,
  formatVoiceTime,
  createVoiceRecorder,
} from '../src/utils/voice-input';

describe('语音输入工具', () => {
  it('优先选择浏览器支持的 webm/opus 录音类型', () => {
    expect(pickRecorderMime((m) => m === 'audio/webm' || m === 'audio/ogg;codecs=opus')).toBe('audio/webm');
    expect(pickRecorderMime((m) => m === 'audio/mp4')).toBe('audio/mp4');
    expect(pickRecorderMime(() => false)).toBe('');
    expect(pickRecorderMime(() => { throw new Error('bad'); })).toBe('');
  });

  it('按 MIME 生成正确扩展名与上传文件名', () => {
    expect(voiceFileInfo('audio/webm;codecs=opus')).toEqual({ ext: 'webm', mime: 'audio/webm' });
    expect(voiceFileInfo('audio/ogg;codecs=opus').ext).toBe('ogg');
    expect(voiceFileInfo('audio/mp4').ext).toBe('m4a');
    expect(voiceFileInfo('').ext).toBe('webm');
    const form = buildVoiceForm(new Blob(['abc'], { type: 'audio/ogg;codecs=opus' }), 'audio/ogg;codecs=opus');
    const file = form.get('file');
    expect(file).toBeTruthy();
    expect(file.name).toBe('voice.ogg');
  });

  it('把常见录音错误转成可读提示', () => {
    expect(voiceInputError({ code: 'unsupported' })).toContain('不支持麦克风录音');
    expect(voiceInputError({ name: 'NotAllowedError' })).toContain('麦克风权限被拒绝');
    expect(voiceInputError({ name: 'NotFoundError' })).toContain('没有找到可用的麦克风');
    expect(voiceInputError({ name: 'NotReadableError' })).toContain('被其他程序占用');
    expect(voiceInputError({ message: '设备故障' })).toBe('设备故障');
  });

  it('格式化录音时长', () => {
    expect(formatVoiceTime(0)).toBe('0:00');
    expect(formatVoiceTime(65)).toBe('1:05');
  });

  it('录音器启动、产出 Blob 并释放音轨', async () => {
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] };
    const getUserMedia = vi.fn(async () => stream);
    class FakeRecorder {
      static isTypeSupported(t) { return t === 'audio/webm;codecs=opus'; }
      constructor(s, opts) {
        this.stream = s;
        this.mimeType = opts?.mimeType || 'audio/webm';
        this.state = 'inactive';
      }
      start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['recorded-audio'], { type: this.mimeType }) });
        this.onstop?.();
      }
    }
    const rec = createVoiceRecorder({ mediaDevices: { getUserMedia }, Recorder: FakeRecorder });
    const info = await rec.start();
    expect(info.mimeType).toBe('audio/webm;codecs=opus');
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({
      audio: expect.objectContaining({ channelCount: 1 }),
      video: false,
    }));
    expect(rec.state).toBe('recording');
    const blob = await rec.stop();
    expect(blob.size).toBeGreaterThan(0);
    expect(blob.type).toBe('audio/webm;codecs=opus');
    expect(trackStop).toHaveBeenCalledTimes(1);
  });

  it('取消录音会停止音轨并丢弃内容', async () => {
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] };
    class FakeRecorder {
      static isTypeSupported() { return false; }
      constructor() { this.mimeType = 'audio/webm'; this.state = 'inactive'; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.onstop?.(); }
    }
    const rec = createVoiceRecorder({ mediaDevices: { getUserMedia: async () => stream }, Recorder: FakeRecorder });
    await rec.start();
    rec.cancel();
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(rec.state).toBe('inactive');
  });

  it('没有麦克风 API 时给出不支持错误', async () => {
    const rec = createVoiceRecorder({ mediaDevices: {}, Recorder: undefined });
    await expect(rec.start()).rejects.toMatchObject({ code: 'unsupported' });
  });
});
