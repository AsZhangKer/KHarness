function outputFrame(bytes, buf) {
  return `id: ${bytes}\ndata: ${JSON.stringify({ t: 'out', data: buf.toString('base64') })}\n\n`;
}

function terminalReplay(session, lastEventId) {
  const oldest = session.bytes - session.bufferBytes;
  const offset = /^\d+$/.test(lastEventId || '') ? Number(lastEventId) : NaN;
  const resume = Number.isSafeInteger(offset) && offset >= oldest && offset <= session.bytes;
  const all = Buffer.concat(session.chunks, session.bufferBytes);
  return { resume, tail: resume ? all.subarray(offset - oldest) : all };
}

module.exports = { outputFrame, terminalReplay };
