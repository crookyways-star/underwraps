const linkPattern = /(?:https?:\/\/|www\.)[^\s<>"\u0000-\u001f]+/gi;
function productLink(raw) {
  try {
    const url = new URL(/^www\./i.test(raw) ? 'https://' + raw : raw);
    if (
      /^https?:$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      url.hostname.includes('.') &&
      !url.port
    )
      return url.href;
  } catch {
    /* Keep unreadable text editable. */
  }
  return '';
}

export function parseList(text) {
  if (text.length > 100000)
    throw Error('Choose a smaller list or paste a section at a time.');
  const gifts = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const bullet = /^\s*(?:[-*•◦▪‣☐✓●–]|\d{1,3}[.)])\s*/;
  const marked = lines.filter((line) => bullet.test(line)).length >= 2;
  let inBullet = false,
    indent = 0;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const previous = gifts.at(-1);
    const isBullet = bullet.test(raw);
    const depth = raw.search(/\S/);
    let line = raw
      .replace(bullet, '')
      .trim()
      .replace(/^\[[ xX]\]\s*/, '');
    if (
      /^(?:(?:my|christmas|birthday)\s+)*(?:wish\s*list|gift ideas|gifts)\s*:?$/i.test(
        line,
      )
    )
      continue;
    line = line.replace(/\[([^\]]+)\]\((https?:\/\/[^\s]+?)\)/gi, '$1 $2');
    const urls = [];
    line = line
      .replace(linkPattern, (match) => {
        const cleaned = match
          .replace(/[.,;!]+$/, '')
          .replace(/\)$/, (end) => (match.includes('(') ? end : ''));
        const url = productLink(cleaned);
        if (!url) return match;
        if (!urls.includes(url)) urls.push(url);
        return '';
      })
      .replace(/\(\s*\)/g, '')
      .replace(/(?:^|\s)(?:link|url|buy here|shop here)\s*:?\s*$/i, '')
      .replace(/\s+[-–—|:]\s*$/, '')
      .trim();
    const note =
      /^(?:notes?|size|colou?r|model|quantity|qty|style|details|prefer(?:red)?|brand|price)\s*[:=-]/i.test(
        line,
      );
    const continuation =
      !isBullet &&
      (note ||
        (!line && urls.length && !previous.product_url) ||
        (marked && inBullet) ||
        depth > indent);
    if (previous && (continuation || (isBullet && depth > indent && note))) {
      if (!previous.product_url && urls.length)
        previous.product_url = urls.shift();
      previous.notes = [
        previous.notes,
        line.replace(/^notes?\s*:\s*/i, ''),
        ...urls,
      ]
        .filter(Boolean)
        .join('\n');
      continue;
    }
    inBullet = isBullet;
    indent = depth;
    const [name, ...details] = line.split(
      /\s+[–—|-]\s+|\s*\|\s*|\s*\t+\s*|\s+notes?:\s*/i,
    );
    const product_url = urls.shift() || '';
    if (!name && !product_url) continue;
    gifts.push({
      item_name: name || new URL(product_url).hostname.replace(/^www\./, ''),
      product_url,
      notes: [...details, ...urls].join('\n'),
    });
    if (gifts.length > 100)
      throw Error(
        'Review up to 100 items at a time. Each wishlist holds 50 gifts.',
      );
  }
  return gifts;
}

function xml(bytes) {
  const content = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE/i.test(content)) throw Error('Unsupported Word document.');
  const doc = new DOMParser().parseFromString(content, 'application/xml');
  if (doc.querySelector('parsererror'))
    throw Error('Could not read this Word document.');
  return doc;
}

async function wordText(data) {
  const { unzipSync } = await import('./vendor/zip.js');
  const documentPath = 'word/document.xml',
    linksPath = 'word/_rels/document.xml.rels';
  let total = 0;
  const files = unzipSync(data, {
    filter(entry) {
      if (![documentPath, linksPath].includes(entry.name)) return false;
      total += entry.originalSize;
      if (total > 5 * 1024 * 1024) throw Error('Document too large.');
      return true;
    },
  });
  if (!files[documentPath]) throw Error('Choose a Word document.');
  const links = new Map();
  if (files[linksPath]) {
    for (const rel of xml(files[linksPath]).getElementsByTagNameNS(
      '*',
      'Relationship',
    )) {
      if (rel.getAttribute('Type')?.endsWith('/hyperlink'))
        links.set(
          rel.getAttribute('Id'),
          productLink(rel.getAttribute('Target')),
        );
    }
  }
  const lines = [];
  for (const p of xml(files[documentPath]).getElementsByTagNameNS('*', 'p')) {
    let text = '';
    const targets = new Set();
    for (const el of p.getElementsByTagName('*')) {
      if (el.localName === 't') text += el.textContent;
      if (el.localName === 'br') text += '\n';
      if (el.localName === 'tab') text += '\t';
      if (el.localName === 'hyperlink')
        targets.add(
          links.get(
            el.getAttributeNS(
              'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
              'id',
            ) || el.getAttribute('r:id'),
          ),
        );
      if (['instrText', 'fldSimple'].includes(el.localName)) {
        const field = el.getAttribute('w:instr') || el.textContent;
        targets.add(productLink(field.match(/HYPERLINK\s+"([^"]+)"/i)?.[1]));
      }
    }
    if (p.getElementsByTagNameNS('*', 'numPr').length) text = '• ' + text;
    lines.push([text, ...[...targets].filter(Boolean)].join(' '));
  }
  return lines.join('\n');
}

async function pdfText(data) {
  const pdf = await import('./vendor/pdf.js');
  pdf.GlobalWorkerOptions.workerSrc = new URL(
    './vendor/pdf.worker.js',
    import.meta.url,
  ).href;
  const task = pdf.getDocument({
    data,
    isEvalSupported: false,
    useWasm: false,
    disableFontFace: true,
    stopAtErrors: true,
  });
  const lines = [];
  try {
    const doc = await task.promise;
    if (doc.numPages > 30) throw Error('Choose a PDF of 30 pages or fewer.');
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const rows = [];
      for (const token of content.items) {
        if (!token.str?.trim()) continue;
        const [, , , , x, y] = token.transform;
        let row = rows.at(-1);
        if (!row || Math.abs(y - row.y) > Math.max(2, token.height * 0.4)) {
          row = { y, text: '', end: x, links: new Set() };
          rows.push(row);
        }
        if (x - row.end > 1) row.text += ' ';
        row.text += token.str;
        row.end = x + token.width;
      }
      for (const a of await page.getAnnotations()) {
        const url = productLink(a.url);
        if (!url || !a.rect) continue;
        const y = (a.rect[1] + a.rect[3]) / 2;
        const nearest = rows.reduce(
          (best, row) =>
            !best || Math.abs(row.y - y) < Math.abs(best.y - y) ? row : best,
          null,
        );
        if (
          nearest &&
          Math.abs(nearest.y - y) <
            Math.max(10, Math.abs(a.rect[3] - a.rect[1]))
        )
          nearest.links.add(url);
        else rows.push({ text: '', y, links: new Set([url]) });
      }
      for (const row of rows) lines.push([row.text, ...row.links].join(' '));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return lines.join('\n');
}

function legacyWord(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./word-worker.js', import.meta.url));
    function finish(text) {
      clearTimeout(timer);
      worker.terminate();
      if (text) resolve(text);
      else reject(Error('Save this document as .docx or paste its text.'));
    }
    const timer = setTimeout(() => finish(), 8000);
    worker.onmessage = (e) => finish(e.data);
    worker.onerror = () => finish();
    worker.postMessage(data, [data.buffer]);
  });
}
export async function readList(file) {
  if (file.size > 5 * 1024 * 1024) throw Error('Choose a file under 5 MB.');
  const data = new Uint8Array(await file.arrayBuffer());
  switch (file.name.split('.').pop().toLowerCase()) {
    case 'txt':
      return new TextDecoder().decode(data);
    case 'pdf':
      return pdfText(data);
    case 'docx':
      return wordText(data);
    case 'doc':
      return legacyWord(data);
    default:
      throw Error('Choose a TXT, PDF, DOCX or DOC file.');
  }
}
