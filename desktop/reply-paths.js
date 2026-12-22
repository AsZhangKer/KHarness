const fs = require('node:fs/promises');
const path = require('node:path');

// Git Bash renders drive letters as /c/ rather than C:\ on Windows.
function localReplyTarget(input, cwd, platform = process.platform) {
  if (typeof input !== 'string' || !input || input.length > 4096 || /[\x00-\x1f]|^[\\/]{2}/.test(input)) return null;
  if (platform !== 'win32') {
    if (/^[A-Za-z]:|^\\/.test(input)) return null;
    if (path.posix.isAbsolute(input)) return path.posix.normalize(input);
    return typeof cwd === 'string' && cwd.startsWith('/') && !cwd.startsWith('//')
      ? path.posix.resolve(cwd, input) : null;
  }
  const gitBash = /^\/([A-Za-z])(?:\/(.*))?$/.exec(input);
  if (gitBash) input = `${gitBash[1].toUpperCase()}:\\${gitBash[2] || ''}`;
  const drive = /^[A-Za-z]:[\\/]/;
  const invalid = value => /[\x00-\x1f<>"|?*]/.test(value)
    || value.slice(drive.test(value) ? 2 : 0).includes(':')
    || /(?:^|[\\/])(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|[\\/]|$)/i.test(value.replace(drive, ''));
  if (invalid(input)) return null;
  if (drive.test(input)) return path.win32.normalize(input);
  if (/^[\\/]/.test(input) || typeof cwd !== 'string' || !drive.test(cwd) || invalid(cwd)) return null;
  return path.win32.resolve(cwd, input);
}

async function statLocalReplyTarget(input, cwd) {
  const target = localReplyTarget(input, cwd);
  if (!target) return null;
  try {
    const real = await fs.realpath(target);
    if (/^[\\/]{2}/.test(real)) return null;
    const stat = await fs.stat(real);
    return stat.isFile() || stat.isDirectory() ? { target, real, stat } : null;
  } catch { return null; }
}

module.exports = { localReplyTarget, statLocalReplyTarget };
