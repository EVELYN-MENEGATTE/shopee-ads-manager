import { DurableObject } from 'cloudflare:workers';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createShopee, ShopeeError } from '../src/shopee.js';
import { loadReport } from '../src/report.js';
import { dateRange, parseID } from '../src/request-validation.js';
import { automaticPeriod, defaultSettings, nextAutomaticRun, retryTime,
  snapshotStore, summarizeReport, validSettings } from '../src/automation.js';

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
    this.snapshots = snapshotStore(ctx.storage);
    ctx.blockConcurrencyWhile(async () => this.snapshots.initialize());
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

  async activateSchedule() {
    if (await this.storage.getAlarm() !== null) return;
    const latest = this.snapshots.latest();
    const today = automaticPeriod().today;
    await this.storage.setAlarm(latest?.day === today ? nextAutomaticRun() : Date.now() + 1_000);
  }

  async status() {
    const credentialsSaved = await this.client.hasTokens();
    if (credentialsSaved) await this.activateSchedule();
    return {
      credentialsSaved,
      automation: {
        nextRunAt: await this.storage.getAlarm(),
        latest: this.snapshots.latest(),
        lastRun: await this.storage.get('syncState') ?? null,
        settings: await this.storage.get('analysisSettings') ?? null
      }
    };
  }

  async latestReport() {
    const latest = this.snapshots.latest();
    if (!latest) return null;
    const payload = this.snapshots.read(latest.start, latest.end, true);
    return payload && { ...payload, start: latest.start, end: latest.end };
  }

  async readHistory() {
    return this.snapshots.history().map(({ day, start, end, saved_at, source, summary }) => ({
      day, start, end, saved_at, source, campaigns: summary.campaigns, products: summary.products,
      spend: summary.spend, directOrders: summary.directOrders, directRevenue: summary.directRevenue,
      catalogComplete: summary.catalogComplete
    }));
  }

  async saveSettings(settings) {
    await this.storage.put('analysisSettings', settings);
    const latest = this.snapshots.latest();
    if (latest) {
      const report = this.snapshots.read(latest.start, latest.end, true);
      if (report) {
        this.snapshots.save({ today: latest.day, start: latest.start, end: latest.end },
          report, summarizeReport(report, settings, Date.now()), latest.saved_at, latest.source);
      }
    }
    return settings;
  }

  async alarm() {
    if (!await this.client.hasTokens()) return;
    let next = nextAutomaticRun();
    try {
      const period = automaticPeriod();
      // Save a retry before external work so a hard runtime failure still has a future invocation.
      await this.storage.setAlarm(Date.now() + 30 * 60_000);
      const result = await this.report(period.start, period.end, true, 'automatic');
      if (result.status === 200) {
        await this.storage.put('syncState', { status: 'success', at: Date.now(), failures: 0 });
      } else {
        const previous = await this.storage.get('syncState');
        const failures = (previous?.failures ?? 0) + 1;
        next = retryTime(Date.now(), failures);
        await this.storage.put('syncState', { status: 'error', at: Date.now(), failures, error: result.error });
      }
    } catch {
      const previous = await this.storage.get('syncState');
      const failures = (previous?.failures ?? 0) + 1;
      next = retryTime(Date.now(), failures);
      await this.storage.put('syncState', {
        status: 'error', at: Date.now(), failures, error: 'A atualização automática falhou. A última consulta salva foi preservada.'
      });
    } finally {
      await this.storage.setAlarm(next);
    }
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
      await this.storage.setAlarm(Date.now() + 1_000);
      return { status: 200 };
    } catch (error) {
      return upstreamError(error);
    } finally {
      this.connecting = false;
    }
  }

  async report(start, end, fresh = false, source = 'manual') {
    if (!fresh) {
      const saved = this.snapshots.read(start, end, true);
      if (saved) return { status: 200, payload: saved };
    }
    if (this.connecting || this.pendingReport) {
      return { status: 409, error: 'Já há uma atualização em andamento. Tente novamente em instantes.' };
    }
    this.pendingReport = loadReport(this.client.get, start, end);
    try {
      const payload = await this.pendingReport;
      const now = Date.now();
      const period = automaticPeriod(now);
      const latest = this.snapshots.latest();
      const productCount = payload.products.length + payload.advertisedProducts.length;
      if (latest?.summary.products > 0 && productCount === 0 && !payload.catalogComplete) {
        return { status: 502, error: 'A Shopee não devolveu o catálogo. O último relatório foi preservado.' };
      }
      if (start === period.start && end === period.end) {
        const settings = await this.storage.get('analysisSettings') ?? defaultSettings;
        const summary = summarizeReport(payload, settings, now);
        this.snapshots.save(period, payload, summary, now, source);
      }
      return { status: 200, payload: { ...payload, savedAt: now, source } };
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
        if (request.method !== 'GET' && request.method !== 'HEAD' &&
            !(request.method === 'PUT' && url.pathname === '/api/analysis-settings')) {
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
        const expected = Buffer.from(`${env.APP_USER || 'gabits-admin'}:${env.APP_PASSWORD}`).toString('base64');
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
        const partnerId = parseID(env.SHOPEE_PARTNER_ID);
        const shopId = parseID(env.SHOPEE_SHOP_ID);
        const ready = Boolean(partnerId && shopId && env.SHOPEE_PARTNER_KEY);
        const stub = ready ? env.SHOPEE_CONNECTION.getByName(`${partnerId}:${shopId}`) : null;
        if (url.pathname === '/api/analysis-settings' && request.method === 'PUT') {
          if (!stub) return json({ error: 'Configure a integração antes de salvar.' }, 409);
          if (request.headers.get('Origin') !== env.APP_ORIGIN ||
              request.headers.get('Sec-Fetch-Site') === 'cross-site') {
            return json({ error: 'Salve as margens pelo painel.' }, 403);
          }
          if (!request.headers.get('Content-Type')?.startsWith('application/json')) {
            return json({ error: 'Envie configurações em JSON.' }, 415);
          }
          const body = await request.text();
          if (body.length > 1024) return json({ error: 'Configurações acima do limite.' }, 413);
          let settings;
          try { settings = JSON.parse(body); } catch { return json({ error: 'Configuração inválida.' }, 400); }
          if (!validSettings(settings)) return json({ error: 'Informe margens e limite dentro dos valores permitidos.' }, 400);
          const { margin, target, investmentFloor } = settings;
          return json(await stub.saveSettings({ margin, target, investmentFloor }));
        }
        if (request.method !== 'GET') return json({ error: 'Método indisponível.' }, 405, { Allow: 'GET' });
        if (url.pathname === '/api/status') {
          return json({
            configured: ready, canAuthorize: ready, storeName: env.STORE_NAME || 'Minha loja',
            ...(stub ? await stub.status() : { credentialsSaved: false })
          });
        }
        if (!stub) return json({ error: 'Configure a chave e o Shop ID no servidor.' }, 409);
        if (url.pathname === '/api/history') return json(await stub.readHistory());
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
          if (url.searchParams.get('latest') === '1') {
            const latest = await stub.latestReport();
            return latest ? json(latest) : json({ error: 'Nenhum relatório salvo.' }, 404);
          }
          const period = dateRange(url);
          if (!period) return json({ error: 'Selecione um período de até 30 dias.' }, 400);
          const result = await stub.report(period.start, period.end, url.searchParams.get('fresh') === '1');
          return json(result.payload ?? { error: result.error }, result.status);
        }
        return json({ error: 'Página indisponível.' }, 404);
      } catch {
        return json({ error: 'Falha no serviço do Gabits Ads Manager.' }, 500);
      }
    }
  };
}
