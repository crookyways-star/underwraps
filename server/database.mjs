export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function database(name, args) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Missing database configuration');

  const headers = { 'Content-Type': 'application/json', apikey: key };
  // Supabase's newer secret keys are opaque. Only legacy service_role JWTs are bearer tokens.
  if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  const response = await fetch(new URL('/rest/v1/rpc/' + name, url), {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (error.code === '22023')
      throw new HttpError(
        400,
        'Check the submitted fields and the 50-gift limit.',
      );
    // Log identifiers useful to operators, never request arguments or database messages.
    console.error(
      'Supabase RPC failed',
      name,
      response.status,
      String(error.code || 'unknown').slice(0, 12),
    );
    throw new Error('Database unavailable');
  }
  const body = await response.text();
  return body ? JSON.parse(body) : null;
}
