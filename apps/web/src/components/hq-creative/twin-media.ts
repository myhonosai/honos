import { HQ_CREATIVE_TWIN_LIMITS } from '@hon/contracts';

/** The recorder's output rate: 16 kHz mono 16-bit, so 25 seconds fits the 900 KiB voice limit (0724). */
export const TWIN_WAV_RATE = 16_000;

/** Resample mono samples to 16 kHz (linear) and write a 16-bit PCM WAV file. Samples are clamped to [-1, 1]. */
export function encodeTwinWav(samples: Float32Array, sampleRate: number): Uint8Array {
  if (!(sampleRate > 0)) throw new Error('rate');
  const ratio = sampleRate / TWIN_WAV_RATE;
  const count = Math.min(Math.floor(samples.length / ratio), HQ_CREATIVE_TWIN_LIMITS.recordSeconds * TWIN_WAV_RATE);
  const out = new Uint8Array(44 + count * 2), view = new DataView(out.buffer);
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, TWIN_WAV_RATE, true);
  view.setUint32(28, TWIN_WAV_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const at = i * ratio, lo = Math.floor(at), hi = Math.min(lo + 1, samples.length - 1), f = at - lo;
    const s = Math.max(-1, Math.min(1, (samples[lo] ?? 0) * (1 - f) + (samples[hi] ?? 0) * f));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

/** Average the channels of a decoded recording into one. */
export function monoOf(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const length = Math.min(...channels.map(c => c.length)), out = new Float32Array(length);
  for (const c of channels) for (let i = 0; i < length; i++) out[i]! += c[i]! / channels.length;
  return out;
}

/** Canonical base64 (no data: prefix) of bytes, in chunks so large recordings do not overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
