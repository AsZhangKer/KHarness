import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('桌面外壳与接口安全加固', () => {
  const main = read('desktop/main.js');
  const index = read('server/index.js');

  it('主窗口关闭 webviewTag，并拒绝运行期附加 webview', () => {
    expect(main).toContain('webviewTag: false');
    expect(main).not.toContain('webviewTag: true');
    expect(main).toContain("on('will-attach-webview'");
  });

  it('所有 ipcMain.handle 统一走来源校验', () => {
    expect(main).toContain('function handleIpc(');
    expect(main).toContain('trustedIpcSender(event)');
    expect(main).toMatch(/handleIpc\('kh:notify'/);
    expect(main).toMatch(/handleIpc\('kh:win'/);
    expect((main.match(/ipcMain\.handle\(/g) || []).length).toBe(1);
  });

  it('API 入口启用请求校验并移除全局 urlencoded', () => {
    expect(index).toContain("app.use('/api', require('./utils/request-guard').createApiGuard");
    expect(index).not.toContain('express.urlencoded');
    expect(index).not.toContain("app.set('trust proxy'");
  });
});
