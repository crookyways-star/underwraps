// Word 97–2003 stores consecutive character ranges in a piece table.
importScripts('./vendor/cfb.js');
self.onmessage = ({ data }) => {
  try {
    if (data[0] !== 0xd0 || data[1] !== 0xcf) throw Error();
    const file = CFB.read(data, { type: 'array' });
    const stream = (name) => new Uint8Array(CFB.find(file, name).content);
    const word = stream('WordDocument');
    const fib = new DataView(word.buffer);
    const flags = fib.getUint16(10, true);
    if (flags & 0x100 || fib.getUint16(0, true) !== 0xa5ec) throw Error();
    const table = stream(flags & 0x200 ? '1Table' : '0Table');
    const view = new DataView(table.buffer);
    let offset = fib.getUint32(418, true);
    while (table[offset] === 1) offset += 3 + view.getUint16(offset + 1, true);
    if (table[offset] !== 2) throw Error();
    const count = (view.getUint32(offset + 1, true) - 4) / 12;
    if (!Number.isInteger(count) || count < 1 || count > 10000) throw Error();
    const start = offset + 5,
      end = fib.getUint32(76, true);
    if (end > 100000) throw Error();
    let text = '';
    for (let i = 0; i < count; i++) {
      const cp = view.getUint32(start + 4 * i, true);
      if (cp >= end) break;
      const next = Math.min(end, view.getUint32(start + 4 * i + 4, true));
      if (next < cp || text.length + next - cp > 100000) throw Error();
      const piece = view.getUint32(start + 4 * (count + 1) + 8 * i + 2, true);
      const compressed = piece & 0x40000000;
      const pos = (piece & 0x3fffffff) / (compressed ? 2 : 1);
      const bytes = word.subarray(
        pos,
        pos + (next - cp) * (compressed ? 1 : 2),
      );
      text += new TextDecoder(compressed ? 'windows-1252' : 'utf-16le').decode(
        bytes,
      );
    }
    self.postMessage(
      text
        .replace(
          /\x13[^\x14]*?HYPERLINK\s+"([^"]+)"[^\x14]*\x14([^\x15]*)\x15/gi,
          '$2 $1',
        )
        .replace(/\x13[^\x14]*\x14/g, '')
        .replace(/[\r\x0b\x07]/g, '\n')
        .replace(/[\x00-\x08\x0e-\x1f]/g, ''),
    );
  } catch {
    self.postMessage(null);
  }
};
