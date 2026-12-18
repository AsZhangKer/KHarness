const { execFile } = require('node:child_process');

function exited(child) {
  return child.exitCode != null || child.signalCode != null;
}

function waitForExit(child, ms) {
  if (exited(child)) return Promise.resolve(true);
  return new Promise(resolve => {
    const finish = (gone) => {
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(gone);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(exited(child)), ms);
    child.once('exit', onExit);
  });
}

async function terminateTree(child, platform) {
  if (exited(child)) return true;
  const done = waitForExit(child, 8500);
  if (platform === 'win32') {
    await new Promise(resolve => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }, resolve));
  } else {
    try { child.kill('SIGKILL'); } catch { /* exit may have raced the signal */ }
  }
  return done;
}

async function stopOwnedServer(child, { url, token, platform, log, request = fetch, graceMs = 12000, force = terminateTree }) {
  if (!child?.pid || exited(child)) return true;
  const gone = waitForExit(child, url && token ? graceMs : 1000);
  if (url && token) {
    // An HTTP ack is not an exit; use the child handle as the source of truth.
    Promise.resolve().then(() => request(`${url}/api/desktop/shutdown`, {
      method: 'POST', headers: { 'x-kh-shutdown-token': token }, signal: AbortSignal.timeout(2000),
    })).then(res => log(`shutdown ack=${res.status}`), error => log(`shutdown request failed: ${error.message}`));
  } else if (child.connected) {
    child.disconnect();
  }
  if (await gone) return true;
  log(`forcing server process tree shutdown, pid=${child.pid}`);
  return force(child, platform);
}

module.exports = { stopOwnedServer, terminateTree };
