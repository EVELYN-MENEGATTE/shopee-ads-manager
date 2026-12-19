import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class ShopeeError extends Error {
  constructor(path, detail, status = 502) {
    super(`Shopee (${path}): ${detail}`);
    this.status = status;
  }
}

export function createShopee(config, fetcher = fetch) {
  const { partnerId, partnerKey, shopId, origin, redirectUrl, dataDir, seedToken, tokenStorage } = config;
  const storage = tokenStorage ?? localTokenStorage(dataDir);
  let pendingRefresh;

  function signedUrl(path, { query = {}, tokens } = {}) {
    const timestamp = Math.floor(Date.now() / 1000);
    const shopSignature = tokens ? `${tokens.accessToken}${shopId}` : '';
    const sign = createHmac('sha256', partnerKey)
      .update(`${partnerId}${path}${timestamp}${shopSignature}`)
      .digest('hex');
    const url = new URL(path, origin);
    url.search = new URLSearchParams({ ...query, partner_id: partnerId, timestamp, sign });
    if (tokens) {
      url.searchParams.set('shop_id', shopId);
      url.searchParams.set('access_token', tokens.accessToken);
    }
    return url;
  }

  async function request(path, options = {}) {
    const url = signedUrl(path, options);
    const body = options.body && JSON.stringify({ ...options.body, partner_id: partnerId, shop_id: shopId });
    const headers = { accept: 'application/json' };
    if (body) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetcher(url, {
        method: body ? 'POST' : 'GET',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      const detail = error?.name === 'TimeoutError' ? 'tempo limite excedido' : 'falha na conexão';
      throw new ShopeeError(path, `${detail} com ${url.hostname}`);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ShopeeError(path, `redirecionamento inesperado (HTTP ${response.status}) em ${url.hostname}`);
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw new ShopeeError(path, `resposta fora do formato JSON (HTTP ${response.status}) em ${url.hostname}`);
    }
    if (!response.ok || !result || typeof result !== 'object' || result.error ||
        (result.warning && !options.onWarning)) {
      const details = [response.ok ? '' : `HTTP ${response.status}`, result?.error,
        result?.warning ? 'resposta parcial' : '', result?.request_id].filter(Boolean);
      throw new ShopeeError(path, details.join(' · ') || 'resposta inválida');
    }
    if (result.warning) options.onWarning(result.request_id);
    return result.response ?? result;
  }

  async function storedTokens() {
    const tokens = await storage.read();
    if (!tokens) return seedToken ? { refreshToken: seedToken } : null;
    return tokens.partnerId === partnerId && tokens.shopId === shopId && tokens.origin === origin ? tokens : null;
  }

  async function saveTokens(result) {
    if (typeof result.access_token !== 'string' || !result.access_token ||
        typeof result.refresh_token !== 'string' || !result.refresh_token ||
        !Number.isFinite(result.expire_in) || result.expire_in <= 0) {
      throw new ShopeeError('auth', 'resposta de autorização incompleta');
    }
    const tokens = {
      partnerId, shopId, origin,
      accessToken: result.access_token,
      refreshToken: result.refresh_token,
      expiresAt: Date.now() + result.expire_in * 1000
    };
    await storage.write(tokens);
    return tokens;
  }

  async function currentTokens() {
    if (!pendingRefresh) {
      pendingRefresh = (async () => {
        const tokens = await storedTokens();
        if (!tokens?.refreshToken) throw new ShopeeError('auth', 'autorize a loja primeiro', 409);
        if (tokens.expiresAt > Date.now() + 60_000) return tokens;
        const result = await request('/api/v2/auth/access_token/get', {
          body: { refresh_token: tokens.refreshToken }
        });
        return saveTokens(result);
      })().finally(() => { pendingRefresh = undefined; });
    }
    return pendingRefresh;
  }

  return {
    async hasTokens() { return Boolean((await storedTokens())?.refreshToken); },
    authorizeUrl(state) {
      const redirect = new URL(redirectUrl);
      redirect.searchParams.set('state', state);
      return signedUrl('/api/v2/shop/auth_partner', { query: { redirect: redirect.href } });
    },
    async exchange(code) {
      if (pendingRefresh) await pendingRefresh.catch(() => {});
      pendingRefresh = request('/api/v2/auth/token/get', { body: { code } })
        .then(saveTokens)
        .finally(() => { pendingRefresh = undefined; });
      await pendingRefresh;
    },
    async get(path, query, onWarning) {
      return request(`/api/v2/${path}`, { query, onWarning, tokens: await currentTokens() });
    }
  };
}

function localTokenStorage(dataDir) {
  const tokenFile = join(dataDir, 'shopee-tokens.json');
  return {
    async read() {
      try {
        return JSON.parse(await readFile(tokenFile, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    },
    async write(tokens) {
      const temporary = join(dataDir, `tokens-${randomUUID()}.tmp`);
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify(tokens), { mode: 0o600, flag: 'wx' });
      await rename(temporary, tokenFile);
    }
  };
}
