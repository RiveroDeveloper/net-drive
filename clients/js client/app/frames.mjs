// PTT messages: PTT + action (12) + data (150) + END, 168 bytes, padded with spaces.
const SIZE = 168;

export function encode(action, data = '') {
  const bytes = new Uint8Array(SIZE).fill(32);
  const text = new TextEncoder();
  bytes.set(text.encode('PTT'), 0);
  bytes.set(text.encode(action).subarray(0, 12), 3);
  bytes.set(text.encode(data).subarray(0, 150), 15);
  bytes.set(text.encode('END'), 165);
  return bytes;
}

/** Messages may arrive joined or in pieces: push() returns the complete ones, as text. */
export class FrameReader {
  pending = '';

  push(text) {
    this.pending += text;
    const frames = [];
    for (;;) {
      const start = this.pending.indexOf('PTT');
      if (start < 0) { this.pending = this.pending.slice(-2); return frames; }
      this.pending = this.pending.slice(start);
      if (this.pending.length < SIZE) return frames;
      const frame = this.pending.slice(0, SIZE);
      const valid = frame.endsWith('END');
      this.pending = this.pending.slice(valid ? SIZE : 3);
      if (valid) frames.push(frame);
    }
  }
}

export const decode = (frame) => ({ action: frame.slice(3, 15).trim(), data: frame.slice(15, 165).trim() });
