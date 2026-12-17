import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import {
  MAX_UPLOAD_BYTES,
  normalizeUpload,
  previewProduct,
  publicLookup,
  validateProductURL,
} from '../server/media.mjs';

const png = await sharp({
  create: { width: 30, height: 40, channels: 3, background: 'red' },
})
  .png()
  .toBuffer();
const bytesURL = (mime, bytes) =>
  'data:' + mime + ';base64,' + bytes.toString('base64');

function reply(statusCode, headers, body = '') {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    headers,
    statusCode,
  });
}

test('accepts canonical retailer URLs and rejects nonpublic URL forms', () => {
  assert.equal(
    validateProductURL('https://shop.example.com/gift#thing'),
    'https://shop.example.com/gift',
  );
  for (const value of [
    'file:///tmp/gift',
    'http://localhost/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'https://a.local./',
    'https://user@retailer.com/',
    'https://store.com:5432/',
    null,
  ]) {
    assert.throws(() => validateProductURL(value), TypeError);
  }
});

test('socket resolver pins validated addresses and fails closed on mixed DNS answers', async () => {
  const resolve = (addresses, options = {}) =>
    new Promise((yes, no) =>
      publicLookup(async () => addresses)(
        'retailer.com',
        options,
        (error, address, family) =>
          error ? no(error) : yes([address, family]),
      ),
    );
  const publicRecord = { address: '93.184.216.34', family: 4 };
  assert.deepEqual(await resolve([publicRecord]), [publicRecord.address, 4]);
  assert.deepEqual(await resolve([publicRecord], { all: true }), [
    [publicRecord],
    undefined,
  ]);
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '168.63.129.16',
    '100.64.0.2',
    '192.0.2.1',
    '::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '64:ff9b::1',
    '2002:abcd::1',
    '2001:db8::1',
  ]) {
    await assert.rejects(
      resolve([
        publicRecord,
        { address, family: address.includes(':') ? 6 : 4 },
      ]),
    );
  }
});

test('manual uploads decode to bounded metadata-free WebP', async () => {
  const data = await normalizeUpload(bytesURL('image/png', png));
  assert.match(data, /^data:image\/webp;base64,/);
  const image = await sharp(
    Buffer.from(data.split(',')[1], 'base64'),
  ).metadata();
  assert.deepEqual(
    [image.width, image.height, image.format, image.exif],
    [30, 40, 'webp', undefined],
  );
});

test('rejects mismatches, malformed files, unsupported formats, and oversize input', async () => {
  for (const value of [
    bytesURL('image/jpeg', png),
    bytesURL('image/svg+xml', Buffer.from('<svg/>')),
    bytesURL('image/png', png.subarray(0, 20)),
    bytesURL('image/png', Buffer.alloc(MAX_UPLOAD_BYTES + 1)),
    'https://cdn.example.com/file.png',
    null,
  ]) {
    await assert.rejects(normalizeUpload(value), TypeError);
  }
});

test('follows revalidated redirects and resolves metadata image relative to the final page', async () => {
  const called = [];
  const result = await previewProduct('https://retailer.com/p', async (url) => {
    called.push(url.href);
    if (url.pathname === '/p') return reply(302, { location: '/store/p' });
    if (url.pathname === '/store/p')
      return reply(
        200,
        { 'content-type': 'text/html' },
        '<meta content="photo.png?a=1&amp;b=2" property="og:image">',
      );
    return reply(200, { 'content-type': 'image/png' }, png);
  });
  assert.deepEqual(called, [
    'https://retailer.com/p',
    'https://retailer.com/store/p',
    'https://retailer.com/store/photo.png?a=1&b=2',
  ]);
  assert.match(result.image, /^data:image\/webp;/);
});

test('finds structured Product metadata and handles blocked stores', async () => {
  const html =
    '<script type="application/ld+json">{"@graph":[{"@type":"Product","image":{"contentUrl":"https://cdn.retailer.com/product.png"}}]}</script>';
  const result = await previewProduct('https://retailer.com/p', async (url) =>
    url.hostname === 'retailer.com'
      ? reply(200, { 'content-type': 'text/html' }, html)
      : reply(200, { 'content-type': 'image/png' }, png),
  );
  assert.ok(result.image);
  assert.deepEqual(
    await previewProduct('https://retailer.com/p', async () => reply(403, {})),
    { image: null },
  );
});

test('rejects private or downgrade redirects and limits public redirect hops', async () => {
  for (const [location, expectedRequests] of [
    ['http://private.local/', 1],
    ['https://127.0.0.1/', 1],
    ['http://retailer.com/', 1],
    ['/loop', 4],
  ]) {
    let requests = 0;
    assert.deepEqual(
      await previewProduct('https://retailer.com/p', async () => {
        requests++;
        return reply(302, { location });
      }),
      { image: null },
    );
    assert.equal(requests, expectedRequests);
  }
});
