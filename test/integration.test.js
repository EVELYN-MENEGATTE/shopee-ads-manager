import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeServer } from '../src/server.js';
import { createShopee } from '../src/shopee.js';

async function temporaryStorage(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gabits-ads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const config = {
  partnerId: 11, shopId: 22, partnerKey: 'fixture-signing-key',
  origin: 'https://openplatform.shopee.com.br',
  redirectUrl: 'https://gabits.example/api/shopee/callback'
};

const tokenPair = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expire_in: 14400 };

function verifySigning(url, shop = false) {
  assert.equal(url.origin, config.origin);
  const timestamp = url.searchParams.get('timestamp');
  const suffix = shop ? `${tokenPair.access_token}${config.shopId}` : '';
  const expected = createHmac('sha256', config.partnerKey)
    .update(`${config.partnerId}${url.pathname}${timestamp}${suffix}`).digest('hex');
  assert.equal(url.searchParams.get('sign'), expected);
  assert.equal(url.searchParams.get('partner_id'), '11');
}

test('renova apenas uma vez, assina as chamadas e reutiliza o refresh token persistido', async t => {
  const dataDir = await temporaryStorage(t);
  let refreshes = 0;
  const get = async (url, init) => {
    const isRefresh = url.pathname === '/api/v2/auth/access_token/get';
    verifySigning(url, !isRefresh);
    if (isRefresh) {
      refreshes++;
      assert.deepEqual(JSON.parse(init.body), { partner_id: 11, shop_id: 22, refresh_token: 'fixture-seed' });
      return Response.json(tokenPair);
    }
    assert.equal(url.searchParams.get('shop_id'), '22');
    return Response.json({ response: { ok: true } });
  };
  const options = { ...config, dataDir, seedToken: 'fixture-seed' };
  const shopee = createShopee(options, get);
  const responses = await Promise.all([shopee.get('test/first'), shopee.get('test/second')]);
  assert.deepEqual(responses, [{ ok: true }, { ok: true }]);
  const restarted = createShopee(options, get);
  await restarted.get('test/third');
  assert.equal(refreshes, 1);
  const stored = JSON.parse(await readFile(join(dataDir, 'shopee-tokens.json'), 'utf8'));
  assert.equal(stored.refreshToken, tokenPair.refresh_token);
});

test('protege o painel, recebe autorização e consulta campanhas paginadas e catálogo', async t => {
  const dataDir = await temporaryStorage(t);
  const env = {
    APP_USER: 'test', APP_PASSWORD: 'fixture-only-password', DATA_DIR: dataDir,
    SHOPEE_PARTNER_ID: '11', SHOPEE_SHOP_ID: '22', SHOPEE_PARTNER_KEY: config.partnerKey,
    SHOPEE_REDIRECT_URL: config.redirectUrl
  };
  const fetcher = async (url, init) => {
    const query = url.searchParams;
    const path = url.pathname.split('/').at(-1);
    verifySigning(url, init.method !== 'POST');
    switch (path) {
      case 'get':
        assert.equal(url.pathname, '/api/v2/auth/token/get');
        assert.deepEqual(JSON.parse(init.body), { code: 'fictional-code', partner_id: 11, shop_id: 22 });
        return Response.json(tokenPair);
      case 'get_product_level_campaign_id_list':
        return query.get('offset') === '0'
          ? Response.json({ response: { campaign_list: [{ campaign_id: 101 }], has_next_page: true } })
          : Response.json({ response: { campaign_list: [{ campaign_id: 102 }], has_next_page: false } });
      case 'get_product_level_campaign_setting_info':
        assert.equal(query.get('campaign_id_list'), '101,102');
        return Response.json({ response: { campaign_list: [
          { campaign_id: 101, common_info: { ad_name: 'Bandeira', campaign_status: 'ongoing', item_id_list: [51] } },
          { campaign_id: 102, common_info: { ad_name: 'Ecobag', campaign_status: 'paused', item_id_list: [52] } }
        ] } });
      case 'get_product_campaign_daily_performance':
        assert.equal(query.get('start_date'), '01-12-2026');
        return Response.json({ response: { campaign_list: [
          { campaign_id: 101, metrics_list: [
            { date: '01-12-2026', expense: 10, broad_gmv: 57, direct_gmv: 50, clicks: 23, impression: 100, broad_order: 2, direct_order: 2 },
            { date: '02-12-2026', expense: 20, broad_gmv: 86, direct_gmv: 65, clicks: 30, impression: 140, broad_order: 3, direct_order: 2 }
          ] }
        ] } });
      case 'get_item_list':
        return Response.json({ response: { item: [{ item_id: 51 }, { item_id: 52 }], has_next_page: false } });
      case 'get_item_base_info':
        assert.equal(query.get('item_id_list'), '51,52');
        return Response.json({
          warning: 'Partial item data',
          request_id: 'mock-partial-catalog',
          response: { item_list: [{ item_id: 51, item_name: 'Bandeira' }] }
        });
      case 'get_item_extra_info':
        return Response.json({ response: { item_list: [{ item_id: 52, sale: 42, views: 300, likes: 15 }] } });
      default:
        assert.fail(`Endpoint inesperado: ${path}`);
    }
  };
  const { server } = makeServer(env, fetcher);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Basic ${Buffer.from('test:fixture-only-password').toString('base64')}` };
  const visit = path => fetch(origin + path, { headers, redirect: 'manual' });
  assert.equal((await fetch(origin)).status, 401);
  assert.match(await (await visit('/')).text(), /Gabits Ads Manager/);
  assert.equal((await visit('/.env')).status, 404);

  const redirect = await visit('/api/shopee/connect');
  assert.equal(redirect.status, 303);
  const authorization = new URL(redirect.headers.get('location'));
  verifySigning(authorization);
  const callback = new URL(authorization.searchParams.get('redirect'));
  callback.searchParams.set('code', 'fictional-code');
  callback.searchParams.set('shop_id', '123');
  assert.equal((await visit(callback.pathname + callback.search)).status, 400);
  callback.searchParams.set('shop_id', '22');
  const callbackResponse = await visit(callback.pathname + callback.search);
  assert.equal(callbackResponse.status, 303);
  assert.equal(callbackResponse.headers.get('location'), '/');
  assert.equal((await visit(callback.pathname + callback.search)).status, 400);

  assert.equal((await visit('/api/report?start=2026-11-01&end=2026-12-07')).status, 400);
  const result = await visit('/api/report?start=2026-12-01&end=2026-12-07');
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.campaigns[0].spend, 30);
  assert.equal(body.campaigns[0].directRevenue, 115);
  assert.equal(body.campaigns[1].spend, null);
  assert.equal(body.coverageComplete, true);
  assert.equal(body.catalogComplete, false);
  assert.deepEqual(body.campaigns[0].productIds, ['51']);
  assert.equal(body.campaigns[0].daily[1].date, '2026-12-02');
  assert.equal(body.campaigns[0].daily[1].spend, 20);
  assert.equal(body.advertisedProducts[0].id, '51');
  assert.deepEqual(body.products, [{ id: '52', name: null, sales: 42, views: 300, likes: 15, stock: null }]);
  assert.doesNotMatch(JSON.stringify(body), /fixture-access|fixture-refresh/);
});
