import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeCampaign, analyzeProducts, unitEconomics } from '../public/analysis.js';

const base = { asOf: '2026-12-19', margin: 0.45, target: 0.2, campaigns: [], investmentFloor: 40 };
const metrics = { spend: 20, clicks: 40, impressions: 1000, directRevenue: 120, directOrders: 3 };

function campaign(metricsByDay, dateStart = 1) {
  const daily = metricsByDay.map((metrics, i) => ({
    date: `2026-12-${String(dateStart + i).padStart(2, '0')}`, ...metrics
  }));
  const totals = Object.fromEntries(Object.keys(metrics).map(key => [
    key, daily.reduce((total, row) => total + row[key], 0)
  ]));
  return { id: '1', status: 'ongoing', daily, ...totals };
}

test('calcula ROAS e CPA necessários com base na margem e na meta', () => {
  const result = unitEconomics(metrics, 0.45, 0.2);
  assert.equal(result.breakEvenRoas, 1 / 0.45);
  assert.equal(result.targetRoas, 4);
  assert.equal(result.maximumCPA, 10);
  assert.equal(result.maximumCPC, 0.75);
  assert.equal(result.contribution, 34);
  assert.equal(unitEconomics(metrics, 0.1, 0.2).targetRoas, null);
});

test('limita escala e pausa aos dados com atribuição encerrada', () => {
  const strong = campaign(Array(6).fill(metrics));
  assert.equal(analyzeCampaign(strong, base).label, 'Testar escala gradual');
  const recent = campaign(Array(6).fill({ ...metrics, directOrders: 0, directRevenue: 0 }), 12);
  assert.equal(analyzeCampaign(recent, base).label, 'Coletar mais dados');
  const borderline = campaign(Array(3).fill({ ...metrics, directOrders: 0, directRevenue: 0 }), 9);
  assert.equal(analyzeCampaign(borderline, base).label, 'Avaliar pausa');
  assert.equal(analyzeCampaign(borderline, { ...base, investmentFloor: 45 }).label, 'Otimizar');
  assert.equal(analyzeCampaign({ ...strong, status: 'learning' }, base).label, 'Coletar mais dados');
});

test('usa margem específica e detecta piora do retorno nas janelas consolidadas', () => {
  const strong = campaign(Array(6).fill(metrics));
  assert.equal(analyzeCampaign(strong, { ...base, profile: { margin: 0.19 } }).label, 'Rever margem ou meta');
  const drifting = campaign([...Array(3).fill({ ...metrics, directRevenue: 200 }), ...Array(3).fill(metrics)]);
  const result = analyzeCampaign(drifting, base);
  assert.equal(result.trend.change, -0.4);
  assert.equal(result.label, 'Manter e monitorar');
});

test('prioriza produtos com demanda e margem e respeita estoque e vínculos com Ads', () => {
  const options = { ...base, coverageComplete: true, profiles: { '1': { margin: 0.5, ticket: 60 } } };
  const products = [
    { id: '1', sales: 40, views: 1800, likes: 45, stock: 19 },
    { id: '2', sales: 60, views: 2200, likes: 60, stock: 0 },
    { id: '3', sales: 19, views: 800, likes: 22, advertised: true }
  ];
  const ranked = analyzeProducts(products, { ...options, campaigns: [{ ...metrics, productIds: ['3'] }] });
  assert.equal(ranked[0].label, 'Candidato a teste');
  assert.equal(ranked[0].maximumCPA, 18);
  assert.equal(ranked[0].testLimit, 54);
  assert.equal(ranked.find(entry => entry.product.id === '2').label, 'Repor estoque');
  assert.equal(ranked.find(entry => entry.product.id === '3').paidTotals.spend, 20);
  assert.equal(analyzeProducts(products, { ...options, coverageComplete: false })
    .find(entry => entry.product.id === '1').label, 'Confirmar vínculo com Ads');
});
