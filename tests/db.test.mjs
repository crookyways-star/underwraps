import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Expected pre-migration Supabase columns. This database only exists in memory.
import { fixture } from './fixture.mjs';

test('PostgreSQL migration and service-only privacy operations', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fixture);
  const migration = await readFile(
    new URL('../db/001_underwraps.sql', import.meta.url),
    'utf8',
  );
  await db.exec(migration);
  await db.exec(migration);
  const one = async (sql, values) =>
    Object.values((await db.query(sql, values)).rows[0])[0];
  const rpc = (name, ...args) =>
    one(
      'select uw_' +
        name +
        '(' +
        args.map((_, i) => '$' + (i + 1)).join(',') +
        ')',
      args,
    );

  await t.test(
    'anonymous and authenticated browser roles have neither RPC nor table privileges',
    async () => {
      for (const role of ['anon', 'authenticated']) {
        assert.equal(
          await one(
            "select count(*)::int from pg_proc where pronamespace='public'::regnamespace and left(proname,3)='uw_' and has_function_privilege($1,oid,'execute')",
            [role],
          ),
          0,
        );
        assert.equal(
          await one(
            "select count(*)::int from pg_class where relnamespace='public'::regnamespace and relkind='r' and (not relrowsecurity or has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE'))",
            [role],
          ),
          0,
        );
        await db.exec('set role ' + role);
        await assert.rejects(rpc('issue', 'illicit'), { code: '42501' });
        await assert.rejects(db.query('select * from reservations'), {
          code: '42501',
        });
        await db.exec('reset role');
      }
    },
  );
  await db.exec('set role service_role');
  let alice, bob, cara, gift;
  await t.test(
    'atomic registration, unique codes, sessions, matching device, and no switching',
    async () => {
      for (const code of ['a', 'b', 'c'])
        assert.equal(await rpc('issue', code), true);
      assert.equal(await rpc('issue', 'a'), false);
      assert.equal(
        (await rpc('auth', 'a', 'device1', 'session1')).status,
        'register',
      );
      assert.equal(
        (await rpc('auth', 'a', 'device1', 'session1', '   ', '🌲')).status,
        'denied',
      );
      assert.equal(await one('select count(*)::int from profiles'), 0);
      for (const [code, device, session, name] of [
        ['a', 'device1', 'session1', 'Alice'],
        ['b', 'device2', 'session2', 'Bob'],
        ['c', 'device3', 'session3', 'Cara'],
      ]) {
        const result = await rpc('auth', code, device, session, name, '🌲');
        assert.equal(result.status, 'ok');
        assert.equal(result.profile.display_name, name);
        if (code === 'a') alice = result.profile.id;
        if (code === 'b') bob = result.profile.id;
        if (code === 'c') cara = result.profile.id;
      }
      assert.equal(
        (await rpc('auth', 'a', 'different', 'session4', 'Imposter', '🎁'))
          .status,
        'denied',
      );
      assert.equal(
        (await rpc('auth', 'b', 'device1', 'session4')).status,
        'denied',
      );
      assert.equal(await rpc('session', 'session1', 'device2'), null);
      assert.equal((await rpc('session', 'session1', 'device1')).id, alice);
      assert.equal(
        (await rpc('auth', 'a', 'device1', 'renewed', 'Override', '🎁')).profile
          .display_name,
        'Alice',
      );
      assert.equal(await rpc('session', 'session1', 'device1'), null);
      assert.deepEqual(
        (await rpc('lists', alice)).map((p) => p.id),
        [bob, cara],
      );
    },
  );
  await t.test(
    'owner cannot infer reservation state from responses or mutate others’ lists',
    async () => {
      gift = await rpc('add', alice, 'Gift', null, null, '12.34', 'Blue');
      const ownBefore = await rpc('items', alice, alice);
      assert.deepEqual(
        Object.keys(ownBefore[0]).sort(),
        [
          'id',
          'item_name',
          'price',
          'notes',
          'product_url',
          'image_url',
          'created_at',
        ].sort(),
      );
      assert.equal(
        (await rpc('items', bob, alice))[0].reservation,
        'available',
      );
      assert.equal(await rpc('reserve', alice, gift, true), 'denied');
      assert.equal(await rpc('delete', cara, [gift]), 0);
      assert.equal(await rpc('reserve', bob, gift, true), 'ok');
      assert.equal(await rpc('reserve', bob, gift, true), 'ok');
      assert.equal(await rpc('reserve', cara, gift, true), 'conflict');
      assert.equal(await rpc('reserve', cara, gift, false), 'conflict');
      assert.equal(await rpc('reserve', alice, gift, false), 'denied');
      assert.deepEqual(await rpc('items', alice, alice), ownBefore);
      const mine = (await rpc('items', bob, alice))[0];
      const locked = (await rpc('items', cara, alice))[0];
      assert.deepEqual(mine, { ...ownBefore[0], reservation: 'mine' });
      assert.deepEqual(locked, { ...ownBefore[0], reservation: 'locked' });
      assert.equal(await rpc('reserve', bob, gift, false), 'ok');
      assert.equal(
        (await rpc('items', cara, alice))[0].reservation,
        'available',
      );
    },
  );
  await t.test(
    'database enforces accurate owners, different buyers, and unique reservations',
    async () => {
      const insert = (owner, buyer) =>
        db.query(
          'insert into reservations values(gen_random_uuid(),$1,$2,$3,now())',
          [gift, owner, buyer],
        );
      await assert.rejects(insert(alice, alice), { code: '23514' });
      await assert.rejects(insert(cara, bob), { code: '23503' });
      assert.equal(await rpc('reserve', bob, gift, true), 'ok');
      await assert.rejects(insert(alice, cara), { code: '23505' });
      assert.equal(await rpc('delete', alice, [gift]), 1);
      assert.equal(await one('select count(*)::int from reservations'), 0);
    },
  );
  await t.test('limits persist and expire independently', async () => {
    assert.equal(await rpc('limit', 'ip1', 1, 60), true);
    assert.equal(await rpc('limit', 'ip1', 1, 60), false);
    assert.equal(await rpc('limit', 'ip2', 1, 60), true);
    await db.exec(
      "update login_attempts set attempted_at=now()-interval '61 seconds'",
    );
    assert.equal(await rpc('limit', 'ip1', 1, 60), true);
  });
  await t.test(
    'reset, disable, logout and expiry invalidate sessions',
    async () => {
      assert.equal(await rpc('reset', alice), true);
      assert.equal(await rpc('session', 'renewed', 'device1'), null);
      assert.equal(
        (await rpc('auth', 'a', 'device1', 'oldsession')).status,
        'denied',
      );
      assert.equal(await rpc('issue', 'd'), true);
      assert.equal(
        (await rpc('auth', 'd', 'device1', 'oldsession')).status,
        'denied',
      );
      assert.equal(
        (await rpc('auth', 'a', 'newdevice', 'newsession')).profile.id,
        alice,
      );
      assert.equal(
        (await rpc('auth', 'a', 'thirddevice', 'thirdsession')).status,
        'denied',
      );
      await db.exec(
        "update app_sessions set expires_at=now()-interval '1 second' where session_token_hash='newsession'",
      );
      assert.equal(await rpc('session', 'newsession', 'newdevice'), null);
      await rpc('logout', 'session3', 'device3');
      assert.equal(await rpc('session', 'session3', 'device3'), null);
      await db.exec(
        "update access_codes set enabled=false where code_hash='b'",
      );
      assert.equal(await rpc('session', 'session2', 'device2'), null);
      assert.equal(
        (await rpc('auth', 'b', 'device2', 'session4')).status,
        'denied',
      );
    },
  );
});
