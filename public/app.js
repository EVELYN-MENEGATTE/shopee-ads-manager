const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const day = 86_400_000;
const running = new Set(['ongoing', 'active', 'learning']);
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
let report = demo;
let source = 'demo';
let liveAvailable = false;
let loading = false;

const ratio = (a, b) => a != null && b > 0 ? a / b : null;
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

function recommend(campaign, contribution, target) {
  if (!running.has(campaign.status)) return ['Consultar histórico', ''];
  if (campaign.spend == null || campaign.directRevenue == null || campaign.clicks == null) return ['Métricas incompletas', ''];
  if (campaign.clicks < 30 || !campaign.spend) return ['Coletar mais dados', ''];
  if (contribution == null || target == null) return ['Informar as margens', ''];
  if (contribution < 0) return ['Avaliar pausa', 'review'];
  if (campaign.directRevenue > 0 && contribution / campaign.directRevenue >= target) return ['Manter', 'good'];
  return ['Otimizar', 'review'];
}

function emptyRow(columns, message) {
  const row = element('tr');
  const cell = element('td', message);
  cell.colSpan = columns;
  row.append(cell);
  return row;
}

function estimatedContribution(campaign, margin) {
  return margin == null || campaign.directRevenue == null || campaign.spend == null
    ? null : campaign.directRevenue * margin - campaign.spend;
}

function decisionCell(label, tone) {
  const cell = element('td');
  cell.append(element('span', label, `decision-tag ${tone}`));
  return cell;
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
  const targetInput = byId('target');
  const margin = !marginInput.validity.valid ? null : marginInput.value === ''
    ? (source === 'demo' ? 0.48 : null) : marginInput.valueAsNumber / 100;
  const target = targetInput.validity.valid ? targetInput.valueAsNumber / 100 : null;
  const { campaigns, products, coverageComplete, catalogComplete = true } = report;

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
  const decisions = campaigns.filter(campaign => running.has(campaign.status)).slice(0, 4).map(campaign => {
    const contribution = estimatedContribution(campaign, margin);
    const [label, tone] = recommend(campaign, contribution, target);
    const item = element('li');
    item.append(element('strong', campaign.name), element('span', label, `decision-tag ${tone}`));
    return item;
  });
  byId('decisions').replaceChildren(...(decisions.length ? decisions : [
    element('li', 'Consulte um período com campanhas ativas para ver as recomendações.')
  ]));

  const filter = byId('campaign-filter').value;
  const rows = [];
  for (const campaign of campaigns) {
    const contribution = estimatedContribution(campaign, margin);
    const [recommendation, tone] = recommend(campaign, contribution, target);
    if (filter === 'running' && !running.has(campaign.status)) continue;
    if (filter === 'review' && tone !== 'review') continue;
    const row = element('tr');
    const name = element('td', campaign.name);
    name.append(element('small', labels[campaign.status] ?? campaign.status));
    const cost = element('td', amount(campaign.spend), 'numeric');
    cost.append(element('small', `CPC ${amount(ratio(campaign.spend, campaign.clicks))}`));
    const returnCell = element('td', roas(ratio(campaign.directRevenue, campaign.spend)), 'numeric');
    returnCell.append(element('small', `ACOS ${percent(ratio(campaign.spend, campaign.directRevenue))}`));
    const ctr = element('td', percent(ratio(campaign.clicks, campaign.impressions)), 'numeric');
    ctr.append(element('small', `${format(campaign.clicks)} cliques · ${format(campaign.impressions)} exibições`));
    row.append(name, cost, element('td', amount(campaign.directRevenue), 'numeric'), returnCell,
      ctr, element('td', format(campaign.directOrders)), element('td', amount(contribution), 'numeric'),
      decisionCell(recommendation, tone));
    rows.push(row);
  }
  byId('campaigns').replaceChildren(...(rows.length ? rows : [emptyRow(8, 'Nenhuma campanha neste filtro.')]));

  const catalogMessage = catalogComplete
    ? '' : 'A Shopee retornou dados incompletos do catálogo. Campos indisponíveis aparecem como —.';
  const coverageMessage = coverageComplete
    ? 'Itens sem campanha ativa identificada nos anúncios de produto consultados, ordenados por vendas.'
    : 'Algumas campanhas vieram sem vínculo completo de produto. Confirme a cobertura no painel da Shopee.';
  byId('catalog-description').textContent = [catalogMessage, coverageMessage].filter(Boolean).join(' ');
  const productRows = [...products]
    .sort((a, b) => (b.sales ?? -1) - (a.sales ?? -1) || (b.views ?? -1) - (a.views ?? -1))
    .map(product => {
      const row = element('tr');
      const action = coverageComplete && catalogComplete && product.sales >= 5 && margin != null && margin > target
        ? 'Candidato a teste' : 'Avaliar demanda e margem';
      row.append(element('td', product.name || `Produto ${product.id}`),
        element('td', format(product.sales)), element('td', format(product.views)),
        element('td', format(product.likes)), element('td', action));
      return row;
    });
  byId('products').replaceChildren(...(productRows.length ? productRows : [emptyRow(5, catalogComplete ? 'Nenhum produto para avaliar.' : 'Dados do catálogo indisponíveis nesta consulta.')]));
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
for (const id of ['margin', 'target', 'campaign-filter']) byId(id).addEventListener('input', render);

const todayBrazil = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' }).format(new Date());
const isoDate = offset => new Date(Date.parse(todayBrazil) + offset * day).toISOString().slice(0, 10);
byId('start').value = isoDate(-7);
byId('end').value = isoDate(-1);
byId('start').max = todayBrazil;
byId('end').max = todayBrazil;
showDemo();
checkStatus();
