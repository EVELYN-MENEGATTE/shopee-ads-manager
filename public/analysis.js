const day = 86_400_000;
const directFields = ['spend', 'clicks', 'impressions', 'directRevenue', 'directOrders'];
const activeStates = new Set(['ongoing', 'active', 'learning']);

export const thresholds = Object.freeze({
  clicks: 30,
  pauseClicks: 60,
  scaleOrders: 10,
  attributionDays: 7,
  scaleBuffer: 0.15,
  cpaBuffer: 1.5
});

export const isActive = campaign => activeStates.has(campaign.status);
const finite = value => typeof value === 'number' && Number.isFinite(value);
export const divide = (numerator, denominator) =>
  finite(numerator) && finite(denominator) && denominator > 0 ? numerator / denominator : null;

function add(rows, field) {
  return rows.length && rows.every(row => finite(row[field]))
    ? rows.reduce((total, row) => total + row[field], 0) : null;
}

function totals(rows) {
  return Object.fromEntries(directFields.map(field => [field, add(rows, field)]));
}

export function unitEconomics(data, margin, target) {
  const allowedMargin = finite(margin) && finite(target) ? margin - target : null;
  const ticket = divide(data.directRevenue, data.directOrders);
  const maximumCPA = allowedMargin > 0 && ticket > 0 ? ticket * allowedMargin : null;
  const ordersPerClick = divide(data.directOrders, data.clicks);
  return {
    margin,
    target,
    ticket,
    ordersPerClick,
    cpa: divide(data.spend, data.directOrders),
    cpc: divide(data.spend, data.clicks),
    ctr: divide(data.clicks, data.impressions),
    roas: divide(data.directRevenue, data.spend),
    acos: divide(data.spend, data.directRevenue),
    breakEvenRoas: margin > 0 ? 1 / margin : null,
    targetRoas: allowedMargin > 0 ? 1 / allowedMargin : null,
    maximumCPA,
    maximumCPC: ordersPerClick > 0 && ordersPerClick <= 1 && maximumCPA != null
      ? maximumCPA * ordersPerClick : null,
    contribution: finite(margin) && finite(data.directRevenue) && finite(data.spend)
      ? data.directRevenue * margin - data.spend : null
  };
}

function completedDays(campaign, asOf) {
  const cutoff = Date.parse(asOf) - (thresholds.attributionDays + 1) * day;
  return (campaign.daily ?? []).filter(row =>
    typeof row.date === 'string' && Date.parse(row.date) <= cutoff
  ).sort((a, b) => a.date.localeCompare(b.date));
}

function movement(rows) {
  const width = Math.floor(rows.length / 2);
  if (width < 3) return null;
  const earlier = totals(rows.slice(0, width));
  const later = totals(rows.slice(-width));
  if (earlier.clicks < thresholds.clicks || later.clicks < thresholds.clicks ||
      earlier.directOrders < 3 || later.directOrders < 3) return null;
  const from = divide(earlier.directRevenue, earlier.spend);
  const to = divide(later.directRevenue, later.spend);
  if (!(from > 0) || to == null) return null;
  return { from, to, days: width, change: to / from - 1 };
}

function referenceFor(campaign, campaigns) {
  if (!campaign.placement) return null;
  const peers = campaigns.filter(peer => peer.id !== campaign.id && isActive(peer) &&
    peer.placement === campaign.placement && peer.impressions >= 1000 && peer.clicks >= thresholds.clicks);
  if (peers.length < 3) return null;
  const rates = peers.map(peer => peer.clicks / peer.impressions).sort((a, b) => a - b);
  const middle = Math.floor(rates.length / 2);
  return rates.length % 2 ? rates[middle] : (rates[middle - 1] + rates[middle]) / 2;
}

export function analyzeCampaign(campaign, context) {
  const { asOf, margin, target, campaigns, profile } = context;
  const effectiveMargin = profile?.margin ?? margin;
  const all = unitEconomics(campaign, effectiveMargin, target);
  const matureDays = completedDays(campaign, asOf);
  const mature = totals(matureDays);
  const economics = unitEconomics(mature, effectiveMargin, target);
  const trend = movement(matureDays);
  const recentSpend = finite(campaign.spend) && finite(mature.spend)
    ? Math.max(0, campaign.spend - mature.spend) : (campaign.spend ?? null);
  const dataComplete = finite(campaign.spend) && finite(campaign.clicks) &&
    finite(campaign.directRevenue) && finite(campaign.directOrders);
  const enough = mature.clicks >= thresholds.clicks && mature.spend > 0 &&
    finite(mature.directRevenue) && finite(mature.directOrders);
  const confidence = enough
    ? (mature.directOrders >= thresholds.scaleOrders || mature.clicks >= thresholds.pauseClicks ? 'Maior' : 'Moderada')
    : 'Baixa';
  const peerCTR = referenceFor(campaign, campaigns);
  const weakCTR = peerCTR != null && campaign.impressions >= 1000 && all.ctr < peerCTR * 0.7;
  const targetMargin = finite(effectiveMargin) && finite(target) ? effectiveMargin - target : null;
  const risk = Math.max(0, -(economics.contribution ?? 0));
  const prioritySpend = Math.max(0, campaign.spend ?? 0);

  function decision(label, tone, priority, reason, action) {
    return { label, tone, priority, reason, action, confidence, all, mature, economics, trend, recentSpend, peerCTR, weakCTR, risk };
  }

  if (!isActive(campaign)) {
    return decision('Consultar histórico', '', 0,
      'A Shopee não está reportando a campanha como ativa.',
      'Compare o histórico antes de decidir se vale reativar.');
  }
  if (!dataComplete) {
    return decision('Métricas incompletas', '', 2,
      'Faltam valores de investimento, cliques, receita ou pedidos diretos.',
      'Confirme as métricas na Central do Vendedor ou consulte outro período.');
  }
  if (campaign.spend === 0 && campaign.clicks < thresholds.clicks) {
    return decision('Revisar entrega', 'review', 4,
      'A campanha aparece ativa, com baixo volume e sem gasto no período.',
      'Confira saldo, estoque, status do produto e elegibilidade do anúncio.');
  }
  if (!finite(effectiveMargin) || !finite(target)) {
    return decision('Informar a margem', '', 3,
      'Sem margem antes de Ads, o ROAS não mostra se a campanha cobre seus custos.',
      'Informe a margem da loja ou configure uma margem específica para esta campanha.');
  }
  if (targetMargin <= 0) {
    return decision('Rever margem ou meta', 'review', 5,
      'A margem antes de Ads já é igual ou inferior à meta após publicidade.',
      'Revise custo, preço ou margem alvo antes de aumentar o investimento.');
  }
  if (!enough || campaign.status === 'learning') {
    return decision('Coletar mais dados', '', 2,
      campaign.status === 'learning' ? 'A campanha ainda está em aprendizado.'
        : 'A amostra com janela de atribuição completa ainda é pequena.',
      weakCTR ? 'Enquanto coleta dados, compare foto, título e preço com campanhas do mesmo posicionamento.'
        : 'Acompanhe a entrega e espere a janela de atribuição antes de avaliar pausa ou escala.');
  }

  if (economics.contribution < 0 && mature.clicks >= thresholds.pauseClicks &&
      (mature.directOrders >= 3 || mature.spend >= (economics.maximumCPA ?? context.investmentFloor) * thresholds.cpaBuffer)) {
    return decision('Avaliar pausa', 'danger', 8,
      mature.directOrders === 0 ? 'O gasto com atribuição completa atingiu o limite de revisão sem gerar pedido direto.'
        : 'A contribuição estimada permaneceu negativa com volume de cliques suficiente.',
      'Cheque estoque e relevância. Se não houver um desvio identificável, considere pausar ou reduzir o gasto.');
  }

  if (economics.roas >= economics.targetRoas * (1 + thresholds.scaleBuffer) &&
      mature.directOrders >= thresholds.scaleOrders && matureDays.length >= 5 &&
      (!trend || trend.change >= -0.2)) {
    return decision('Testar escala gradual', 'good', 6,
      'O ROAS direto com atribuição completa superou a meta com folga e volume de pedidos.',
      'Confirme estoque e margem. Faça um aumento pequeno e acompanhe o ROAS após a atribuição.');
  }

  if (economics.roas >= economics.targetRoas) {
    return decision('Manter e monitorar', 'good', 1,
      'O ROAS direto com atribuição completa alcançou a meta de margem.',
      'Mantenha a configuração atual e acompanhe mais pedidos antes de aumentar gasto.');
  }

  const recommendation = weakCTR
    ? 'Teste foto principal, título e preço. O CTR ficou abaixo do grupo do mesmo posicionamento.'
    : economics.maximumCPC > 0 && economics.cpc > economics.maximumCPC
      ? 'O CPC passou do teto estimado para a meta. Revise metas de lance e termos caros, quando disponíveis.'
      : 'Revise a página e as variações do produto. Compare preço, frete, estoque e pedidos por clique.';
  return decision('Otimizar', 'review', prioritySpend ? 7 : 4,
    'O retorno direto com atribuição completa ficou abaixo do necessário para a margem alvo.', recommendation);
}

function ranks(products, field) {
  const values = [...new Set(products.map(p => p[field]).filter(value => finite(value) && value > 0))].sort((a, b) => a - b);
  return new Map(values.map((value, index) => [value, (index + 1) / values.length]));
}

export function analyzeProducts(products, { margin, target, coverageComplete, profiles, campaigns = [] }) {
  const salesRanks = ranks(products, 'sales');
  const viewsRanks = ranks(products, 'views');
  const likesRanks = ranks(products, 'likes');
  const paidByProduct = new Map();
  for (const campaign of campaigns) {
    if (campaign.productIds?.length !== 1 || !(campaign.spend > 0)) continue;
    const id = campaign.productIds[0];
    if (!paidByProduct.has(id)) paidByProduct.set(id, []);
    paidByProduct.get(id).push(campaign);
  }

  return products.map(product => {
    const profile = profiles[product.id];
    const effectiveMargin = profile?.margin ?? margin;
    const observed = [product.sales, product.views, product.likes].filter(finite).length;
    const demand = observed
      ? Math.round(100 * (0.65 * (salesRanks.get(product.sales) ?? 0) +
        0.2 * (viewsRanks.get(product.views) ?? 0) + 0.15 * (likesRanks.get(product.likes) ?? 0))) : null;
    const headroom = finite(effectiveMargin) && finite(target) ? effectiveMargin - target : null;
    const ticket = profile?.ticket ?? null;
    const maximumCPA = headroom > 0 && ticket > 0 ? headroom * ticket : null;
    const testLimit = maximumCPA == null ? null : 3 * maximumCPA;
    const paid = paidByProduct.get(product.id);
    const paidTotals = paid ? totals(paid) : null;
    let label;
    let reason;
    if (product.stock === 0) {
      label = 'Repor estoque';
      reason = 'O catálogo registra zero unidades disponíveis.';
    } else if (product.advertised) {
      label = paidTotals ? 'Avaliar anúncios atuais' : 'Ver campanha do produto';
      reason = 'O catálogo cruza este item com uma campanha ativa ou agendada. Confira o período consultado.';
    } else if (!coverageComplete) {
      label = 'Confirmar vínculo com Ads';
      reason = 'Há campanhas sem vínculo de produto completo na resposta da Shopee.';
    } else if (!observed || (product.sales < 5 && !(demand >= 60))) {
      label = 'Observar demanda';
      reason = 'O histórico disponível ainda oferece pouco sinal para priorizar um teste.';
    } else if (headroom == null) {
      label = 'Informar margem';
      reason = 'Há sinais de demanda. Calcule a margem para saber quanto cabe investir por pedido.';
    } else if (headroom <= 0) {
      label = 'Rever preço ou custo';
      reason = 'A margem atual não tem espaço para Ads dentro da meta escolhida.';
    } else if (product.sales >= 5 && observed >= 2 && demand >= 45) {
      label = 'Candidato a teste';
      reason = 'O item reúne vendas observadas, interesse no catálogo e margem para testar.';
    } else {
      label = 'Observar demanda';
      reason = 'O interesse aparece no catálogo, mas as vendas ainda não sustentam um teste de maior prioridade.';
    }
    return { product, profile, demand, label, reason, maximumCPA, testLimit, paidTotals, effectiveMargin };
  }).sort((a, b) => Number(b.label === 'Candidato a teste') - Number(a.label === 'Candidato a teste') ||
    (b.demand ?? -1) - (a.demand ?? -1) || (b.product.sales ?? -1) - (a.product.sales ?? -1));
}

export function catalogPriorities(report, { margin = null, target = 0.2, profiles = {} } = {}) {
  const products = [
    ...report.products,
    ...report.advertisedProducts.map(product => ({ ...product, advertised: true }))
  ];
  const paid = new Set(report.campaigns.filter(campaign => campaign.spend > 0)
    .flatMap(campaign => campaign.productIds ?? []));
  const order = ['priority', 'explore', 'existing', 'review-ads', 'review-page', 'restock', 'verify', 'observe'];
  return analyzeProducts(products, { margin, target, profiles, coverageComplete: report.coverageComplete, campaigns: report.campaigns })
    .map(entry => {
      const { product } = entry;
      const { sales, views, likes, stock } = product;
      let group = 'observe';
      if (stock === 0) group = 'restock';
      else if (product.advertised) group = 'existing';
      else if (paid.has(product.id)) group = 'review-ads';
      else if (!report.coverageComplete || ![sales, views, likes].some(finite)) group = 'verify';
      else if (sales === 0 && views >= 100) group = 'review-page';
      else if (sales >= 25 && (views >= 100 || likes >= 30)) group = 'priority';
      else if (sales >= 7 && (views >= 50 || likes >= 15)) group = 'explore';
      return { ...entry, group };
    })
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) ||
      (b.demand ?? -1) - (a.demand ?? -1) || (b.product.sales ?? -1) - (a.product.sales ?? -1));
}
