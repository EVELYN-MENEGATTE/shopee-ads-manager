import { analyzeCampaign, analyzeProducts, divide as ratio, isActive } from './analysis.js';

const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const day = 86_400_000;
const labels = { ongoing: 'Ativa', active: 'Ativa', learning: 'Em aprendizado', paused: 'Pausada',
  ended: 'Encerrada', scheduled: 'Agendada', deleted: 'Excluída', closed: 'Fechada', unknown: 'Status indisponível' };
const demo = {
  coverageComplete: true,
  campaigns: [
    { id: '101', name: 'Bandeira personalizada 100 × 70', status: 'ongoing', impressions: 9350, clicks: 442, spend: 110, revenue: 970, orders: 16, directRevenue: 840, directOrders: 14 },
    { id: '102', name: 'Caneca personalizada 325 ml', status: 'ongoing', impressions: 5470, clicks: 185, spend: 92, revenue: 190, orders: 4, directRevenue: 135, directOrders: 3 },
    { id: '103', name: 'Ecobag estampada', status: 'learning', impressions: 680, clicks: 17, spend: 9, revenue: 0, orders: 0, directRevenue: 0, directOrders: 0 }
  ],
  products: [
    { id: '201', name: 'Mousepad 90 × 40 cm', sales: 46, views: 1870, likes: 93 },
    { id: '202', name: 'Mini bandeira de mesa', sales: 18, views: 920, likes: 48 },
    { id: '203', name: 'Adesivo decorativo', sales: 3, views: 210, likes: 11 }
  ]
};
for (const campaign of demo.campaigns) {
  const fields = ['impressions', 'clicks', 'spend', 'directRevenue', 'directOrders'];
  campaign.daily = Array.from({ length: 7 }, (_, index) => ({
    date: `2026-12-0${index + 1}`,
    ...Object.fromEntries(fields.map(field => [field,
      Math.floor(campaign[field] * (index + 1) / 7) - Math.floor(campaign[field] * index / 7)
    ]))
  }));
}
let report = demo;
let source = 'demo';
let liveAvailable = false;
let loading = false;
let selection;
let campaignResults = [];
let productResults = [];
const profileKey = 'gabits-analysis-profiles-v1';
let savedProfiles = {};
try {
  savedProfiles = JSON.parse(localStorage.getItem(profileKey) || '{}') ?? {};
} catch {
  savedProfiles = {};
}
const profileSet = kind => savedProfiles[`${source}:${kind}`] ?? {};
const normalize = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim();
const typedNumber = id => {
  const input = byId(id);
  return input.validity.valid && Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
};

const amount = value => value == null ? '—' : money.format(value);
const format = value => value == null ? '—' : number.format(value);
const percent = value => value == null ? '—' : `${number.format(value * 100)}%`;
const roas = value => value == null ? '—' : `${number.format(value)}×`;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function card(title, value) {
  const node = element('div', null, 'card');
  node.append(element('small', title), element('strong', value));
  return node;
}

function sum(campaigns, field) {
  return campaigns.every(campaign => campaign[field] != null)
    ? campaigns.reduce((total, campaign) => total + campaign[field], 0) : null;
}

function emptyRow(columns, message) {
  const row = element('tr');
  const cell = element('td', message);
  cell.colSpan = columns;
  row.append(cell);
  return row;
}

function badge(label, tone = '') {
  return element('span', label, `decision-tag ${tone}`);
}

function decisionCell(label, tone) {
  const cell = element('td');
  cell.append(badge(label, tone));
  return cell;
}

function detailsButton(kind, id, label = 'Detalhes', className = 'secondary details-button') {
  const button = element('button', label, className);
  button.type = 'button';
  button.dataset.analysisKind = kind;
  button.dataset.analysisId = id;
  return button;
}

function detailCell(kind, id) {
  const cell = element('td');
  cell.append(detailsButton(kind, id));
  return cell;
}

function detailMetrics(values) {
  const list = element('dl', null, 'detail-metrics');
  for (const [label, value] of values) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    list.append(item);
  }
  return list;
}

function displayCampaign(result) {
  const { all, mature, economics, trend, recentSpend } = result;
  const body = [
    badge(result.label, result.tone),
    element('p', result.reason),
    element('p', result.action),
    detailMetrics([
      ['ROAS direto do período', roas(all.roas)],
      ['ROAS direto consolidado', roas(economics.roas)],
      ['ROAS de equilíbrio', roas(all.breakEvenRoas)],
      ['ROAS para atingir a meta', roas(all.targetRoas)],
      ['CPA consolidado', amount(economics.cpa)],
      ['CPA máximo para a meta', amount(economics.maximumCPA)],
      ['CPC consolidado', amount(economics.cpc)],
      ['CPC estimado para a meta', amount(economics.maximumCPC)],
      ['Pedidos por clique', percent(economics.ordersPerClick)],
      ['Gasto com atribuição pendente', amount(recentSpend)],
      ['Amostra consolidada', `${format(mature.clicks)} cliques · ${format(mature.directOrders)} pedidos`],
      ['Confiança da recomendação', result.confidence]
    ]),
    element('p', 'O resultado estimado usa a receita direta e a margem informada. A Shopee pode atribuir compras até 7 dias depois do clique.')
  ];
  if (trend) {
    body.push(element('p', `Tendência no período consolidado: ROAS de ${roas(trend.from)} para ${roas(trend.to)} em duas janelas de ${trend.days} dias com dados.`));
  }
  if (result.peerCTR != null) {
    body.push(element('p', `CTR da campanha: ${percent(all.ctr)}. Mediana das campanhas ativas no mesmo posicionamento: ${percent(result.peerCTR)}.`));
  }
  return body;
}

function displayProduct(result) {
  const { product, demand, maximumCPA, testLimit, paidTotals, effectiveMargin } = result;
  const body = [
    badge(result.label, result.label === 'Candidato a teste' ? 'good' : ''),
    element('p', result.reason),
    detailMetrics([
      ['Demanda no catálogo', demand == null ? '—' : `${demand}/100`],
      ['Vendas do item', format(product.sales)],
      ['Visualizações', format(product.views)],
      ['Favoritos', format(product.likes)],
      ['Estoque disponível', format(product.stock)],
      ['Margem antes de Ads', percent(effectiveMargin)],
      ['CPA máximo para a meta', amount(maximumCPA)],
      ['Teto inicial do teste', amount(testLimit)]
    ])
  ];
  if (paidTotals) {
    body.push(element('p', `Campanhas com vínculo exclusivo a este item no período: gasto de ${amount(paidTotals.spend)}, ROAS direto de ${roas(ratio(paidTotals.directRevenue, paidTotals.spend))} e ${format(paidTotals.directOrders)} pedidos diretos atribuídos.`));
  }
  if (testLimit != null) {
    body.push(element('p', 'O teto corresponde a três vezes o CPA máximo. Use como limite de revisão e acompanhe a atribuição das vendas.'));
  } else {
    body.push(element('p', 'Informe um ticket esperado e uma margem acima da meta para calcular o teto do teste.'));
  }
  body.push(element('p', 'A pontuação compara vendas, visualizações e favoritos com os demais itens do catálogo consultado.'));
  return body;
}

function updateDetail() {
  if (!selection) return;
  const { kind, id } = selection;
  const campaignEntry = kind === 'campaign' ? campaignResults.find(entry => entry.campaign.id === id) : null;
  const productEntry = kind === 'product' ? productResults.find(entry => entry.product.id === id) : null;
  if (!campaignEntry && !productEntry) return;
  byId('analysis-kind').textContent = campaignEntry ? 'Análise de campanha' : 'Análise de produto';
  byId('analysis-title').textContent = campaignEntry?.campaign.name ?? productEntry?.product.name ?? `Produto ${id}`;
  byId('analysis-body').replaceChildren(...(campaignEntry
    ? displayCampaign(campaignEntry.result) : displayProduct(productEntry)));
}

function openDetail(kind, id) {
  selection = { kind, id };
  const profile = profileSet(kind)[id];
  byId('analysis-margin').value = profile?.margin == null ? '' : (profile.margin * 100).toFixed(2);
  byId('analysis-ticket').value = profile?.ticket ?? '';
  byId('analysis-ticket-label').hidden = kind === 'campaign';
  byId('analysis-profile-help').textContent = 'O valor fica neste navegador. Deixe a margem em branco para voltar à margem geral.';
  byId('analysis-feedback').textContent = '';
  updateDetail();
  byId('analysis-dialog').showModal();
}

function renderChart(campaigns) {
  const shown = campaigns.filter(campaign => campaign.spend != null && campaign.directRevenue != null)
    .sort((a, b) => b.spend - a.spend).slice(0, 4);
  const max = Math.max(1, ...shown.flatMap(campaign => [campaign.spend, campaign.directRevenue]));
  const rows = shown.map(campaign => {
    const row = element('div', null, 'chart-row');
    row.append(element('strong', campaign.name));
    for (const [label, value, tone] of [
      ['Investimento', campaign.spend, ''], ['Receita direta', campaign.directRevenue, 'revenue']
    ]) {
      const bar = element('div', null, `chart-bar ${tone}`);
      const meter = element('meter');
      meter.max = max;
      meter.value = value;
      meter.setAttribute('aria-label', `${label} de ${campaign.name}`);
      bar.append(meter, element('span', amount(value)));
      row.append(bar);
    }
    return row;
  });
  byId('chart').replaceChildren(...(rows.length ? rows : [element('p', 'Sem métricas neste período.')]));
}

function render() {
  const marginInput = byId('margin');
  const inputMargin = typedNumber('margin');
  const margin = marginInput.value === '' && source === 'demo' ? 0.48
    : inputMargin == null ? null : inputMargin / 100;
  const rawTarget = typedNumber('target');
  const target = rawTarget == null ? null : rawTarget / 100;
  const investmentFloor = typedNumber('investment-floor') ?? 40;
  const { campaigns, products, advertisedProducts = [], coverageComplete, catalogComplete = true } = report;
  const asOf = source === 'demo' ? '2026-12-19' : todayBrazil;
  const campaignProfiles = profileSet('campaign');

  campaignResults = campaigns.map(campaign => {
    const profile = campaignProfiles[campaign.id] ??
      (campaign.productIds?.length === 1 ? profileSet('product')[campaign.productIds[0]] : null);
    return { campaign, result: analyzeCampaign(campaign, { asOf, margin, target, campaigns, profile, investmentFloor }) };
  }).sort((a, b) => b.result.priority - a.result.priority ||
    b.result.risk - a.result.risk || (b.campaign.spend ?? 0) - (a.campaign.spend ?? 0));

  const spend = sum(campaigns, 'spend');
  const revenue = sum(campaigns, 'revenue');
  const directRevenue = sum(campaigns, 'directRevenue');
  byId('summary').replaceChildren(
    card('Investimento', amount(spend)),
    card('Receita atribuída', amount(revenue)),
    card('ROAS atribuído', roas(ratio(revenue, spend))),
    card('ROAS direto', roas(ratio(directRevenue, spend)))
  );

  renderChart(campaigns);
  const decisions = campaignResults.filter(entry => isActive(entry.campaign)).slice(0, 4).map(({ campaign, result }) => {
    const item = element('li');
    item.append(element('strong', campaign.name), badge(result.label, result.tone),
      detailsButton('campaign', campaign.id, 'Ver diagnóstico', 'analysis-link'));
    return item;
  });
  byId('decisions').replaceChildren(...(decisions.length ? decisions : [
    element('li', 'Consulte um período com campanhas ativas para ver as recomendações.')
  ]));

  const filter = byId('campaign-filter').value;
  const campaignQuery = normalize(byId('campaign-search').value);
  const rows = [];
  for (const { campaign, result } of campaignResults) {
    if (!normalize(campaign.name).includes(campaignQuery)) continue;
    if (filter === 'running' && !isActive(campaign)) continue;
    if (filter === 'review' && !['review', 'danger'].includes(result.tone)) continue;
    if (filter === 'scale' && result.label !== 'Testar escala gradual') continue;
    const row = element('tr');
    const name = element('td', campaign.name);
    name.append(element('small', labels[campaign.status] ?? campaign.status));
    const cost = element('td', amount(campaign.spend), 'numeric');
    cost.append(element('small', `CPC ${amount(result.all.cpc)}`));
    const returnCell = element('td', roas(result.all.roas), 'numeric');
    returnCell.append(element('small', `ACOS ${percent(result.all.acos)}`));
    const ctr = element('td', percent(result.all.ctr), 'numeric');
    ctr.append(element('small', `${format(campaign.clicks)} cliques · ${format(campaign.impressions)} exibições`));
    row.append(name, cost, element('td', amount(campaign.directRevenue), 'numeric'), returnCell,
      ctr, element('td', format(campaign.directOrders)), element('td', amount(result.all.contribution), 'numeric'),
      decisionCell(result.label, result.tone), detailCell('campaign', campaign.id));
    rows.push(row);
  }
  byId('campaign-count').textContent = `${rows.length} de ${campaigns.length} campanhas`;
  byId('campaigns').replaceChildren(...(rows.length ? rows : [emptyRow(9, 'Nenhuma campanha neste filtro.')]));

  const catalogMessage = catalogComplete
    ? '' : 'A Shopee retornou alguns dados incompletos. Campos indisponíveis aparecem como —.';
  const coverageMessage = coverageComplete
    ? 'Histórico do catálogo, com indicação de produtos vinculados a Ads.'
    : 'Algumas campanhas vieram sem vínculo completo. Confira a cobertura na Shopee antes de anunciar.';
  byId('catalog-description').textContent = [catalogMessage, coverageMessage].filter(Boolean).join(' ');
  productResults = analyzeProducts([...products, ...advertisedProducts.map(product => ({ ...product, advertised: true }))],
    { margin, target, coverageComplete, profiles: profileSet('product'), campaigns });
  const productQuery = normalize(byId('product-search').value);
  const productFilter = byId('product-filter').value;
  const productRows = [];
  for (const result of productResults) {
    const { product, label, demand } = result;
    if (!normalize(`${product.name ?? ''} ${product.id}`).includes(productQuery)) continue;
    if (productFilter === 'test' && label !== 'Candidato a teste') continue;
    if (productFilter === 'advertised' && !product.advertised) continue;
    if (productFilter === 'unadvertised' && product.advertised) continue;
    const row = element('tr');
    const name = element('td', product.name || `Produto ${product.id}`);
    if (demand != null) name.append(element('small', `Demanda ${demand}/100`));
    row.append(name, element('td', format(product.sales)), element('td', format(product.views)),
      element('td', format(product.likes)), decisionCell(label, label === 'Candidato a teste' ? 'good' : ''),
      detailCell('product', product.id));
    productRows.push(row);
  }
  byId('product-count').textContent = `${productRows.length} de ${productResults.length} produtos`;
  byId('products').replaceChildren(...(productRows.length ? productRows : [
    emptyRow(6, catalogComplete ? 'Nenhum produto neste filtro.' : 'Nenhum produto disponível neste filtro.')
  ]));
  updateDetail();
}

function showDemo() {
  report = demo;
  source = 'demo';
  byId('source').textContent = 'Dados de exemplo';
  byId('margin').placeholder = '48% no exemplo';
  byId('status').textContent = 'Exemplo simulado. Sem margem informada, o exemplo usa 48%.';
  render();
}

async function getJSON(path) {
  const response = await fetch(path);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Falha ao consultar o servidor.');
  return data;
}

async function checkStatus() {
  try {
    const status = await getJSON('/api/status');
    liveAvailable = status.credentialsSaved;
    byId('sync').disabled = !liveAvailable;
    byId('connect').hidden = !status.canAuthorize;
    if (status.review) {
      byId('connection').textContent = 'Ambiente de avaliação com dados simulados.';
      return;
    }
    if (status.credentialsSaved) {
      byId('connection').textContent = 'Autorização configurada';
      byId('connect').textContent = 'Reautorizar loja';
    } else {
      byId('connection').textContent = status.configured ? 'Aguardando autorização' : 'Shopee por configurar';
    }
  } catch {
    byId('connection').textContent = 'Status indisponível';
  }
}

byId('filters').addEventListener('submit', async event => {
  event.preventDefault();
  if (!liveAvailable || loading) return;
  const query = new URLSearchParams({ start: byId('start').value, end: byId('end').value });
  loading = true;
  byId('sync').disabled = true;
  byId('demo').disabled = true;
  byId('status').textContent = 'Consultando campanhas e catálogo…';
  try {
    report = await getJSON(`/api/report?${query}`);
    source = 'shopee';
    byId('source').textContent = 'Shopee · dados da loja';
    byId('margin').placeholder = 'Informe a margem';
    byId('status').textContent = `Período consultado de ${query.get('start').split('-').reverse().join('/')} a ${query.get('end').split('-').reverse().join('/')}.`;
    render();
  } catch (error) {
    byId('status').textContent = error.message;
  } finally {
    loading = false;
    byId('sync').disabled = !liveAvailable;
    byId('demo').disabled = false;
  }
});
byId('demo').addEventListener('click', () => {
  showDemo();
  location.hash = 'overview';
});
byId('margin-form').addEventListener('submit', event => event.preventDefault());
const nav = [...document.querySelectorAll('.sidebar nav a')];
function activeSection() {
  const hash = location.hash || '#overview';
  for (const link of nav) {
    if (link.hash === hash) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
addEventListener('hashchange', activeSection);
activeSection();
for (const id of ['margin', 'target', 'investment-floor', 'campaign-filter', 'campaign-search', 'product-filter', 'product-search']) {
  byId(id).addEventListener('input', render);
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-analysis-id]');
  if (button) openDetail(button.dataset.analysisKind, button.dataset.analysisId);
});
byId('close-analysis').addEventListener('click', () => byId('analysis-dialog').close());
byId('analysis-dialog').addEventListener('close', () => { selection = undefined; });
byId('analysis-profile').addEventListener('submit', event => {
  event.preventDefault();
  if (!selection) return;
  const { kind, id } = selection;
  const marginValue = typedNumber('analysis-margin');
  const margin = marginValue == null ? null : marginValue / 100;
  const ticket = kind === 'product' ? typedNumber('analysis-ticket') : null;
  const key = `${source}:${kind}`;
  savedProfiles[key] ??= {};
  if (margin == null && ticket == null) delete savedProfiles[key][id];
  else savedProfiles[key][id] = { margin, ticket };
  let message = 'Análise recalculada e valores salvos neste navegador.';
  try {
    localStorage.setItem(profileKey, JSON.stringify(savedProfiles));
  } catch {
    message = 'Análise recalculada. Este navegador não permite salvar os valores para a próxima visita.';
  }
  render();
  byId('analysis-feedback').textContent = message;
});

const todayBrazil = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' }).format(new Date());
const isoDate = offset => new Date(Date.parse(todayBrazil) + offset * day).toISOString().slice(0, 10);
byId('start').value = isoDate(-28);
byId('end').value = isoDate(-1);
byId('start').max = todayBrazil;
byId('end').max = todayBrazil;
showDemo();
checkStatus();
