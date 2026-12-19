import { analyzeCampaign, catalogPriorities, divide as ratio, isActive } from './analysis.js';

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
let report = null;
let source = 'idle';
let selectedPeriod = '28';
let loadedPeriod = '';
const pages = { campaign: 1, product: 1 };
const pageSize = 12;
let liveAvailable = false;
let loading = false;
let serverAutomation = false;
let serverPreferences;
let lastHistoryDay = '';
let statusTimer;
const opportunityLabels = {
  priority: 'Teste prioritário', explore: 'Teste exploratório', existing: 'Já vinculado a Ads',
  'review-ads': 'Revisar Ads anterior', 'review-page': 'Revisar página', restock: 'Repor estoque',
  verify: 'Confirmar dados', observe: 'Observar demanda'
};
let selection;
let campaignResults = [];
let productResults = [];
const profileKey = 'gabits-analysis-profiles-v1';
let savedProfiles = {};
let preferences = {};
try {
  savedProfiles = JSON.parse(localStorage.getItem(profileKey) || '{}') ?? {};
  preferences = JSON.parse(localStorage.getItem('gabits-report-preferences-v1') || '{}') ?? {};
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
  const row = resultRow();
  const cell = element('td', message, 'empty-cell');
  cell.colSpan = columns;
  row.append(cell);
  return row;
}

function resultRow() {
  const row = element('tr');
  row.setAttribute('role', 'row');
  return row;
}

function dataCell(label, content, className = '') {
  const cell = element('td', content, className);
  cell.setAttribute('role', 'cell');
  if (label) cell.dataset.label = label;
  return cell;
}

function badge(label, tone = '') {
  return element('span', label, `decision-tag ${tone}`);
}

function decisionCell(label, tone) {
  const cell = dataCell('', null, 'decision-cell');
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
  const cell = dataCell('', null, 'details-cell');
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
      ['Resultado estimado no período', amount(all.contribution)],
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
    badge(opportunityLabels[result.group], result.group === 'priority' ? 'good' : ''),
    ...(result.group === 'review-ads' ? [element('p', 'Já houve investimento vinculado a este produto no período. Revise o resultado pago antes de retestar.')] : []),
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
  byId('close-analysis').focus();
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
  if (!report) {
    const labels = ['Investimento', 'Receita atribuída', 'ROAS atribuído', 'ROAS direto'];
    byId('summary').replaceChildren(...labels.map(label => card(label, '—')));
    renderCampaigns();
    renderProducts();
    return;
  }
  const { campaigns, coverageComplete, catalogComplete = true } = report;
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

  const catalogMessage = catalogComplete
    ? '' : 'A Shopee retornou alguns dados incompletos. Campos indisponíveis aparecem como —.';
  const coverageMessage = coverageComplete
    ? 'Histórico do catálogo e vínculo dos produtos com Ads.'
    : 'Algumas campanhas vieram sem vínculo completo. Confira a cobertura na Shopee antes de anunciar.';
  byId('catalog-description').textContent = [catalogMessage, coverageMessage].filter(Boolean).join(' ');
  productResults = catalogPriorities({ ...report, advertisedProducts: report.advertisedProducts ?? [] },
    { margin, target, profiles: profileSet('product') });
  byId('export-catalog').disabled = source !== 'shopee';
  byId('margin-notice').hidden = source !== 'shopee' || margin != null || !campaigns.some(isActive);
  byId('economics-summary').textContent = margin == null ? 'Margem geral pendente'
    : `Margem ${percent(margin)} · meta ${percent(target)}`;
  renderCampaigns();
  renderProducts();
  updateDetail();
}

function paginate(items, kind, total) {
  const last = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(pages[kind], last);
  pages[kind] = page;
  const offset = (page - 1) * pageSize;
  const label = kind === 'campaign' ? 'campanhas' : 'produtos';
  byId(`${kind}-count`).textContent = items.length
    ? `${offset + 1}–${Math.min(offset + pageSize, items.length)} de ${items.length} ${label}${items.length < total ? ` (${total} no total)` : ''}`
    : `0 de ${total} ${label}`;
  byId(`${kind}-prev`).disabled = page === 1;
  byId(`${kind}-next`).disabled = page === last;
  return items.slice(offset, offset + pageSize);
}

function renderCampaigns() {
  const filter = byId('campaign-filter').value;
  const query = normalize(byId('campaign-search').value);
  const sort = byId('campaign-sort').value;
  const rows = campaignResults.filter(({ campaign, result }) => {
    if (!normalize(campaign.name).includes(query)) return false;
    if (filter === 'running') return isActive(campaign);
    if (filter === 'review') return ['review', 'danger'].includes(result.tone);
    if (filter === 'scale') return result.label === 'Testar escala gradual';
    return true;
  });
  const order = {
    spend: entry => entry.campaign.spend,
    roas: entry => entry.result.all.roas,
    orders: entry => entry.campaign.directOrders
  }[sort];
  if (order) rows.sort((a, b) => (order(b) ?? -1) - (order(a) ?? -1));
  byId('campaign-clear').hidden = !query && filter === 'all' && sort === 'priority';

  const rendered = paginate(rows, 'campaign', campaignResults.length).map(({ campaign, result }) => {
    const row = resultRow();
    const name = dataCell('', campaign.name);
    name.append(element('small', labels[campaign.status] ?? campaign.status));
    const cost = dataCell('Investimento', amount(campaign.spend), 'numeric');
    cost.append(element('small', `CPC ${amount(result.all.cpc)}`));
    const returnCell = dataCell('ROAS direto', roas(result.all.roas), 'numeric');
    returnCell.append(element('small', `ACOS ${percent(result.all.acos)}`));
    const ctr = dataCell('CTR', percent(result.all.ctr), 'numeric table-extra');
    ctr.append(element('small', `${format(campaign.clicks)} cliques · ${format(campaign.impressions)} exibições`));
    row.append(name, cost, dataCell('Receita direta', amount(campaign.directRevenue), 'numeric table-extra'), returnCell,
      ctr, dataCell('Pedidos diretos', format(campaign.directOrders), 'table-extra'),
      dataCell('Resultado estimado', amount(result.all.contribution), 'numeric table-extra'),
      decisionCell(result.label, result.tone), detailCell('campaign', campaign.id));
    return row;
  });
  byId('campaigns').replaceChildren(...(rendered.length ? rendered : [
    emptyRow(9, report ? 'Nenhuma campanha corresponde aos filtros.' : 'Aguardando a consulta à Shopee.')
  ]));
}

function renderProducts() {
  const query = normalize(byId('product-search').value);
  const filter = byId('product-filter').value;
  const sort = byId('product-sort').value;
  const rows = productResults.filter(({ product, group }) => {
    if (!normalize(`${product.name ?? ''} ${product.id}`).includes(query)) return false;
    if (filter === 'advertised') return Boolean(product.advertised);
    if (filter === 'unadvertised') return !product.advertised;
    return filter === 'all' || group === filter;
  });
  if (sort === 'sales' || sort === 'views') {
    rows.sort((a, b) => (b.product[sort] ?? -1) - (a.product[sort] ?? -1));
  }
  byId('product-clear').hidden = !query && filter === 'all' && sort === 'priority';
  const rendered = paginate(rows, 'product', productResults.length).map(({ product, group, demand }) => {
    const label = opportunityLabels[group];
    const row = resultRow();
    const name = dataCell('', product.name || `Produto ${product.id}`);
    if (demand != null) name.append(element('small', `Demanda ${demand}/100`));
    row.append(name, dataCell('Vendas do item', format(product.sales)), dataCell('Visualizações', format(product.views)),
      dataCell('Favoritos', format(product.likes), 'table-extra'),
      decisionCell(label, group === 'priority' ? 'good' : group.startsWith('review') ? 'review' : ''), detailCell('product', product.id));
    return row;
  });
  byId('products').replaceChildren(...(rendered.length ? rendered : [
    emptyRow(6, report ? 'Nenhum produto corresponde aos filtros.' : 'Aguardando a consulta à Shopee.')
  ]));
}

function setSource(next, label) {
  source = next;
  byId('source').textContent = label;
  byId('source').dataset.state = next === 'shopee' ? 'live' : next;
}

function setStatus(label, state = '') {
  byId('status').textContent = label;
  byId('status').dataset.state = state;
}

function applyPreferences() {
  const settings = serverPreferences ?? preferences;
  byId('margin').value = settings.margin ?? '';
  byId('target').value = settings.target ?? '20';
  byId('investment-floor').value = settings.investmentFloor ?? '40';
}

function savePreferences() {
  if (source !== 'shopee') return;
  preferences = {
    margin: typedNumber('margin'),
    target: typedNumber('target'),
    investmentFloor: typedNumber('investment-floor')
  };
  try {
    localStorage.setItem('gabits-report-preferences-v1', JSON.stringify(preferences));
  } catch {
    // The current session still uses the form values.
  }
}

function setPeriod(period) {
  selectedPeriod = period;
  const custom = period === 'custom';
  for (const button of document.querySelectorAll('[data-period]')) {
    const active = button.dataset.period === period;
    button.setAttribute('aria-pressed', String(active));
    if (button.dataset.period === 'custom') button.setAttribute('aria-expanded', String(custom));
  }
  byId('custom-period').hidden = !custom;
  if (!custom) {
    byId('start').value = isoDate(-Number(period));
    byId('end').value = isoDate(-1);
  }
}

function showDemo(label = 'Dados simulados para explorar o painel.') {
  report = demo;
  loadedPeriod = '';
  setSource('demo', 'Dados de exemplo');
  byId('margin').value = '';
  byId('target').value = '20';
  byId('investment-floor').value = '40';
  byId('margin').placeholder = '48% no exemplo';
  byId('campaign-filter').value = 'all';
  pages.campaign = pages.product = 1;
  setStatus(label);
  render();
}

async function getJSON(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'Falha ao consultar o servidor.');
    error.status = response.status;
    throw error;
  }
  return data;
}

async function queryShopee(refresh = false) {
  if (!liveAvailable || loading) return;
  const start = byId('start').value;
  const end = byId('end').value;
  const duration = (Date.parse(end) - Date.parse(start)) / day;
  if (!Number.isFinite(duration) || duration < 0 || duration >= 30 || end > todayBrazil) {
    setStatus('Escolha um período válido de até 30 dias, com a data final até hoje.', 'error');
    return;
  }
  const query = new URLSearchParams({ start, end });
  if (refresh) query.set('fresh', '1');
  loading = true;
  byId('sync').disabled = true;
  byId('sync').textContent = 'Consultando…';
  byId('demo').disabled = true;
  byId('summary').setAttribute('aria-busy', 'true');
  for (const button of document.querySelectorAll('[data-period]')) button.disabled = true;
  setStatus(loadedPeriod ? `Consultando a Shopee. Exibindo ainda os dados de ${loadedPeriod}.`
    : 'Consultando campanhas e catálogo na Shopee…', 'loading');
  try {
    let newReport;
    for (let retry = 0; ; retry += 1) {
      try {
        newReport = await getJSON(`/api/report?${query}`);
        break;
      } catch (error) {
        if (error.status !== 409 || report || retry === 4 || refresh) throw error;
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
    }
    displayLiveReport(newReport, start, end);
    if (serverAutomation) refreshAutomation().catch(() => {});
  } catch (error) {
    if (serverAutomation && !loadedPeriod) {
      const saved = await getJSON('/api/report?latest=1').catch(() => null);
      if (saved) displayLiveReport(saved, saved.start, saved.end);
    }
    const earlier = loadedPeriod ? ` Continua em exibição o período de ${loadedPeriod}.` : '';
    setStatus(`${error.message}${earlier} Clique em Consultar Shopee para tentar novamente.`, 'error');
  } finally {
    loading = false;
    byId('sync').disabled = !liveAvailable;
    byId('sync').textContent = 'Consultar Shopee';
    byId('demo').disabled = false;
    byId('summary').setAttribute('aria-busy', 'false');
    for (const button of document.querySelectorAll('[data-period]')) button.disabled = false;
  }
}

function displayLiveReport(newReport, start, end) {
  const firstLive = source !== 'shopee';
  report = newReport;
  if (firstLive) {
    applyPreferences();
    if (report.campaigns.some(isActive)) byId('campaign-filter').value = 'running';
  }
  setSource('shopee', 'Shopee · dados reais');
  byId('margin').placeholder = 'Informe a margem';
  pages.campaign = pages.product = 1;
  loadedPeriod = `${start.split('-').reverse().join('/')} a ${end.split('-').reverse().join('/')}`;
  const savedAt = newReport.savedAt ? ` Carga ${newReport.source === 'automatic' ? 'automática' : 'manual'} de ${shortDateTime(newReport.savedAt)}.` : '';
  setStatus(`Dados de ${loadedPeriod}.${savedAt}`);
  render();
}

const shortDateTime = date => new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
}).format(date);

function showAutomation({ nextRunAt, latest, lastRun }) {
  byId('automation').hidden = !liveAvailable;
  const messages = [latest ? `Último relatório salvo em ${shortDateTime(latest.saved_at)}.`
    : 'Aguardando a primeira atualização automática.'];
  if (lastRun?.status === 'error') messages.push(`Falha em ${shortDateTime(lastRun.at)}. ${lastRun.error}`);
  byId('automation-status').textContent = messages.join(' ');
  byId('automation-next').textContent = nextRunAt ? `Próxima: ${shortDateTime(nextRunAt)}` : 'Agenda em configuração';
  const queue = [];
  for (const group of ['priority', 'explore', 'review-ads', 'review-page']) {
    const count = latest?.summary.groups[group];
    if (!count) continue;
    const button = element('button', `${count} para ${group === 'priority' ? 'teste prioritário'
      : group === 'explore' ? 'teste exploratório' : group === 'review-ads' ? 'rever em Ads' : 'revisar a página'}`, 'secondary');
    button.type = 'button';
    button.addEventListener('click', () => {
      byId('product-filter').value = group;
      byId('product-search').value = '';
      pages.product = 1;
      renderProducts();
      location.hash = 'product-section';
      byId('product-filter').focus({ preventScroll: true });
    });
    queue.push(button);
  }
  byId('automation-queue').replaceChildren(...queue);
}

async function refreshAutomation() {
  const status = await getJSON('/api/status');
  if (!status.automation) return;
  showAutomation(status.automation);
  const version = status.automation.latest?.saved_at ?? 'empty';
  if (lastHistoryDay === version) return Boolean(status.automation.latest);
  const history = await getJSON('/api/history');
  lastHistoryDay = version;
  const rows = history.map(item => {
    const row = resultRow();
    row.append(dataCell('', shortDateTime(item.saved_at)),
      dataCell('', item.source === 'automatic' ? 'Automática' : 'Manual'),
      dataCell('', format(item.campaigns)), dataCell('', format(item.products)),
      dataCell('', amount(item.spend)), dataCell('', format(item.directOrders)));
    return row;
  });
  byId('automation-history').replaceChildren(...(rows.length ? rows : [
    emptyRow(6, 'Nenhum relatório salvo ainda.')
  ]));
  return Boolean(status.automation.latest);
}

function csvField(value) {
  const data = value == null ? '' : String(value);
  const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/.test(data) ? "'" + data : data;
  return '"' + safe.replaceAll('"', '""') + '"';
}

byId('export-catalog').addEventListener('click', () => {
  if (source !== 'shopee') return;
  const rows = [['ID', 'Produto', 'Vendas', 'Visualizações', 'Favoritos', 'Estoque', 'Prioridade', 'Demanda / 100']];
  for (const { product, group, demand } of productResults) {
    rows.push([product.id, product.name, product.sales, product.views, product.likes, product.stock, opportunityLabels[group], demand]);
  }
  const csv = rows.map(row => row.map(csvField).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = `catalogo-shopee-${todayBrazil}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
});

async function waitForFirstSnapshot(automation) {
  if (!automation || automation.latest) return true;
  byId('sync').disabled = true;
  setStatus('Primeira coleta automática em andamento…', 'loading');
  let current = automation;
  for (let attempt = 0; attempt < 12 && current.lastRun?.status !== 'error'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2500));
    const status = await getJSON('/api/status').catch(() => null);
    if (!status?.automation) continue;
    current = status.automation;
    showAutomation(current);
    if (current.latest) return true;
  }
  byId('sync').disabled = false;
  setStatus(current.lastRun?.status === 'error' ? current.lastRun.error
    : 'A coleta automática continua em andamento. O histórico será atualizado assim que terminar.',
  current.lastRun?.status === 'error' ? 'error' : 'loading');
  return false;
}

async function checkStatus() {
  try {
    const status = await getJSON('/api/status');
    liveAvailable = status.credentialsSaved;
    serverAutomation = Boolean(status.automation);
    serverPreferences = status.automation?.settings;
    if (status.storeName) {
      byId('shop-name').textContent = status.storeName;
      byId('shop-context').textContent = status.storeName;
    }
    byId('save-global-settings').hidden = !serverAutomation;
    if (status.automation) showAutomation(status.automation);
    byId('connect').hidden = !status.canAuthorize;
    if (status.credentialsSaved) {
      byId('connection').textContent = 'Loja autorizada';
      byId('connect').textContent = 'Reautorizar loja';
      setSource('idle', 'Loja conectada');
      if (await waitForFirstSnapshot(status.automation)) await queryShopee();
      if (serverAutomation && !statusTimer) {
        statusTimer = setInterval(() => {
          if (!document.hidden) refreshAutomation().then(hasLatest => {
            if (hasLatest && source === 'idle') queryShopee();
          }).catch(() => {});
        }, 60_000);
      }
    } else {
      const label = status.review ? 'Ambiente de avaliação com dados simulados.'
        : status.configured ? 'Aguardando autorização da loja.' : 'Shopee por configurar.';
      byId('connection').textContent = label;
      showDemo(`${label} Exibindo dados de exemplo.`);
    }
  } catch {
    byId('connection').textContent = 'Status da conexão indisponível.';
    showDemo('Conexão indisponível. Exibindo dados de exemplo.');
  } finally {
    byId('summary').setAttribute('aria-busy', 'false');
  }
}

byId('filters').addEventListener('submit', event => {
  event.preventDefault();
  queryShopee(true);
});
for (const button of document.querySelectorAll('[data-period]')) {
  button.addEventListener('click', () => {
    const period = button.dataset.period;
    if (period === selectedPeriod) return;
    setPeriod(period);
    if (period === 'custom') byId('start').focus();
    else queryShopee();
  });
}
byId('demo').addEventListener('click', () => {
  showDemo();
  location.hash = 'overview';
});
for (const id of ['edit-economics', 'notice-economics']) {
  byId(id).addEventListener('click', () => {
    const details = byId('economics-settings');
    details.open = true;
    location.hash = 'campaign-section';
    byId('margin').focus({ preventScroll: true });
  });
}
byId('margin-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!serverAutomation) return;
  const feedback = byId('settings-feedback');
  const action = byId('save-global-settings');
  const settings = {
    margin: typedNumber('margin'), target: typedNumber('target'), investmentFloor: typedNumber('investment-floor')
  };
  feedback.hidden = false;
  feedback.textContent = 'Salvando…';
  action.disabled = true;
  try {
    serverPreferences = await getJSON('/api/analysis-settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings)
    });
    savePreferences();
    render();
    await refreshAutomation();
    feedback.textContent = 'Margens salvas para as próximas análises automáticas.';
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    action.disabled = false;
  }
});
const nav = [...document.querySelectorAll('.sidebar nav a')];
function activeSection() {
  const hash = location.hash || '#overview';
  for (const link of nav) {
    if (link.hash === hash) {
      link.setAttribute('aria-current', 'location');
      byId('section-name').textContent = link.textContent.trim();
    }
    else link.removeAttribute('aria-current');
  }
}
addEventListener('hashchange', activeSection);
activeSection();
for (const id of ['margin', 'target', 'investment-floor']) {
  byId(id).addEventListener('input', render);
  byId(id).addEventListener('change', savePreferences);
}
for (const [kind, draw] of [['campaign', renderCampaigns], ['product', renderProducts]]) {
  for (const field of ['filter', 'search', 'sort']) {
    byId(`${kind}-${field}`).addEventListener('input', () => {
      pages[kind] = 1;
      draw();
    });
  }
  byId(`${kind}-clear`).addEventListener('click', () => {
    byId(`${kind}-search`).value = '';
    byId(`${kind}-filter`).value = 'all';
    byId(`${kind}-sort`).value = 'priority';
    pages[kind] = 1;
    draw();
    byId(`${kind}-search`).focus();
  });
  for (const [control, delta] of [['prev', -1], ['next', 1]]) {
    byId(`${kind}-${control}`).addEventListener('click', event => {
      pages[kind] += delta;
      draw();
      if (event.currentTarget.disabled) byId(`${kind}-${delta < 0 ? 'next' : 'prev'}`).focus();
    });
  }
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-analysis-id]');
  if (button) openDetail(button.dataset.analysisKind, button.dataset.analysisId);
});
byId('close-analysis').addEventListener('click', () => byId('analysis-dialog').close());
byId('analysis-dialog').addEventListener('close', () => {
  if (!selection) return;
  const { kind, id } = selection;
  selection = undefined;
  const equivalent = [...document.querySelectorAll('button[data-analysis-id]')]
    .find(button => button.dataset.analysisKind === kind && button.dataset.analysisId === id &&
      button.classList.contains('details-button'));
  if (document.activeElement === document.body) (equivalent ?? byId(`${kind}-search`)).focus();
});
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
setPeriod('28');
byId('start').max = todayBrazil;
byId('end').max = todayBrazil;
render();
checkStatus();
