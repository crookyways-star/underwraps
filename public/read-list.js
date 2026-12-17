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
    // Preserve title-like text for review, even when it looks like a heading.
    const possibleHeading =
      !previous &&
      !isBullet &&
      /^(?:draft|(?:my\s+)?(?:wish\s*list|gift ideas|gifts)|(?:.{1,40}\s+)?(?:x-?mas|christmas|birthday)\s+(?:wish\s*list|list|gifts|gift ideas))\s*:?$/i.test(
        line,
      );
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
      /^(?:notes?|(?:shoe |clothing |shirt |pant )?size|colou?r|model|quantity|qty|style|details|prefer(?:red)?|brand|price)\s*[:=-]/i.test(
        line,
      );
    const continuation =
      !isBullet &&
      (note ||
        (!line && urls.length && !previous?.product_url) ||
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
    let [name, ...details] = line.split(
      /\s+[–—|-]\s+|\s*\|\s*|\s*\t+\s*|\s+notes?:\s*/i,
    );
    const product_url = urls.shift() || '';
    if (name.length > 120) {
      const split = name.lastIndexOf(' ', 120);
      const cut = split > 0 ? split : 120;
      details.unshift(name.slice(cut).trim());
      name = name.slice(0, cut);
    }
    if (
      product_url &&
      gifts.some(
        (g) =>
          g.product_url === product_url &&
          g.item_name === name &&
          g.notes === [...details, ...urls].join('\n'),
      )
    )
      continue;
    if (!name && !product_url) continue;
    gifts.push({
      ...(possibleHeading ? { possibleHeading: true } : {}),
      item_name: name || new URL(product_url).hostname.replace(/^www\./, ''),
      product_url,
      notes: [...details, ...urls].join('\n'),
    });
    if (gifts.length > 100)
      throw Error(
        'Review up to 100 items at a time. Each wishlist holds 50 gifts.',
      );
  }
  const first = gifts[0];
  if (
    first?.possibleHeading &&
    (gifts.length === 1 || first.product_url || first.notes)
  )
    delete first.possibleHeading;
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

// PDF text can be stored in drawing order (e.g. all bullets before all titles).
// Reconstruct visual baselines first, then match annotations to actual ink.
export function pdfLines(tokens, annotations) {
  const rows = [];
  const sorted = tokens
    .filter((t) => t.str?.trim())
    .sort((a, b) => b.transform[5] - a.transform[5]);
  for (const token of sorted) {
    const y = token.transform[5];
    let row = rows.at(-1);
    if (!row || row.y - y > Math.max(2, token.height * 0.35)) {
      row = { y, parts: [], links: new Set(), height: token.height };
      rows.push(row);
    }
    row.parts.push(token);
  }
  for (const row of rows) {
    row.parts.sort((a, b) => a.transform[4] - b.transform[4]);
    let end = null;
    row.text = '';
    for (const part of row.parts) {
      const x = part.transform[4];
      if (end !== null && x - end > 1) row.text += ' ';
      row.text += part.str;
      end = x + part.width;
    }
    row.text = row.text.trim();
    row.marked = /^(?:[-*•◦▪‣☐✓●–]|\d{1,3}[.)])\s+/.test(row.text);
  }
  for (const a of annotations) {
    const url = productLink(a.url);
    if (!url || !a.rect) continue;
    const [left, bottom, right, top] = a.rect;
    let best,
      distance = Infinity;
    for (const row of rows) {
      // Blank trailing space can carry a link from another paragraph.
      if (
        row.y < bottom - 1 ||
        row.y > top + 1 ||
        top - bottom > row.height * 2.5
      )
        continue;
      const overlaps = row.parts.some((part) => {
        const x = part.transform[4];
        return Math.min(right, x + part.width) - Math.max(left, x) > 1;
      });
      const delta = Math.abs(row.y + row.height * 0.35 - (top + bottom) / 2);
      if (overlaps && delta < distance) {
        best = row;
        distance = delta;
      }
    }
    if (best) best.links.add(url);
  }
  const groups = [];
  for (const row of rows) {
    if (/^[-*•◦▪‣☐✓●–]$/.test(row.text)) continue;
    const prev = groups.at(-1);
    const sameLink =
      prev && row.links.size === 1 && prev.links.has([...row.links][0]);
    if (
      sameLink &&
      !row.marked &&
      prev.y - row.y <= Math.max(prev.height, row.height) * 2
    ) {
      if (prev.text !== row.text) prev.text += ' ' + row.text;
      prev.y = row.y;
    } else groups.push(row);
  }
  return groups.map((row) => {
    let text = row.text;
    if (row.links.size) {
      const marker = text.match(/^(?:[-*•◦▪‣☐✓●–]|\d{1,3}[.)])\s+/)?.[0] || '';
      text = text.slice(marker.length).replace(/^\((.*)\)$/, '$1');
      // Retailer page titles often include a store prefix and a category suffix.
      if (/^Amazon\.[a-z.]+:\s*/i.test(text)) {
        text = text
          .replace(/^Amazon\.[a-z.]+:\s*/i, '')
          .replace(/\s+:\s+[^:]{1,55}$/, '');
      }
      text = text.replace(/^(.+?)\s+\((.+?)\s*\)$/, (whole, label, target) =>
        target.toLowerCase().startsWith(label.toLowerCase() + ' ')
          ? target
          : whole,
      );
      text = marker + text;
    }
    return [text, ...row.links].join(' ');
  });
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
      lines.push(...pdfLines(content.items, await page.getAnnotations()));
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
