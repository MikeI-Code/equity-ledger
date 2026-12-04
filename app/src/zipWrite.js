// A minimal ZIP writer (stored entries, no compression, no ZIP64). Pure: files in, bytes out. Used for the appraiser
// package; the reader in ocfImport.js can open what this writes.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

// files: { 'name.txt': 'text' | Uint8Array }. date: 'YYYY-MM-DD' stamped on every entry (default 1980-01-01, the ZIP epoch).
export function zipStore(files, date = '1980-01-01') {
  const enc = new TextEncoder();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) || [0, 1980, 1, 1];
  const dosDate = (Math.max(1980, +m[1]) - 1980) << 9 | (+m[2]) << 5 | (+m[3]), dosTime = 0;
  const parts = [], central = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    if (/^[\\/]|\.\.|:/.test(name)) throw new Error(`Unsafe file name in zip: ${name}`);
    const nb = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true); local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, nb.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nb, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true);
    cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true); cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, nb.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nb);
    offset += 30 + nb.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0), count = Object.keys(files).length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0)); let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}
