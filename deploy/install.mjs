import { pathToFileURL } from 'node:url';
import { parseID } from '../src/request-validation.js';
import { workerMetadata, workerModules, workerUpload } from './bundle.mjs';

const baseURL = 'https://api.cloudflare.com/client/v4';
const binding = (type, name, text) => ({ type, name, text });
const deploymentValues = (env, key) => (env[key] ?? '').trim();

export function installConfig(env) {
  const token = deploymentValues(env, 'CF_API_TOKEN');
  const accountId = deploymentValues(env, 'CF_ACCOUNT_ID');
  const name = deploymentValues(env, 'WORKER_NAME');
  const storeName = deploymentValues(env, 'STORE_NAME');
  const partnerId = deploymentValues(env, 'SHOPEE_PARTNER_ID');
  const shopId = deploymentValues(env, 'SHOPEE_SHOP_ID');
  const partnerKey = deploymentValues(env, 'SHOPEE_PARTNER_KEY');
  const password = env.APP_PASSWORD ?? '';
  const user = deploymentValues(env, 'APP_USER') || 'gabits-admin';
  if (!token || !/^[a-f0-9]{32}$/i.test(accountId)) throw new Error('Configure CF_API_TOKEN e CF_ACCOUNT_ID.');
  if (!/^[a-z][a-z0-9-]{2,50}[a-z0-9]$/.test(name)) throw new Error('Use um WORKER_NAME exclusivo, em minúsculas, com 4 a 52 caracteres.');
  if (!storeName || storeName.length > 80) throw new Error('Configure STORE_NAME com até 80 caracteres.');
  if (!parseID(partnerId) || !parseID(shopId) || !partnerKey) {
    throw new Error('Configure SHOPEE_PARTNER_ID, SHOPEE_SHOP_ID e SHOPEE_PARTNER_KEY de produção.');
  }
  if (password.length < 16 || !/^[a-z0-9_.-]{3,40}$/i.test(user)) {
    throw new Error('Use uma APP_PASSWORD exclusiva com 16 ou mais caracteres e um APP_USER válido.');
  }
  return { accountId, token, name, storeName, partnerId, shopId, partnerKey, password, user };
}

export async function installCustomer(env, fetcher = fetch) {
  const { accountId, token, name, storeName, partnerId, shopId, partnerKey, password, user } = installConfig(env);
  const account = `/accounts/${accountId}`;
  const script = `${account}/workers/scripts/${name}`;
  async function api(path, method = 'GET', body, allow404 = false) {
    const headers = { Authorization: `Bearer ${token}` };
    const payload = body instanceof FormData || body == null ? body : JSON.stringify(body);
    if (typeof payload === 'string') headers['Content-Type'] = 'application/json';
    const response = await fetcher(`${baseURL}${path}`, {
      method, headers, body: payload, redirect: 'manual', signal: AbortSignal.timeout(30_000)
    });
    if (response.status === 404 && allow404) return null;
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) {
      const codes = result?.errors?.map(error => error.code).join(', ');
      throw new Error(`Cloudflare retornou HTTP ${response.status}${codes ? ` (códigos ${codes})` : ''}.`);
    }
    return result.result ?? {};
  }

  const namespace = await api(`${account}/workers/subdomain`);
  if (!/^[a-z0-9-]+$/i.test(namespace.subdomain ?? '')) {
    throw new Error('Ative o subdomínio workers.dev na conta Cloudflare do cliente.');
  }
  const existing = await api(`${script}/settings`, 'GET', undefined, true);
  if (existing) throw new Error('Esse Worker já existe. Use um nome novo para preservar a instalação atual.');
  const origin = `https://${name}.${namespace.subdomain}.workers.dev`;
  const bindings = [
    { type: 'durable_object_namespace', name: 'SHOPEE_CONNECTION', class_name: 'ShopeeConnection' },
    binding('plain_text', 'APP_ORIGIN', origin),
    binding('plain_text', 'STORE_NAME', storeName),
    binding('plain_text', 'APP_USER', user),
    binding('plain_text', 'SHOPEE_PARTNER_ID', partnerId),
    binding('plain_text', 'SHOPEE_SHOP_ID', shopId),
    binding('secret_text', 'SHOPEE_PARTNER_KEY', partnerKey),
    binding('secret_text', 'APP_PASSWORD', password)
  ];
  const upload = workerUpload(workerMetadata(bindings, true), await workerModules());
  await api(script, 'PUT', upload);
  try {
    await api(`${script}/subdomain`, 'POST', { enabled: true, previews_enabled: false });
  } catch (error) {
    throw new Error(`O Worker foi criado, mas o domínio não foi ativado. Abra ${name} em Workers e ative workers.dev. ${error.message}`);
  }
  return { url: origin, redirectDomain: origin, callback: origin + '/api/shopee/callback', user };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await installCustomer(process.env);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
