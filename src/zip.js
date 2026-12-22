// ZIP bez komprese, posílaný průběžně: v paměti je vždy jen jeden soubor (fotky už komprimované jsou).
const enc = new TextEncoder();
const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function record(size, fields) {
  const b = new Uint8Array(size), v = new DataView(b.buffer);
  let o = 0;
  for (const [len, val] of fields) { if (len === 2) v.setUint16(o, val, true); else v.setUint32(o, val, true); o += len; }
  return b;
}

// files: async iterátor { name, data: Uint8Array }. Názvy jsou v UTF-8 (příznak 0x800).
async function* zipChunks(files, date) {
  const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5), day = ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const central = [];
  let offset = 0;
  for await (const { name, data } of files) {
    const n = enc.encode(name), crc = crc32(data);
    const common = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, day], [4, crc], [4, data.length], [4, data.length], [2, n.length], [2, 0]];
    yield record(30, [[4, 0x04034b50], ...common]);
    yield n;
    yield data;
    central.push(record(46, [[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), n);
    offset += 30 + n.length + data.length;
  }
  let size = 0;
  for (const c of central) { size += c.length; yield c; }
  yield record(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, central.length / 2], [2, central.length / 2], [4, size], [4, offset], [2, 0]]);
}

export function zipStream(files) {
  const it = zipChunks(files, new Date());
  return new ReadableStream({
    async pull(ctl) {
      const { done, value } = await it.next();
      if (done) ctl.close(); else if (value.length) ctl.enqueue(value);
      else await this.pull(ctl);
    },
    async cancel() { await it.return(); },
  });
}
