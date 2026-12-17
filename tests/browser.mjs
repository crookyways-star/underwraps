import { pdf, doc, docx } from './import-fixtures.mjs';
// This suite uses an isolated PostgreSQL database and the production HTTP handler.
import { chromium, expect } from '@playwright/test';
import { PGlite } from '@electric-sql/pglite';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fixture } from './fixture.mjs';
import { developmentServer } from '../scripts/dev.mjs';
import { createHandler } from '../server/exchange.mjs';

test('three browsers register, add a photo, reserve, see a lock, release and delete', async (t) => {
  const db = new PGlite(),
    key = randomBytes(32).toString('hex');
  t.after(() => db.close());
  await db.exec(fixture);
  await db.exec(
    await readFile(
      new URL('../db/001_underwraps.sql', import.meta.url),
      'utf8',
    ),
  );
  await db.exec('set role service_role');
  const rpc = async (name, args) => {
    const keys = Object.keys(args);
    if (![name, ...keys].every((s) => /^[a-z_]+$/.test(s)))
      throw new Error('Unexpected RPC');
    const params = keys.map((k, i) => k + ' => $' + (i + 1));
    const { rows } = await db.query(
      'select ' + name + '(' + params.join(',') + ') as result',
      Object.values(args),
    );
    return rows[0].result;
  };
  const server = developmentServer(createHandler({ rpc, secret: () => key }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const origin = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  t.after(() => browser.close());
  async function inspect(page, view) {
    await expect(page.locator('body')).toBeVisible();
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    );
    if (!fits) throw new Error(view + ' has horizontal overflow');
    if (process.env.UW_SCREENSHOTS)
      await page.screenshot({
        path: process.env.UW_SCREENSHOTS + '/' + view + '.png',
      });
  }
  async function member(name) {
    let code, issued;
    do {
      code = String(randomInt(0, 10000)).padStart(4, '0');
      issued = await rpc('uw_issue', {
        p_code_hash: createHmac('sha256', key)
          .update('code:' + code)
          .digest('hex'),
      });
    } while (!issued);
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin);
    await inspect(page, 'login');
    await page.getByLabel('Four-digit access code').fill(code);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Your name').fill(name);
    await page.getByRole('button', { name: 'Join exchange' }).click();
    await expect(
      page.getByRole('heading', { name: 'Wishlist', exact: true }),
    ).toBeVisible();
    return { page, code };
  }
  const { page: owner, code } = await member('Jamie');
  await owner.getByRole('button', { name: 'Add gift' }).click();
  await owner.getByLabel('Item name').fill('Winter scarf');
  await owner.getByLabel('Price (optional)').fill('20.50');
  await owner.getByLabel('Upload an image').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: await (
      await import('sharp')
    )
      .default({
        create: { width: 16, height: 16, channels: 3, background: 'red' },
      })
      .png()
      .toBuffer(),
  });
  await expect(owner.getByText('Uploaded image')).toBeVisible();
  await owner.getByRole('button', { name: 'Add to wishlist' }).click();
  await expect(owner.getByText('Winter scarf')).toBeVisible();
  const { page: buyer } = await member('Morgan'),
    { page: guest } = await member('Riley');
  async function openList(page) {
    await page.getByRole('link', { name: 'Lists', exact: true }).click();
    await page.getByRole('button', { name: /Jamie/ }).click();
  }
  await inspect(owner, 'wishlist');
  await openList(buyer);
  await openList(guest);
  const quick = buyer.getByRole('checkbox', { name: 'Reserve Winter scarf' });
  const stale = guest.getByRole('checkbox', { name: 'Reserve Winter scarf' });
  await expect(stale).toBeEnabled();
  await expect(quick).toBeEnabled();
  const row = await buyer.locator('[data-item]').elementHandle();
  const actions = [];
  buyer.on('request', (r) => {
    if (r.url().endsWith('/api/exchange'))
      actions.push(r.postDataJSON()?.action);
  });
  await quick.click();
  await expect(
    buyer.getByRole('checkbox', { name: 'Release Winter scarf' }),
  ).toBeEnabled();
  expect(await row.evaluate((el) => el.isConnected)).toBe(true);
  expect(actions).toEqual(['reserve']);
  await inspect(buyer, 'other-wishlist');
  await stale.click();
  await expect(
    guest.getByRole('checkbox', { name: 'Reserved Winter scarf' }),
  ).toBeDisabled();
  await buyer.getByRole('button', { name: /Winter scarf/ }).click();
  await buyer.getByRole('button', { name: 'Release reservation' }).click();
  await expect(buyer.getByRole('button', { name: 'Reserve' })).toBeEnabled();
  await buyer.getByRole('button', { name: 'Back' }).click();
  await expect(quick).toBeEnabled();
  expect(actions).toEqual(['reserve', 'release']);
  await buyer.getByRole('button', { name: 'Back' }).click();
  await expect(buyer.getByRole('button', { name: /Jamie/ })).toBeVisible();
  await buyer.getByRole('link', { name: 'Wishlist', exact: true }).click();
  await expect(buyer.getByText('Your wishlist is ready')).toBeVisible();
  await openList(buyer);
  await expect(quick).toBeEnabled();
  expect(actions).toEqual(['reserve', 'release']);
  // Simulate an older list. It must be usable even while the refresh is blocked.
  await buyer.clock.install();
  await buyer.clock.fastForward(16000);
  await buyer.getByRole('button', { name: 'Back' }).click();
  await expect(buyer.getByRole('button', { name: /Jamie/ })).toBeVisible();
  let releaseRead;
  const blocked = new Promise((resolve) => {
    releaseRead = resolve;
  });
  await buyer.route('**/api/exchange', async (route) => {
    if (route.request().postDataJSON()?.action === 'list') await blocked;
    await route.continue();
  });
  const pending = buyer.waitForRequest(
    (r) =>
      r.url().endsWith('/api/exchange') && r.postDataJSON()?.action === 'list',
  );
  await buyer.getByRole('button', { name: /Jamie/ }).click();
  const delayedRequest = await pending;
  await expect(quick).toBeEnabled();
  releaseRead();
  await delayedRequest.response();
  await buyer.unroute('**/api/exchange');
  await buyer.route('**/api/exchange', (route) =>
    route.request().postDataJSON()?.action === 'reserve'
      ? route.abort()
      : route.continue(),
  );
  await quick.click();
  await expect(quick).toBeEnabled();
  await expect(quick).not.toBeChecked();
  await buyer.unroute('**/api/exchange');
  await owner.reload();
  await expect(owner.getByRole('heading', { name: 'Welcome.' })).toBeVisible();
  await owner.getByLabel('Four-digit access code').fill(code);
  await owner.getByRole('button', { name: 'Continue' }).click();
  await expect(owner.getByText('Winter scarf')).toBeVisible();
  let requests = 0;
  owner.on('request', () => requests++);
  const original = await owner.locator('[data-item]').elementHandle();
  await owner.getByRole('button', { name: 'Select gifts to delete' }).click();
  await owner.getByRole('button', { name: 'Cancel' }).click();
  expect(await original.evaluate((element) => element.isConnected)).toBe(true);
  expect(requests).toBe(0);
  await owner.getByRole('button', { name: 'Select gifts to delete' }).click();
  await owner.getByRole('checkbox', { name: 'Select Winter scarf' }).check();
  await owner.getByRole('button', { name: 'Delete', exact: true }).click();
  await owner
    .getByRole('button', { name: 'Delete gifts', exact: true })
    .click();
  await expect(owner.getByText('Your wishlist is ready')).toBeVisible();
  await owner.getByRole('button', { name: 'Add gift' }).click();
  await owner.getByText('Import list').click();
  owner.on('pageerror', (err) => console.error(err.message));
  for (const [ext, buffer] of [
    ['pdf', pdf()],
    ['docx', docx],
    ['doc', doc()],
    ['txt', Buffer.from('Scarf https://example.com/scarf')],
  ]) {
    await owner.getByLabel('Choose a file').setInputFiles({
      name: 'list.' + ext,
      mimeType: 'application/octet-stream',
      buffer,
    });
    await owner.getByText('Review gifts').click();
    await expect(owner.getByLabel('Item name')).toHaveValue('Scarf');
    if (ext !== 'doc')
      await expect(owner.getByLabel('Product link')).toHaveValue(
        'https://example.com/scarf',
      );
    await owner.getByRole('button', { name: 'Back' }).click();
  }
  await owner.getByLabel('Paste your list').fill('Draft\nBook\nSocks');
  await owner.getByText('Review gifts').click();
  const heading = owner.getByRole('checkbox', { name: /Possible heading/ });
  await expect(heading).not.toBeChecked();
  await expect(owner.getByLabel('Item name').first()).toHaveValue('Draft');
  await heading.check();
  await expect(
    owner.getByRole('button', { name: 'Add 3 gifts' }),
  ).toBeEnabled();
  await owner.getByRole('button', { name: 'Back' }).click();
  await owner.getByLabel('Paste your list').fill('Socks - blue\nCalendar\nPen');
  await owner.getByText('Review gifts').click();
  await owner.getByLabel('Include gift').last().uncheck();
  await owner.getByLabel('Item name').first().fill('Wool socks');
  await owner.getByRole('button', { name: 'Add 2 gifts' }).click();
  await expect(owner.getByText('2 items')).toBeVisible();
  await owner.getByText('Wool socks').click();
  await expect(owner.getByText('blue')).toBeVisible();
});
