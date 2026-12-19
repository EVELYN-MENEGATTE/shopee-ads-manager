import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  automaticPeriod, defaultSettings, nextAutomaticRun, retryTime, snapshotStore, summarizeReport, validSettings
} from '../src/automation.js';
import { installCustomer } from '../deploy/install.mjs';

const now = Date.parse('2026-12-19T13:00:00Z');
const report = {
  products: [{ id: '20', name: 'Bandeira', sales: 80, views: 200, likes: 80, stock: 10 }],
  advertisedProducts: [],
  coverageComplete: true,
  catalogComplete: true,
  campaigns: []
};

function storageFixture() {
  const db = new DatabaseSync(':memory:');
  const values = new Map();
  let alarm = null;
  return {
    db,
    storage: {
      sql: {
        exec(query, ...args) {
          const statement = db.prepare(query);
          return /^SELECT/.test(query)
            ? { toArray: () => statement.all(...args) }
            : statement.run(...args);
        }
      },
      transactionSync(action) {
        db.exec('BEGIN');
        try { action(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
      },
      async get(key) { return values.get(key); },
      async put(key, value) { values.set(key, value); },
      async delete(key) { values.delete(key); },
      async getAlarm() { return alarm; },
      async setAlarm(at) { alarm = at; }
    }
  };
}

test('agenda para o próximo dia em Brasília e limita as novas tentativas', () => {
  assert.deepEqual(automaticPeriod(now), {today:'2026-12-19', start:'2026-11-21', end:'2026-12-18'});
  assert.equal(new Date(nextAutomaticRun(now)).toISOString(), '2026-12-20T09:00:00.000Z');
  assert.equal(retryTime(now, 1), now + 30 * 60_000);
  assert.equal(retryTime(now, 3), nextAutomaticRun(now));
});

test('salva um único relatório por dia, preserva textos e remove relatórios antigos', () => {
  const { storage, db } = storageFixture();
  try {
    const snapshots = snapshotStore(storage);
    snapshots.initialize();
    const old = now - 31 * 86_400_000;
    snapshots.save(automaticPeriod(old), report, summarizeReport(report, defaultSettings, old), old, 'automatic');
    const period = automaticPeriod(now);
    const large = { ...report, text: 'a'.repeat(64991) + '🦋'.repeat(80000) };
    const summary = summarizeReport(report, defaultSettings, now);
    snapshots.save(period, large, summary, now, 'automatic');
    assert.equal(snapshots.history().length, 1);
    assert.equal(snapshots.read(period.start, period.end, true).text, large.text);
    assert.equal(snapshots.latest().summary.groups.priority, 1);
    snapshots.save(period, report, summary, now + 5000, 'manual');
    assert.equal(snapshots.history().length, 1);
    assert.equal(snapshots.read(period.start, period.end, true).text, undefined);
    assert.equal(snapshots.latest().source, 'manual');
  } finally { db.close(); }
});

test('alarme executa coleta sem navegador, mantém o último relatório e agenda recuperação', async () => {
  const {storage,db} = storageFixture();
  const workerFile = new URL('../deploy/production-worker.js', import.meta.url);
  const workerBase = new URL('.', workerFile);
  const source = (await readFile(workerFile, 'utf8'))
    .replace("import { DurableObject } from 'cloudflare:workers';", 'class DurableObject {}')
    .replaceAll(/'\.\.\/src\/([^']+)'/g, (_, name) => JSON.stringify(new URL('../src/' + name, workerBase).href));
  const { ShopeeConnection, productionWorker } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const root = 'https://app.example';
  const env = { APP_ORIGIN:root, APP_PASSWORD:'fixture-only-password', SHOPEE_PARTNER_ID:'11', SHOPEE_SHOP_ID:'22', SHOPEE_PARTNER_KEY:'fixture-key' };
  const realFetch = globalThis.fetch;
  let fail = false;
  globalThis.fetch = async url => {
    const path = url.pathname.split('/').at(-1);
    if (fail) return Response.json({error:'fixture_server_error'});
    if (path === 'get_product_level_campaign_id_list') {
      return Response.json({response:{campaign_list:[], has_next_page:false}});
    }
    if (path === 'get_item_list') return Response.json({response:{item:[{item_id:20}], has_next_page:false}});
    if (path === 'get_item_base_info') return Response.json({response:{item_list:[{item_id:20,item_name:'Bandeira'}]}});
    if (path === 'get_item_extra_info') return Response.json({response:{item_list:[{item_id:20,sale:80,views:200,likes:80}]}});
    assert.fail(`Endpoint inesperado ${path}`);
  };
  try {
    const connection = new ShopeeConnection({storage, blockConcurrencyWhile: action => action()}, env);
    env.SHOPEE_CONNECTION = { getByName: id => { assert.equal(id,'11:22'); return connection; } };
    await storage.put('tokens', {partnerId:11,shopId:22,origin:'https://openplatform.shopee.com.br',
      accessToken:'fixture-access',refreshToken:'fixture-refresh',expiresAt:Date.now()+600_000});
    const worker = productionWorker({});
    const headers = { authorization:'Basic '+Buffer.from('gabits-admin:'+env.APP_PASSWORD).toString('base64') };
    const visit = (path, options) => worker.fetch(new Request(root+path, options), env);
    assert.equal((await visit('/api/history')).status,401);
    assert.equal((await (await visit('/api/status',{headers})).json()).credentialsSaved,true);
    assert.ok((await storage.getAlarm()) >= Date.now());
    await connection.alarm();
    const [latest] = await (await visit('/api/history',{headers})).json();
    assert.equal(latest.products,1);
    assert.equal(latest.source,'automatic');
    assert.equal((await storage.get('syncState')).status,'success');
    fail=true;
    await connection.alarm();
    assert.equal((await storage.get('syncState')).status,'error');
    assert.deepEqual(await connection.readHistory(),[latest]);
    const valid = {margin:42,target:20,investmentFloor:35};
    assert.equal(validSettings(valid),true);
    const settingsBody = { method:'PUT', headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify(valid) };
    assert.equal((await visit('/api/analysis-settings',settingsBody)).status,403);
    settingsBody.headers.Origin=root;
    assert.deepEqual(await (await visit('/api/analysis-settings',settingsBody)).json(), valid);
    assert.equal((await storage.get('analysisSettings')).margin,42);
  } finally { globalThis.fetch = realFetch; db.close(); }
});

test('instalador prepara implantação privada e recusa sobrescrever outro cliente', async () => {
  const env = {
    CF_ACCOUNT_ID: 'f'.repeat(32), CF_API_TOKEN: 'fixture-cf',
    WORKER_NAME:'ads-loja-teste', STORE_NAME:'Loja teste',
    SHOPEE_PARTNER_ID:'111', SHOPEE_SHOP_ID:'222', SHOPEE_PARTNER_KEY:'fixture-shopee',
    APP_PASSWORD:'fixture-app-password'
  };
  let existing = false;
  let uploaded = false;
  const fetcher = async (url, options) => {
    if (url.endsWith('/workers/subdomain')) return Response.json({success:true,result:{subdomain:'cliente'}});
    if (url.endsWith('/settings')) return existing ? Response.json({success:true,result:{}})
      : Response.json({success:false},{status:404});
    if (options.method==='PUT') {
      uploaded=true;
      const metadata=JSON.parse(await options.body.get('metadata').text());
      assert.deepEqual(metadata.migrations.steps[0].new_sqlite_classes,['ShopeeConnection']);
      assert.equal(metadata.bindings.find(binding=>binding.name==='SHOPEE_PARTNER_KEY').type,'secret_text');
      assert.ok(options.body.has('src/automation.js'));
    }
    return Response.json({success:true,result:{}});
  };
  const result=await installCustomer(env,fetcher);
  assert.equal(uploaded,true);
  assert.equal(result.callback,'https://ads-loja-teste.cliente.workers.dev/api/shopee/callback');
  existing=true;
  uploaded=false;
  await assert.rejects(()=>installCustomer(env,fetcher),/já existe/);
  assert.equal(uploaded,false);
});
