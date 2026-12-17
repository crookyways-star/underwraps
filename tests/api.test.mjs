import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createHandler } from '../server/exchange.mjs';

const key = 'private-test-key-only'.repeat(2);
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const owner = { id: A, display_name: 'Jo', emoji: '🎁' };
const buyer = { id: B, display_name: 'Sam', emoji: '❄️' };
const device = 'd'.repeat(43),
  session = 's'.repeat(43);
const digest = (value) => createHmac('sha256', key).update(value).digest('hex');
const cookies = '__Host-uw-device=' + device + '; __Host-uw-session=' + session;
const csrf = digest('csrf:' + session);

function harness(responses = {}) {
  const calls = [];
  const handler = createHandler({
    secret: () => key,
    rpc: async (name, args) => {
      calls.push({ name, args });
      const routes = { uw_session: owner, uw_limit: true, ...responses };
      assert.ok(Object.hasOwn(routes, name), 'unexpected RPC ' + name);
      return routes[name];
    },
  });
  const request = async (body, overrides = {}) => {
    const headers = {
      host: 'underwraps.vercel.app',
      origin: 'https://underwraps.vercel.app',
      'content-type': 'application/json',
      cookie: cookies,
      'x-csrf-token': csrf,
      ...overrides,
    };
    const res = {
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      end(text) {
        this.data = JSON.parse(text);
      },
    };
    await handler(
      {
        method: body ? 'POST' : 'GET',
        headers,
        body,
        socket: { remoteAddress: '127.0.0.1' },
      },
      res,
    );
    return res;
  };
  return { calls, request };
}

test('new browser receives a persistent HttpOnly device cookie and must enter a code', async () => {
  const { request, calls } = harness();
  const response = await request(null, { cookie: '' });
  assert.equal(response.statusCode, 200);
  assert.match(
    response.headers['set-cookie'],
    /^__Host-uw-device=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=/,
  );
  assert.match(response.headers['cache-control'], /no-store/);
  assert.deepEqual(calls, []);
});

test('a restored cookie jar cannot recover the in-memory proof or profile on a fresh page', async () => {
  const { request, calls } = harness();
  assert.deepEqual((await request(null)).data, { ready: true });
  assert.equal(calls.length, 0);
  assert.equal(
    (await request({ action: 'own' }, { 'x-csrf-token': '' })).statusCode,
    403,
  );
  assert.equal(
    (await request({ action: 'own' }, { cookie: '__Host-uw-device=' + device }))
      .statusCode,
    401,
  );
});

test('only four-character numeric invitations reach the database', async () => {
  const { request, calls } = harness();
  for (const code of ['001234', '123', '12a4', 1234]) {
    assert.equal((await request({ action: 'login', code })).statusCode, 400);
  }
  assert.deepEqual(calls, []);
});

test('successful login rotates a session-only cookie and supplies no raw credential to SQL', async () => {
  const { request, calls } = harness({
    uw_auth: { status: 'ok', profile: owner },
  });
  const response = await request({ action: 'login', code: '0012' });
  assert.equal(response.statusCode, 200);
  const [issued] = response.headers['set-cookie'];
  assert.match(
    issued,
    /^__Host-uw-session=.{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/,
  );
  const value = issued.split(/[=;]/)[1];
  assert.equal(response.data.csrf, digest('csrf:' + value));
  assert.equal(calls.at(-1).args.p_code_hash, digest('code:0012'));
  assert.equal(calls.at(-1).args.p_session_hash, digest('session:' + value));
  assert.equal(JSON.stringify(calls).includes('0012'), false);
  assert.equal(calls.filter((x) => x.name === 'uw_limit').length, 3);
});

test('registration prompt exposes no profile, device denial issues no session', async () => {
  const register = harness({ uw_auth: { status: 'register' } });
  assert.deepEqual(
    (await register.request({ action: 'login', code: '0012' })).data,
    { needsRegistration: true },
  );
  const denied = harness({ uw_auth: { status: 'denied' } });
  const response = await denied.request({ action: 'login', code: '0012' });
  assert.equal(response.statusCode, 401);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal(
    (
      await denied.request({
        action: 'login',
        code: '0012',
        emoji: 'text',
        display_name: 'A',
      })
    ).statusCode,
    400,
  );
});

test('rate-limited callers cannot reach authentication', async () => {
  const { request, calls } = harness({ uw_limit: false });
  const res = await request({ action: 'login', code: '0012' });
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['retry-after'], '900');
  assert.deepEqual(
    calls.map((r) => r.name),
    ['uw_limit'],
  );
});

test('all POSTs require a matching origin and authenticated actions also require CSRF', async () => {
  const { request, calls } = harness();
  assert.equal(
    (await request({ action: 'login' }, { origin: 'https://other.example' }))
      .statusCode,
    403,
  );
  assert.equal(
    (await request({ action: 'delete', ids: [A] }, { 'x-csrf-token': 'wrong' }))
      .statusCode,
    403,
  );
  assert.deepEqual(
    calls.map((r) => r.name),
    ['uw_session'],
  );
  assert.equal(
    (await request({ action: 'own' }, { 'content-type': 'text/plain' }))
      .statusCode,
    415,
  );
});

test('owner response strips reservation information and ignores caller-supplied IDs', async () => {
  const row = {
    id: B,
    item_name: 'Scarf',
    price: 10,
    reservation: 'locked',
    reserved_by: B,
    owner_id: A,
  };
  const { request, calls } = harness({ uw_items: [row] });
  const res = await request({ action: 'own', p_actor: B, id: B, owner_id: B });
  assert.deepEqual(res.data, {
    items: [{ id: B, item_name: 'Scarf', price: 10 }],
  });
  assert.deepEqual(calls.at(-1).args, { p_actor: A, p_owner: A });
  assert.equal(
    (await request({ action: 'list', id: A.toUpperCase() })).statusCode,
    404,
  );
});

test('other lists distinguish status without disclosing buyers and omit the signed-in user', async () => {
  const { request } = harness({
    uw_lists: [owner, buyer],
    uw_person: buyer,
    uw_items: ['mine', 'locked', 'available'].map((reservation) => ({
      item_name: 'Gift',
      reservation,
      reserved_by: A,
    })),
  });
  assert.deepEqual((await request({ action: 'people' })).data, {
    people: [buyer],
  });
  const response = await request({ action: 'list', id: B });
  assert.deepEqual(response.data, {
    profile: buyer,
    items: ['mine', 'locked', 'available'].map((status) => ({
      item_name: 'Gift',
      status,
    })),
  });
});

test('writes pass the authenticated actor and map reservation conflicts without exposing identity', async () => {
  const { request, calls } = harness({ uw_delete: 1, uw_reserve: 'conflict' });
  assert.deepEqual(
    (await request({ action: 'delete', ids: [B], owner_id: B })).data,
    { ok: true },
  );
  assert.deepEqual(calls.at(-1).args, { p_actor: A, p_ids: [B] });
  const response = await request({ action: 'release', id: B, reserved_by: B });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(calls.at(-1).args, { p_actor: A, p_item: B, p_want: false });
  assert.equal(JSON.stringify(response.data).includes(B), false);
});

test('validates IDs, missing names and prices before writes; exposes no admin action', async () => {
  const { request, calls } = harness();
  for (const body of [
    { action: 'add', item_name: ' ' },
    { action: 'add', item_name: 'x', price: -1 },
    { action: 'delete', ids: ['invalid'] },
    { action: 'uw_reset', p_profile: B },
  ]) {
    assert.equal((await request(body)).statusCode, 400);
  }
  assert.ok(calls.every((row) => row.name === 'uw_session'));
});

test('logout clears only the session cookie and invalidates its database record', async () => {
  const { request, calls } = harness({ uw_logout: null });
  const response = await request({ action: 'logout' });
  assert.equal(response.statusCode, 200);
  assert.match(
    response.headers['set-cookie'],
    /^__Host-uw-session=.*Max-Age=0$/,
  );
  assert.equal(calls.at(-1).name, 'uw_logout');
});
