// The form of one entry of a kept store (kept-store.ts): a small header with the key, the lengths and a checksum,
// then the bytes, optionally gzip-compressed. Reading checks all of it, so a truncated, corrupt or foreign entry (or
// another key whose name collided) is a miss, never wrong bytes. Plain arithmetic and the streams of the platform;
// runs in Node as it is.
//
// Layout, little endian:
//   u32 magic 'WHK1' | u8 flags (bit 0: gzip) | u8 × 3 zero | u32 key length | u32 raw length | u32 stored length |
//   u32 checksum (FNV-1a over the raw bytes) | key (UTF-8) | stored bytes
//
// The checksum covers the raw bytes (after unpacking). The header is checked field by field: the magic, no flag bit
// but gzip, the three reserved bytes zero, the key equal to the one asked for, and the lengths matching the entry and
// the unpacked bytes. Any other damage of the header is therefore a miss as well.

const MAGIC = 0x314b4857; // 'WHK1'
const HEADER = 24;
const FLAG_GZIP = 1;

/** FNV-1a, 32 bits, over bytes. */
export function checksum32(bytes: Uint8Array, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A file name for a key: two 32-bit hashes in hex (the key itself is in the entry and checked on reading). */
export function entryName(key: string): string {
  const b = encoder.encode(key);
  const a = checksum32(b).toString(16).padStart(8, '0');
  const c = checksum32(b, 0x050c5d1f).toString(16).padStart(8, '0');
  return `${a}${c}`;
}

/** Can entries be gzip-compressed here (`CompressionStream` and `DecompressionStream` exist)? */
export function gzipAvailable(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(out);
}

/** The stored form of `bytes` under `key`; gzip only where the platform has it (otherwise stored as they are). */
export async function packEntry(key: string, bytes: Uint8Array, gzip: boolean): Promise<Uint8Array> {
  const k = encoder.encode(key);
  const zipped = gzip && gzipAvailable();
  const body = zipped ? await through(bytes, new CompressionStream('gzip')) : bytes;
  const out = new Uint8Array(HEADER + k.length + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC, true);
  v.setUint8(4, zipped ? FLAG_GZIP : 0);
  v.setUint32(8, k.length, true);
  v.setUint32(12, bytes.length, true);
  v.setUint32(16, body.length, true);
  v.setUint32(20, checksum32(bytes), true);
  out.set(k, HEADER);
  out.set(body, HEADER + k.length);
  return out;
}

/** The key an entry states, or null when its header is not one of ours. */
export function entryKey(stored: Uint8Array): string | null {
  if (stored.length < HEADER) return null;
  const v = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
  if (v.getUint32(0, true) !== MAGIC) return null;
  const kl = v.getUint32(8, true);
  if (HEADER + kl > stored.length) return null;
  return decoder.decode(stored.subarray(HEADER, HEADER + kl));
}

/** The bytes of an entry for `key`, or null when it is truncated, corrupt, for another key or cannot be unpacked. */
export async function unpackEntry(key: string, stored: Uint8Array): Promise<Uint8Array | null> {
  try {
    if (entryKey(stored) !== key) return null;
    const v = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
    const flags = v.getUint8(4);
    if ((flags & ~FLAG_GZIP) !== 0 || v.getUint8(5) !== 0 || v.getUint8(6) !== 0 || v.getUint8(7) !== 0) return null;
    const kl = v.getUint32(8, true);
    const raw = v.getUint32(12, true);
    const len = v.getUint32(16, true);
    const sum = v.getUint32(20, true);
    if (HEADER + kl + len !== stored.length) return null;
    const body = stored.subarray(HEADER + kl);
    let bytes: Uint8Array;
    if (flags & FLAG_GZIP) {
      if (!gzipAvailable()) return null;
      bytes = await through(body, new DecompressionStream('gzip'));
    } else bytes = body.slice();
    if (bytes.length !== raw || checksum32(bytes) !== sum) return null;
    return bytes;
  } catch {
    return null;
  }
}
