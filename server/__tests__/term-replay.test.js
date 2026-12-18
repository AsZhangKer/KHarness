import { expect, test } from 'vitest';
import { outputFrame, terminalReplay } from '../utils/term-replay.js';

// The first two bytes are no longer in the cache. A UTF-8 glyph may span two frames.
const glyph = Buffer.from('中');
const session = { bytes: 5, bufferBytes: 3, chunks: [glyph.subarray(0, 1), glyph.subarray(1)] };

test('reconnection returns only bytes newer than Last-Event-ID', () => {
  expect(terminalReplay(session, '3')).toEqual({ resume: true, tail: glyph.subarray(1) });
  expect(terminalReplay(session, '5')).toEqual({ resume: true, tail: Buffer.alloc(0) });
  expect(outputFrame(5, glyph)).toBe('id: 5\ndata: {"t":"out","data":"5Lit"}\n\n');
});

test('first connection, expired offset and invalid offset use the retained snapshot', () => {
  for (const id of [undefined, '1', '7', '-2', '2.8']) {
    expect(terminalReplay(session, id)).toEqual({ resume: false, tail: glyph });
  }
});
