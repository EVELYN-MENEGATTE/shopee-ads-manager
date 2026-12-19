import { DurableObject } from 'cloudflare:workers';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createShopee, ShopeeError } from '../src/shopee.js';
import { loadReport } from '../src/report.js';
import { dateRange, parseID } from '../src/request-validation.js';

const secureHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow'
};
const callbackPath = '/api/shopee/callback';

function redirect(location) {
  return new Response(null, { status: 303, headers: { ...secureHeaders, Location: location } });
}

function json(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { ...secureHeaders, ...headers } });
}

function equal(left, right) {
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export class ShopeeConnection extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.partnerId = parseID(env.SHOPEE_PARTNER_ID);
    this.shopId = parseID(env.SHOPEE_SHOP_ID);
    this.redirectUrl = new URL(callbackPath, env.APP_ORIGIN).href;
    this.pendingReport = null;
    this.connecting = false;
    this.client = createShopee({
      partnerId: this.partnerId,
      shopId: this.shopId,
      partnerKey: env.SHOPEE_PARTNER_KEY,
      origin: 'https://openplatform.shopee.com.br',
      tokenStorage: {
        read: () => this.storage.get('tokens'),
        write: tokens => this.storage.put('tokens', tokens)
      }
    });
  }

  async hasTokens() {
    return this.client.hasTokens();
  }

  async start(state) {
    if (this.connecting) return null;
    await this.storage.put('authorization', { state, expiresAt: Date.now() + 10 * 60_000 });
    const url = new URL('https://open.shopee.com.br/auth');
    url.search = new URLSearchParams({
      partner_id: this.partnerId, auth_type: 'seller',
      redirect_uri: this.redirectUrl, response_type: 'code', state
    });
    return url.href;
  }

  async finish(state, code) {
    if (this.connecting || this.pendingReport) return { status: 409, error: 'Aguarde a consulta atual e tente novamente.' };
    this.connecting = true;
    try {
      const authorization = await this.storage.get('authorization');
      if (!authorization || authorization.expiresAt <= Date.now() || !equal(authorization.state, state)) {
        return { status: 400, error: 'Autorização inválida ou expirada. Inicie novamente pelo painel.' };
      }
      await this.storage.delete('authorization');
      await this.client.exchange(code);
      return { status: 200 };
    } catch (error) {
      return upstreamError(error);
    } finally {
      this.connecting = false;
    }
  }

  async report(start, end) {
    if (this.connecting || this.pendingReport) {
      return { status: 409, error: 'Já há uma operação em andamento. Tente novamente em instantes.' };
    }
    this.pendingReport = loadReport(this.client.get, start, end);
    try {
      return { status: 200, payload: await this.pendingReport };
    } catch (error) {
      return upstreamError(error);
    } finally {
      this.pendingReport = null;
    }
  }
}

function upstreamError(error) {
  if (error instanceof ShopeeError) return { status: error.status, error: error.message };
  return { status: 502, error: 'A consulta à Shopee não pôde ser concluída.' };
}

export function productionWorker(assets) {
  return {
    async fetch(request, env) {
      try {
        const url = new URL(request.url);
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return json({ error: 'Método indisponível.' }, 405, { Allow: 'GET, HEAD' });
        }
        if (url.origin !== env.APP_ORIGIN) return json({ error: 'Endereço inválido.' }, 404);
        if (url.pathname === '/health') return json({ ok: true });
        if (url.pathname === callbackPath && !url.searchParams.has('code')) {
          return json({ error: 'Inicie a autorização pelo Gabits Ads Manager.' }, 400);
        }
        if (!(env.APP_PASSWORD?.length >= 16)) {
          return json({ error: 'Painel aguardando configuração de acesso.' }, 503);
        }
        const expected = Buffer.from(`gabits-admin:${env.APP_PASSWORD}`).toString('base64');
        const supplied = request.headers.get('authorization') ?? '';
        if (!equal(supplied, `Basic ${expected}`)) {
          return json({ error: 'Entre com a conta privada do painel.' }, 401,
            { 'WWW-Authenticate': 'Basic realm="Gabits Ads Manager", charset="UTF-8"' });
        }
        if (Object.hasOwn(assets, url.pathname)) {
          const { body, type } = assets[url.pathname];
          return new Response(request.method === 'HEAD' ? null : body, {
            headers: { ...secureHeaders, 'Content-Type': type }
          });
        }
        if (request.method !== 'GET') return json({ error: 'Método indisponível.' }, 405, { Allow: 'GET' });
        const partnerId = parseID(env.SHOPEE_PARTNER_ID);
        const shopId = parseID(env.SHOPEE_SHOP_ID);
        const ready = Boolean(partnerId && shopId && env.SHOPEE_PARTNER_KEY);
        const stub = ready ? env.SHOPEE_CONNECTION.getByName(`${partnerId}:${shopId}`) : null;
        if (url.pathname === '/api/status') {
          return json({ configured: ready, canAuthorize: ready, credentialsSaved: stub ? await stub.hasTokens() : false });
        }
        if (!stub) return json({ error: 'Configure a chave e o Shop ID no servidor.' }, 409);
        if (url.pathname === '/api/shopee/connect') {
          if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
            return json({ error: 'Abra a conexão pelo painel.' }, 403);
          }
          const state = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
          const location = await stub.start(state);
          return location ? redirect(location) : json({ error: 'Uma autorização está em andamento.' }, 409);
        }
        if (url.pathname === callbackPath) {
          const state = url.searchParams.get('state') ?? '';
          const code = url.searchParams.get('code');
          if (parseID(url.searchParams.get('shop_id')) !== shopId || !code || code.length > 512 || !/^[a-f0-9]{64}$/.test(state)) {
            return json({ error: 'Autorização inválida ou de outra loja.' }, 400);
          }
          const result = await stub.finish(state, code);
          return result.status === 200 ? redirect('/') : json({ error: result.error }, result.status);
        }
        if (url.pathname === '/api/report') {
          const period = dateRange(url);
          if (!period) return json({ error: 'Selecione um período de até 30 dias.' }, 400);
          const result = await stub.report(period.start, period.end);
          return json(result.payload ?? { error: result.error }, result.status);
        }
        return json({ error: 'Página indisponível.' }, 404);
      } catch {
        return json({ error: 'Falha no serviço do Gabits Ads Manager.' }, 500);
      }
    }
  };
}
