import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { database, HttpError } from './database.mjs';

const DEVICE = '__Host-uw-device';
const SESSION = '__Host-uw-session';
const MAX_BODY = 4 * 1024 * 1024;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const media = () => import('./media.mjs');

function fail(status, message) {
  throw new HttpError(status, message);
}
function requireId(id) {
  if (typeof id !== 'string' || !UUID.test(id))
    fail(400, 'Choose a valid item or list.');
  return id.toLowerCase();
}
function clean(value, max, required = false) {
  if (value == null || value === '') {
    if (required) fail(400, 'Fill in the required fields.');
    return null;
  }
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    fail(400, 'Check the length and contents of your entry.');
  const trimmed = value.trim();
  if (required && !trimmed) fail(400, 'Fill in the required fields.');
  return trimmed || null;
}
function price(value) {
  if (value == null || value === '') return null;
  if (
    !['number', 'string'].includes(typeof value) ||
    !/^\d{1,7}(?:\.\d{1,2})?$/.test(String(value))
  )
    fail(400, 'Enter a price with up to two decimal places.');
  return Number(value);
}
function cookieValue(raw, name) {
  const parts = String(raw || '')
    .split(/;\s*/)
    .filter((p) => p.startsWith(name + '='));
  if (parts.length !== 1) return null;
  const value = parts[0].slice(name.length + 1);
  return TOKEN.test(value) ? value : null;
}
function cookie(name, value, maxAge) {
  return (
    name +
    '=' +
    value +
    '; Path=/; HttpOnly; Secure; SameSite=Strict' +
    (maxAge == null ? '' : '; Max-Age=' + maxAge)
  );
}
function originAllowed(req) {
  const host = req.headers.host;
  const local =
    !process.env.VERCEL &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host);
  return (
    req.headers.origin === 'https://' + host ||
    (local && req.headers.origin === 'http://' + host)
  );
}
function clientIP(req) {
  const ip = process.env.VERCEL
    ? req.headers['x-vercel-forwarded-for']
    : req.socket?.remoteAddress;
  // A missing trusted address shares a single bucket and can never bypass throttling.
  return typeof ip === 'string' && isIP(ip) ? ip : 'unknown';
}
async function readBody(req) {
  if (
    req.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  )
    fail(415, 'Send a JSON request.');
  if (Number(req.headers['content-length']) > MAX_BODY)
    fail(413, 'Choose a smaller image.');
  // Vercel can pre-parse JSON. Bound both parsed and streamed bodies.
  let body = req.body;
  if (body === undefined) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BODY) fail(413, 'Choose a smaller image.');
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks).toString();
  }
  if (Buffer.isBuffer(body)) body = body.toString();
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_BODY)
      fail(413, 'Choose a smaller image.');
    try {
      body = JSON.parse(body);
    } catch {
      fail(400, 'Invalid request.');
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    fail(400, 'Invalid request.');
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY)
    fail(413, 'Choose a smaller image.');
  return body;
}
function profileView(profile) {
  return {
    id: profile.id,
    display_name: profile.display_name,
    emoji: profile.emoji,
  };
}
function itemView(row, others) {
  const { id, item_name, product_url, image_url, price, notes, created_at } =
    row;
  const item = {
    id,
    item_name,
    product_url,
    image_url,
    price,
    notes,
    created_at,
  };
  if (others)
    item.status = ['available', 'mine'].includes(row.reservation)
      ? row.reservation
      : 'locked';
  return item;
}
async function productUrl(value, required) {
  const input = clean(value, 2048, required);
  if (!input) return null;
  const { validateProductURL } = await media();
  try {
    return validateProductURL(input);
  } catch {
    fail(400, 'Enter a public retailer URL.');
  }
}
async function imageData(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') fail(400, 'Choose a supported image.');
  const { normalizeUpload } = await media();
  try {
    return await normalizeUpload(value);
  } catch {
    fail(400, 'Choose a smaller, valid JPEG, PNG or WebP image.');
  }
}

export function createHandler({
  rpc = database,
  secret = () => process.env.APP_SECRET,
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Vary', 'Cookie, Origin');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (status, value) => {
      res.statusCode = status;
      res.end(JSON.stringify(value));
    };
    try {
      const key = secret();
      if (typeof key !== 'string' || Buffer.byteLength(key) < 32)
        throw new Error('Invalid APP_SECRET');
      const hash = (type, value) =>
        createHmac('sha256', key)
          .update(type + ':' + value)
          .digest('hex');
      const token = () => randomBytes(32).toString('base64url');
      const device = cookieValue(req.headers.cookie, DEVICE);
      const session = cookieValue(req.headers.cookie, SESSION);
      const authArgs = {
        p_device_hash: device && hash('device', device),
        p_session_hash: session && hash('session', session),
      };
      const current = async () => {
        if (!device || !session) fail(401, 'Enter your access code.');
        const profile = await rpc('uw_session', authArgs);
        if (!profile) fail(401, 'Enter your access code.');
        return profileView(profile);
      };
      const limit = async (bucket, max, seconds) => {
        if (
          (await rpc('uw_limit', {
            p_client_hash: hash('limit', bucket),
            p_max: max,
            p_window: seconds,
          })) !== true
        ) {
          res.setHeader('Retry-After', String(seconds));
          fail(429, 'Too many attempts. Try again later.');
        }
      };
      if (req.method === 'GET') {
        if (!device)
          res.setHeader('Set-Cookie', cookie(DEVICE, token(), 34560000));
        // Cookies can survive a browser's session restore. Only a successful
        // code login issues the in-memory proof used by authenticated requests.
        return reply(200, { ready: true });
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        fail(405, 'Unsupported method.');
      }
      if (!originAllowed(req)) fail(403, 'Open UnderWraps to continue.');
      const body = await readBody(req);
      if (body.action === 'login') {
        if (!device) fail(401, 'Enable cookies and reload UnderWraps.');
        if (typeof body.code !== 'string' || !/^\d{4}$/.test(body.code))
          fail(400, 'Enter your four-digit code.');
        await limit('ip:' + clientIP(req), 12, 900);
        await limit('code:' + body.code, 6, 900);
        // Four-digit codes have a small search space. Also bound distributed guesses.
        await limit('exchange-login', 48, 900);
        const name = clean(body.display_name, 40);
        const emoji = clean(body.emoji, 32);
        if (
          (name || emoji) &&
          (!name ||
            !emoji ||
            !/^\p{RGI_Emoji}$/v.test(emoji) ||
            /[\r\n\t]/.test(name))
        )
          fail(400, 'Enter a name and select one profile emoji.');
        const fresh = token();
        const result = await rpc('uw_auth', {
          p_code_hash: hash('code', body.code),
          p_device_hash: authArgs.p_device_hash,
          p_session_hash: hash('session', fresh),
          p_name: name,
          p_emoji: emoji,
        });
        if (result.status === 'register')
          return reply(200, { needsRegistration: true });
        if (result.status !== 'ok')
          fail(401, 'This code cannot sign in on this browser.');
        res.setHeader('Set-Cookie', [
          cookie(SESSION, fresh),
          cookie(DEVICE, device, 34560000),
        ]);
        return reply(200, {
          profile: profileView(result.profile),
          csrf: hash('csrf', fresh),
        });
      }
      const profile = await current();
      const csrf = req.headers['x-csrf-token'];
      if (
        typeof csrf !== 'string' ||
        !/^[0-9a-f]{64}$/.test(csrf) ||
        !timingSafeEqual(Buffer.from(csrf), Buffer.from(hash('csrf', session)))
      )
        fail(403, 'Reload UnderWraps and try again.');
      const actor = { p_actor: profile.id };
      switch (body.action) {
        case 'logout':
          await rpc('uw_logout', authArgs);
          res.setHeader('Set-Cookie', cookie(SESSION, '', 0));
          break;
        case 'own': {
          const rows = await rpc('uw_items', { ...actor, p_owner: profile.id });
          return reply(200, { items: rows.map((row) => itemView(row, false)) });
        }
        case 'people': {
          const people = await rpc('uw_lists', actor);
          return reply(200, {
            people: people.filter((p) => p.id !== profile.id).map(profileView),
          });
        }
        case 'list': {
          const owner = requireId(body.id);
          if (owner === profile.id) fail(404, 'List not found.');
          const person = await rpc('uw_person', { ...actor, p_owner: owner });
          if (!person) fail(404, 'List not found.');
          const rows = await rpc('uw_items', { ...actor, p_owner: owner });
          return reply(200, {
            profile: profileView(person),
            items: rows.map((row) => itemView(row, true)),
          });
        }
        case 'add': {
          const name = clean(body.item_name, 120, true);
          const notes = clean(body.notes, 2000);
          const amount = price(body.price);
          const url = await productUrl(body.product_url, false);
          if (body.image_url) await limit('save-image:' + profile.id, 40, 600);
          const image = await imageData(body.image_url);
          await rpc('uw_add', {
            ...actor,
            p_name: name,
            p_url: url,
            p_price: amount,
            p_image: image,
            p_notes: notes,
          });
          break;
        }
        case 'delete': {
          if (
            !Array.isArray(body.ids) ||
            body.ids.length < 1 ||
            body.ids.length > 50
          )
            fail(400, 'Select up to 50 gifts.');
          await rpc('uw_delete', {
            ...actor,
            p_ids: [...new Set(body.ids.map(requireId))],
          });
          break;
        }
        case 'reserve':
        case 'release': {
          const state = await rpc('uw_reserve', {
            ...actor,
            p_item: requireId(body.id),
            p_want: body.action === 'reserve',
          });
          if (state === 'conflict')
            fail(409, 'Another guest has reserved this gift.');
          if (state !== 'ok') fail(403, 'This gift is unavailable.');
          break;
        }
        case 'preview': {
          const url = await productUrl(body.url, true);
          await limit('preview:' + profile.id, 25, 600);
          const { previewProduct } = await media();
          const result = await previewProduct(url);
          return reply(200, { image_url: result.image || null });
        }
        case 'upload': {
          await limit('upload:' + profile.id, 30, 600);
          const image = await imageData(body.data);
          if (!image) fail(400, 'Choose an image to upload.');
          return reply(200, { image_url: image });
        }
        default:
          fail(400, 'Unknown action.');
      }
      return reply(200, { ok: true });
    } catch (err) {
      return reply(err instanceof HttpError ? err.status : 503, {
        error:
          err instanceof HttpError
            ? err.message
            : 'UnderWraps is temporarily unavailable. Please try again.',
      });
    }
  };
}
