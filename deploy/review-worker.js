export function reviewWorker(assets) {
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow'
  };

  async function matches(provided, expected) {
    const encoder = new TextEncoder();
    const [left, right] = await Promise.all([provided, expected].map(async value =>
      new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
    ));
    let difference = 0;
    for (let i = 0; i < left.length; i += 1) difference |= left[i] ^ right[i];
    return difference === 0;
  }

  return {
    async fetch(request, env) {
      if (!env.REVIEW_PASSWORD) return new Response('Avaliação indisponível.', { status: 503, headers });
      const expected = `Basic ${btoa(`shopee-review:${env.REVIEW_PASSWORD}`)}`;
      if (!await matches(request.headers.get('authorization') ?? '', expected)) {
        return new Response('Entre com a conta de avaliação.', {
          status: 401, headers: { ...headers, 'WWW-Authenticate': 'Basic realm="Gabits Ads Manager Review", charset="UTF-8"' }
        });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, HEAD' } });
      }
      const path = new URL(request.url).pathname;
      if (path === '/api/status') {
        return Response.json({ configured: false, canAuthorize: false, credentialsSaved: false, review: true }, { headers });
      }
      const asset = Object.hasOwn(assets, path) ? assets[path] : null;
      if (!asset) return new Response('Página indisponível.', { status: 404, headers });
      return new Response(request.method === 'HEAD' ? null : asset.body, {
        headers: { ...headers, 'Content-Type': asset.type }
      });
    }
  };
}
