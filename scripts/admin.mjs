import { createHmac, randomInt } from 'node:crypto';

const usage = [
  'Usage: node --env-file=.env.local scripts/admin.mjs generate [1-100]',
  '       node --env-file=.env.local scripts/admin.mjs people',
  '       node --env-file=.env.local scripts/admin.mjs reset-device PROFILE_UUID',
].join('\n');

async function main() {
  const [command, argument, ...extra] = process.argv.slice(2);
  const count = Number(argument ?? 1);
  const valid =
    !extra.length &&
    ((command === 'generate' &&
      Number.isInteger(count) &&
      count >= 1 &&
      count <= 100) ||
      (command === 'people' && argument === undefined) ||
      (command === 'reset-device' &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(argument ?? '')));
  if (!valid) throw new Error(usage);
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, APP_SECRET } = process.env;
  if (
    !SUPABASE_URL ||
    !SUPABASE_SECRET_KEY ||
    !APP_SECRET ||
    Buffer.byteLength(APP_SECRET) < 32
  ) {
    throw new Error(
      'Set SUPABASE_URL, SUPABASE_SECRET_KEY and a 32-byte or longer APP_SECRET.',
    );
  }
  const project = new URL(SUPABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(project.hostname);
  if (
    !(
      project.protocol === 'https:' ||
      (project.protocol === 'http:' && local)
    ) ||
    project.username ||
    project.password ||
    project.pathname !== '/' ||
    project.search ||
    project.hash
  ) {
    throw new Error(
      'SUPABASE_URL must be the HTTPS project origin or local Supabase origin.',
    );
  }
  async function request(path, args) {
    const headers = { apikey: SUPABASE_SECRET_KEY };
    // Modern sb_secret keys belong in apikey. Legacy service_role keys are JWTs.
    if (SUPABASE_SECRET_KEY.split('.').length === 3)
      headers.Authorization = 'Bearer ' + SUPABASE_SECRET_KEY;
    if (args) headers['Content-Type'] = 'application/json';
    const response = await fetch(new URL('/rest/v1/' + path, project), {
      method: args ? 'POST' : 'GET',
      headers,
      redirect: 'error',
      body: args ? JSON.stringify(args) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new Error(
        'Supabase returned HTTP ' +
          response.status +
          '. Check the migration and server credentials.',
      );
    return response.json();
  }
  if (command === 'people') {
    const people = await request(
      'profiles?select=id,display_name,emoji&order=created_at',
    );
    for (const p of people)
      console.log(
        p.id,
        JSON.stringify(p.display_name),
        JSON.stringify(p.emoji),
      );
    return;
  }
  if (command === 'reset-device') {
    const changed = await request('rpc/uw_reset', { p_profile: argument });
    if (!changed)
      throw new Error('No enabled account matched that profile ID.');
    console.log(
      'Device and sessions revoked. The original code can now bind one new browser.',
    );
    return;
  }
  for (let issued = 0, attempts = 0; issued < count; attempts++) {
    if (attempts > count * 100)
      throw new Error('Too many collisions in the four-digit code space.');
    const code = String(randomInt(0, 10_000)).padStart(4, '0');
    const hash = createHmac('sha256', APP_SECRET)
      .update('code:' + code)
      .digest('hex');
    if (await request('rpc/uw_issue', { p_code_hash: hash })) {
      console.log(code);
      issued++;
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
