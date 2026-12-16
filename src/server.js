import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createShopee } from './shopee.js';
import { loadReport } from './report.js';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']]
]);
const callbackPath = '/api/shopee/callback';
const day = 86_400_000;

function parseID(value) {
  if (!/^\d+$/.test(value ?? '')) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function dateRange(url) {
  const end = url.searchParams.get('end');
  const start = url.searchParams.get('start');
  for (const value of [start, end]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value) return null;
  }
  const span = Date.parse(end) - Date.parse(start);
  return span >= 0 && span < 30 * day ? { start, end } : null;
}

export function makeServer(env = process.env, fetcher = fetch) {
  const host = env.HOST?.trim() || '127.0.0.1';
  const port = Number(env.PORT || 3000);
  const partnerId = parseID(env.SHOPEE_PARTNER_ID);
  const shopId = parseID(env.SHOPEE_SHOP_ID);
  const partnerKey = env.SHOPEE_PARTNER_KEY?.trim();
  const seedToken = env.SHOPEE_REFRESH_TOKEN?.trim();
  const redirectUrl = env.SHOPEE_REDIRECT_URL?.trim();
  const password = env.APP_PASSWORD;
  const configured = Boolean(partnerId && shopId && partnerKey);
  if ((partnerId || shopId || partnerKey || seedToken) && !configured) {
    throw new Error('Preencha SHOPEE_PARTNER_ID, SHOPEE_SHOP_ID e SHOPEE_PARTNER_KEY.');
  }
  if ((configured || !['127.0.0.1', '::1', 'localhost'].includes(host)) && !(password?.length >= 16)) {
    throw new Error('Defina APP_PASSWORD com pelo menos 16 caracteres.');
  }
  if (redirectUrl) {
    const callback = new URL(redirectUrl);
    if (callback.protocol !== 'https:' || callback.pathname !== callbackPath ||
        callback.username || callback.password || callback.search || callback.hash) {
      throw new Error('Use uma URL HTTPS com o caminho /api/shopee/callback.');
    }
  }
  const origin = new URL(env.SHOPEE_API_ORIGIN?.trim() || 'https://openplatform.shopee.com.br').origin;
  if (!['https://openplatform.shopee.com.br', 'https://partner.shopeemobile.com',
        'https://partner.test-stable.shopeemobile.com', 'https://openplatform.sandbox.test-stable.shopee.sg'].includes(origin)) {
    throw new Error('Configure um domínio oficial da Shopee em SHOPEE_API_ORIGIN.');
  }

  const shopee = configured ? createShopee({
    partnerId, shopId, partnerKey, origin, redirectUrl, seedToken, dataDir: env.DATA_DIR || '.data'
  }, fetcher) : null;
  const authDigest = password ? digest(`${env.APP_USER || 'admin'}:${password}`) : null;
  let authorization;
  let pendingReport;

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      if (authDigest) {
        const [scheme, value] = (req.headers.authorization ?? '').split(' ');
        const received = digest(scheme?.toLowerCase() === 'basic' && value ? Buffer.from(value, 'base64') : '');
        if (!timingSafeEqual(authDigest, received)) {
          res.setHeader('WWW-Authenticate', 'Basic realm="Gabits Ads Manager", charset="UTF-8"');
          return json(401, { error: 'Entre com o usuário e a senha do painel.' });
        }
      }
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return json(405, { error: 'Método indisponível.' });
      }
      const url = new URL(req.url, 'http://localhost');
      if (assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        const bytes = await readFile(new URL(`../public/${file}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': type });
        return res.end(bytes);
      }
      if (url.pathname === '/api/status') {
        return json(200, {
          configured, canAuthorize: Boolean(shopee && redirectUrl),
          credentialsSaved: Boolean(shopee && await shopee.hasTokens())
        });
      }
      if (url.pathname === '/api/shopee/connect' && shopee && redirectUrl) {
        if (req.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Abra a conexão pelo painel.' });
        authorization = { state: randomBytes(32).toString('hex'), until: Date.now() + 10 * 60_000 };
        res.writeHead(303, { Location: shopee.authorizeUrl(authorization.state) });
        return res.end();
      }
      if (url.pathname === callbackPath && shopee) {
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        if (!authorization || authorization.until < Date.now() || authorization.state !== state ||
            parseID(url.searchParams.get('shop_id')) !== shopId || !code || code.length > 512) {
          return json(400, { error: 'Autorização inválida, expirada ou de outra loja. Gere um novo link pelo painel.' });
        }
        authorization = undefined;
        await shopee.exchange(code);
        res.writeHead(303, { Location: '/' });
        return res.end();
      }
      if (url.pathname === '/api/report' && shopee) {
        const period = dateRange(url);
        if (!period) return json(400, { error: 'Selecione um período de até 30 dias.' });
        if (pendingReport) return json(409, { error: 'Já há uma consulta em andamento. Tente novamente ao terminar.' });
        pendingReport = loadReport(shopee.get, period.start, period.end).finally(() => { pendingReport = undefined; });
        return json(200, await pendingReport);
      }
      return json(404, { error: 'Página indisponível.' });
    } catch (error) {
      if (error.status) return json(error.status, { error: error.message });
      if (/^(Resposta da Shopee|A Shopee retornou)/.test(error.message)) {
        return json(502, { error: error.message });
      }
      return json(500, { error: 'Falha no servidor. Confira a configuração e o diretório de dados.' });
    }
  });
  return { server, host, port };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, host, port } = makeServer();
  server.listen(port, host, () => console.log(`Gabits Ads Manager em http://${host.includes(':') ? '[' + host + ']' : host}:${server.address().port}`));
}
