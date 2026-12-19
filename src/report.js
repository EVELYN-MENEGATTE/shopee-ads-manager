const metrics = {
  impression: 'impressions',
  clicks: 'clicks',
  expense: 'spend',
  broad_gmv: 'revenue',
  broad_order: 'orders',
  direct_gmv: 'directRevenue',
  direct_order: 'directOrders'
};

function metricTotals(rows) {
  return Object.fromEntries(Object.entries(metrics).map(([field, name]) => {
    const values = rows.map(row => row[field]);
    return [name, values.length && values.every(value => typeof value === 'number' && Number.isFinite(value))
      ? values.reduce((total, value) => total + value, 0) : null];
  }));
}

function list(result, key) {
  if (!Array.isArray(result?.[key])) throw new Error(`Resposta da Shopee sem a lista ${key}.`);
  return result[key];
}

function* batches(values, size) {
  for (let i = 0; i < values.length; i += size) yield values.slice(i, i + size);
}

async function campaignIds(get) {
  const ids = new Set();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await get('ads/get_product_level_campaign_id_list', { ad_type: 'all', offset, limit });
    const previousSize = ids.size;
    for (const entry of list(page, 'campaign_list')) ids.add(String(entry.campaign_id));
    if (page.has_next_page === false) return [...ids];
    if (page.has_next_page !== true || ids.size === previousSize) {
      throw new Error('A Shopee retornou uma paginação de campanhas inválida.');
    }
  }
}

async function catalog(get) {
  const ids = new Set();
  let complete = true;
  const markPartial = () => { complete = false; };
  for (let offset = 0; ; ) {
    const page = await get('product/get_item_list', { item_status: 'NORMAL', offset, page_size: 100 }, markPartial);
    for (const item of list(page, 'item')) ids.add(String(item.item_id));
    if (page.has_next_page === false) break;
    if (page.has_next_page !== true || !Number.isSafeInteger(page.next_offset) || page.next_offset <= offset) {
      throw new Error('A Shopee retornou uma paginação de catálogo inválida.');
    }
    offset = page.next_offset;
  }

  async function itemDetails(path, query) {
    try {
      const result = await get(path, query, markPartial);
      return new Map(list(result, 'item_list').map(item => [String(item.item_id), item]));
    } catch {
      markPartial();
      return new Map();
    }
  }

  const products = [];
  for (const idsBatch of batches([...ids], 50)) {
    const query = { item_id_list: idsBatch.join(',') };
    const [base, extra] = await Promise.all([
      itemDetails('product/get_item_base_info', query),
      itemDetails('product/get_item_extra_info', query)
    ]);
    for (const id of idsBatch) {
      const item = base.get(id);
      const info = extra.get(id);
      if (!item || !info) markPartial();
      products.push({
        id,
        name: item?.item_name ?? null,
        sales: info?.sale ?? null,
        views: info?.views ?? null,
        likes: info?.likes ?? null,
        stock: item?.stock_info_v2?.summary_info?.total_available_stock ?? null
      });
    }
  }
  return { products, complete };
}

function isoMetricDate(value) {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/^\d{2}-\d{2}-\d{4}$/.test(value)) return value.split('-').reverse().join('-');
  return null;
}

export async function loadReport(get, start, end) {
  const formatDate = date => date.split('-').reverse().join('-');
  const queryStart = start === end
    ? new Date(Date.parse(start) - 86_400_000).toISOString().slice(0, 10)
    : start;
  const ids = await campaignIds(get);
  const campaigns = [];
  const advertised = new Set();
  let coverageComplete = true;
  for (const idsBatch of batches(ids, 100)) {
    const query = { campaign_id_list: idsBatch.join(',') };
    const [settings, performance] = await Promise.all([
      get('ads/get_product_level_campaign_setting_info', { ...query, info_type_list: '1,4' }),
      get('ads/get_product_campaign_daily_performance', {
        ...query, start_date: formatDate(queryStart), end_date: formatDate(end)
      })
    ]);
    const performanceRows = (Array.isArray(performance) ? performance : [performance])
      .flatMap(group => list(group, 'campaign_list'));
    const byId = new Map(performanceRows.map(row => [String(row.campaign_id), row]));
    const settingsById = new Map(list(settings, 'campaign_list').map(row => [String(row.campaign_id), row]));
    for (const id of idsBatch) {
      const setting = settingsById.get(id);
      const data = byId.get(id);
      const common = setting?.common_info;
      const status = common?.campaign_status;
      const productIds = [...new Set([
        ...(common?.item_id_list ?? []),
        ...(setting?.auto_product_ads_info ?? []).map(item => item.item_id)
      ].filter(id => id != null).map(String))];
      if (!['ended', 'deleted', 'closed', 'paused'].includes(status)) {
        if (!status || !productIds.length) coverageComplete = false;
        for (const productId of productIds) advertised.add(productId);
      }
      const dailyRows = (data?.metrics_list ?? []).filter(row => {
        const date = isoMetricDate(row.date);
        return date ? date >= start && date <= end : start !== end;
      });
      campaigns.push({
        id,
        name: setting?.common_info?.ad_name || data?.ad_name || `Campanha ${id}`,
        status: status ?? 'unknown',
        placement: common?.campaign_placement ?? data?.campaign_placement ?? null,
        productIds,
        daily: dailyRows.map(row => ({ date: isoMetricDate(row.date), ...metricTotals([row]) })),
        ...metricTotals(dailyRows)
      });
    }
  }
  const { products, complete } = await catalog(get).catch(() => ({ products: [], complete: false }));
  return {
    campaigns,
    products: products.filter(product => !advertised.has(product.id)),
    advertisedProducts: products.filter(product => advertised.has(product.id)),
    coverageComplete,
    catalogComplete: complete
  };
}
