import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Parser } from 'htmlparser2';
import ipaddr from 'ipaddr.js';
import sharp from 'sharp';

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 48 * 1024;
const MAX_HTML_BYTES = 768 * 1024;
const MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const UNSAFE_HOST =
  /(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|arpa)$/i;

export function validateProductURL(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 2048 ||
    /[\s\\\x00-\x1f\x7f]/u.test(value)
  ) {
    throw new TypeError('Enter a complete retailer URL.');
  }
  const url = new URL(value);
  const hostname = url.hostname.replace(/\.$/, '');
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !hostname.includes('.') ||
    net.isIP(hostname) ||
    hostname.startsWith('[') ||
    UNSAFE_HOST.test(hostname)
  ) {
    throw new TypeError('Enter a public retailer URL.');
  }
  url.hostname = hostname;
  url.hash = '';
  return url.href;
}

function publicAddress(address) {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== 'unicast') return false;
  if (ip.kind() === 'ipv4') {
    // Azure platform services and IANA special-purpose IPv4 assignments.
    return (
      address !== '168.63.129.16' && !ip.match(ipaddr.parse('192.0.0.0'), 24)
    );
  }
  // Only globally allocated native IPv6. Exclude transition and special-use allocations.
  return (
    ip.match(ipaddr.parse('2000::'), 3) &&
    !ip.match(ipaddr.parse('2001::'), 23) &&
    !ip.match(ipaddr.parse('2002::'), 16) &&
    !ip.match(ipaddr.parse('3fff::'), 20)
  );
}

// The resolver supplies the socket's destination directly, preserving TLS SNI and
// hostname verification. There is no second lookup between validation and connect.
export function publicLookup(resolve = lookup) {
  return (hostname, options, callback) => {
    resolve(hostname, { all: true, verbatim: true })
      .then((records) => {
        if (
          !records.length ||
          records.some((record) => !publicAddress(record.address))
        ) {
          throw new Error('Retailer address unavailable.');
        }
        const candidates = records.filter(
          (record) => !options.family || record.family === options.family,
        );
        if (!candidates.length)
          throw new Error('Retailer address unavailable.');
        if (options.all) callback(null, candidates);
        else callback(null, candidates[0].address, candidates[0].family);
      })
      .catch((error) => callback(error));
  };
}

function requestPage(url, accept, signal) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    transport
      .get(
        url,
        {
          agent: false,
          lookup: publicLookup(),
          autoSelectFamily: false,
          maxHeaderSize: 16384,
          headers: {
            Accept: accept,
            'Accept-Encoding': 'identity',
            'User-Agent': 'UnderWraps/1.0 (gift wishlist preview)',
          },
          signal,
        },
        resolve,
      )
      .once('error', reject);
  });
}

async function fetchAsset(input, kind, signal, request = requestPage) {
  let url = new URL(validateProductURL(input));
  const html = kind === 'html';
  const accept = html
    ? 'text/html,application/xhtml+xml'
    : 'image/webp,image/jpeg,image/png';
  const limit = html ? MAX_HTML_BYTES : MAX_UPLOAD_BYTES;
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted();
    const response = await request(url, accept, signal);
    try {
      const { statusCode, headers } = response;
      if ([301, 302, 303, 307, 308].includes(statusCode)) {
        if (!headers.location) throw new Error('Invalid redirect.');
        const next = new URL(
          validateProductURL(new URL(headers.location, url).href),
        );
        if (url.protocol === 'https:' && next.protocol === 'http:')
          throw new Error('Insecure redirect.');
        url = next;
        continue;
      }
      if (statusCode !== 200) throw new Error('Retailer unavailable.');
      const mime = (headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (
        html
          ? !['text/html', 'application/xhtml+xml'].includes(mime)
          : !MIME.has(mime)
      ) {
        throw new Error('Unsupported content.');
      }
      if (
        headers['content-encoding'] &&
        headers['content-encoding'] !== 'identity'
      )
        throw new Error('Unsupported encoding.');
      if (!html && Number(headers['content-length']) > limit)
        throw new Error('Image too large.');
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        const remaining = limit - size;
        if (!html && chunk.length > remaining)
          throw new Error('Image too large.');
        chunks.push(chunk.subarray(0, remaining));
        size += chunk.length;
        if (html && size >= limit) break;
      }
      return { bytes: Buffer.concat(chunks), mime, url };
    } finally {
      response.destroy();
    }
  }
  throw new Error('Too many redirects.');
}

function productImages(data, add) {
  const pending = [data];
  for (let count = 0; pending.length && count < 1000; count++) {
    const entry = pending.pop();
    if (!entry || typeof entry !== 'object') continue;
    if (
      []
        .concat(entry['@type'] || [])
        .some(
          (t) =>
            typeof t === 'string' && /(?:^|[/#])Product(?:Group)?$/i.test(t),
        )
    ) {
      for (const img of [].concat(entry.image || []).slice(0, 8)) {
        add(typeof img === 'string' ? img : img?.contentUrl || img?.url);
      }
    }
    const children = Array.isArray(entry) ? entry : Object.values(entry);
    for (const child of children.slice(0, 200)) {
      if (child && typeof child === 'object') pending.push(child);
    }
  }
}

function extractImages(html, pageURL) {
  const candidates = new Set();
  function add(raw) {
    if (typeof raw !== 'string' || !raw.trim() || candidates.size >= 8) return;
    try {
      candidates.add(validateProductURL(new URL(raw, pageURL).href));
    } catch {
      /* Unusable candidate. */
    }
  }
  let script = null;
  new Parser({
    onopentag(name, attrs) {
      if (
        name === 'meta' &&
        [
          'og:image',
          'og:image:url',
          'og:image:secure_url',
          'twitter:image',
        ].includes((attrs.property || attrs.name || '').toLowerCase())
      )
        add(attrs.content);
      if (name === 'img' && attrs.id === 'landingImage')
        add(attrs['data-old-hires'] || attrs.src);
      if (
        name === 'script' &&
        (attrs.type || '').split(';')[0].trim().toLowerCase() ===
          'application/ld+json'
      )
        script = '';
    },
    ontext(value) {
      if (script !== null) script += value;
    },
    onclosetag(name) {
      if (name !== 'script' || script === null) return;
      try {
        productImages(JSON.parse(script), add);
      } catch {
        /* Retailer metadata can be incomplete. */
      }
      script = null;
    },
  }).end(html);
  return [...candidates];
}

function imageMime(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
}

async function normalize(bytes, mime) {
  if (
    !bytes.length ||
    bytes.length > MAX_UPLOAD_BYTES ||
    imageMime(bytes) !== mime
  )
    throw new TypeError('Invalid image.');
  try {
    const input = sharp(bytes, {
      limitInputPixels: 20_000_000,
      failOn: 'warning',
    });
    const info = await input.metadata();
    if (
      !info.width ||
      !info.height ||
      info.width > 10000 ||
      info.height > 10000 ||
      (info.pages || 1) > 1
    )
      throw new Error();
    for (const [size, quality] of [
      [768, 78],
      [480, 66],
      [320, 56],
      [200, 48],
    ]) {
      const output = await input
        .clone()
        .rotate()
        .resize({
          width: size,
          height: size,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality })
        .toBuffer();
      if (output.length <= MAX_OUTPUT_BYTES)
        return 'data:image/webp;base64,' + output.toString('base64');
    }
  } catch {
    /* Return a consistent validation error without codec internals. */
  }
  throw new TypeError('Choose a smaller, valid JPEG, PNG or WebP image.');
}

export async function normalizeUpload(value) {
  if (
    typeof value !== 'string' ||
    value.length > 32 + Math.ceil(MAX_UPLOAD_BYTES / 3) * 4
  )
    throw new TypeError('Choose an image up to 2 MiB.');
  const match =
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      value,
    );
  if (!match || match[2].length % 4 !== 0)
    throw new TypeError('Choose a JPEG, PNG or WebP image.');
  return normalize(Buffer.from(match[2], 'base64'), match[1]);
}

export async function previewProduct(value, request = requestPage) {
  const url = validateProductURL(value);
  const signal = AbortSignal.timeout(8500);
  try {
    const page = await fetchAsset(url, 'html', signal, request);
    const candidates = extractImages(page.bytes.toString('utf8'), page.url);
    for (const candidate of candidates.slice(0, 3)) {
      try {
        const image = await fetchAsset(candidate, 'image', signal, request);
        return { image: await normalize(image.bytes, image.mime) };
      } catch {
        if (signal.aborted) break;
      }
    }
  } catch {
    /* Blocked retailers, missing metadata, and network failures allow manual upload. */
  }
  return { image: null };
}
