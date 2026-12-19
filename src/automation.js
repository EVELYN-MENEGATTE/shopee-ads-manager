import { analyzeCampaign, catalogPriorities, isActive } from '../public/analysis.js';

const day = 86_400_000;
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
const snapshotDays = 30;
const chunkLength = 65_000;
export const defaultSettings = Object.freeze({ margin: null, target: 20, investmentFloor: 40 });

export function automaticPeriod(now = Date.now()) {
  const today = localDate.format(now);
  const date = days => new Date(Date.parse(today) - days * day).toISOString().slice(0, 10);
  return { today, start: date(28), end: date(1) };
}

export function nextAutomaticRun(now = Date.now()) {
  const today = localDate.format(now);
  // São Paulo observes UTC−03:00. Build the next 06:00 local time.
  const at = Date.parse(`${today}T09:00:00Z`);
  return at > now ? at : at + day;
}

export function retryTime(now, failureStreak) {
  return failureStreak <= 2 ? Math.min(now + 30 * 60_000, nextAutomaticRun(now)) : nextAutomaticRun(now);
}

export function validSettings(value) {
  const inRange = (v, low, high) => Number.isFinite(v) && v >= low && v <= high;
  return value && (value.margin === null || inRange(value.margin, -100, 100)) &&
    inRange(value.target, 0, 100) && inRange(value.investmentFloor, 1, 1_000_000);
}

export function summarizeReport(report, settings, now) {
  const { campaigns } = report;
  const margin = settings.margin == null ? null : settings.margin / 100;
  const target = settings.target / 100;
  const asOf = localDate.format(now);
  const ranking = catalogPriorities(report, { margin, target });
  const groups = {};
  for (const item of ranking) groups[item.group] = (groups[item.group] ?? 0) + 1;
  const priority = ranking.filter(item => ['priority', 'explore'].includes(item.group)).slice(0, 8).map(item => ({
    id: item.product.id, name: item.product.name, sales: item.product.sales, views: item.product.views,
    likes: item.product.likes, stock: item.product.stock, group: item.group, action: item.label
  }));
  const campaignActions = campaigns.filter(isActive).map(campaign => ({
    id: campaign.id, name: campaign.name, decision: analyzeCampaign(campaign, {
      asOf, margin, target, campaigns, investmentFloor: settings.investmentFloor
    })
  })).sort((a, b) => b.decision.priority - a.decision.priority || b.decision.risk - a.decision.risk)
    .slice(0, 8).map(({ id, name, decision }) => ({ id, name, label: decision.label, reason: decision.reason }));
  const paid = campaigns.filter(campaign => campaign.spend > 0);
  const sum = (rows, field) => rows.every(row => Number.isFinite(row[field]))
    ? rows.reduce((total, row) => total + row[field], 0) : null;
  return {
    campaigns: campaigns.length,
    active: campaigns.filter(isActive).length,
    products: ranking.length,
    spend: sum(paid, 'spend'),
    directOrders: sum(paid, 'directOrders'),
    directRevenue: sum(paid, 'directRevenue'),
    coverageComplete: report.coverageComplete,
    catalogComplete: report.catalogComplete,
    marginConfigured: margin != null,
    groups, priority, campaignActions
  };
}

export function snapshotStore(storage) {
  const { sql } = storage;
  const initialize = () => {
    sql.exec(`CREATE TABLE IF NOT EXISTS report_snapshots (
      day TEXT PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL, saved_at INTEGER NOT NULL,
      source TEXT NOT NULL, summary TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS report_snapshot_parts (
      day TEXT NOT NULL, part INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(day, part)
    )`);
  };
  const summaryOf = ({ summary, ...row }) => ({ ...row, summary: JSON.parse(summary) });
  return {
    initialize,
    save(period, report, summary, savedAt, source) {
      const encoded = JSON.stringify(report);
      const cutoff = new Date(Date.parse(period.today) - (snapshotDays - 1) * day).toISOString().slice(0, 10);
      storage.transactionSync(() => {
        sql.exec('INSERT OR REPLACE INTO report_snapshots VALUES(?, ?, ?, ?, ?, ?)',
          period.today, period.start, period.end, savedAt, source, JSON.stringify(summary));
        sql.exec('DELETE FROM report_snapshot_parts WHERE day = ?', period.today);
        for (let offset = 0, part = 0; offset < encoded.length; part += 1) {
          let next = Math.min(encoded.length, offset + chunkLength);
          const last = encoded.charCodeAt(next - 1);
          if (last >= 0xd800 && last <= 0xdbff) next -= 1;
          sql.exec('INSERT INTO report_snapshot_parts VALUES(?, ?, ?)',
            period.today, part, encoded.slice(offset, next));
          offset = next;
        }
        sql.exec('DELETE FROM report_snapshot_parts WHERE day < ?', cutoff);
        sql.exec('DELETE FROM report_snapshots WHERE day < ?', cutoff);
      });
    },
    latest() {
      const row = sql.exec('SELECT * FROM report_snapshots ORDER BY day DESC LIMIT 1').toArray()[0];
      return row ? summaryOf(row) : null;
    },
    history() {
      return sql.exec('SELECT * FROM report_snapshots ORDER BY day DESC LIMIT 30').toArray().map(summaryOf);
    },
    read(start, end, allowEarlier = false) {
      const dayRow = allowEarlier
        ? sql.exec('SELECT * FROM report_snapshots WHERE start = ? AND end = ? ORDER BY day DESC LIMIT 1', start, end).toArray()[0]
        : sql.exec('SELECT * FROM report_snapshots WHERE day = ? AND start = ? AND end = ?',
          automaticPeriod().today, start, end).toArray()[0];
      if (!dayRow) return null;
      const pieces = sql.exec('SELECT payload FROM report_snapshot_parts WHERE day = ? ORDER BY part', dayRow.day).toArray();
      if (!pieces.length) return null;
      return {
        ...JSON.parse(pieces.map(row => row.payload).join('')),
        savedAt: dayRow.saved_at,
        source: dayRow.source
      };
    }
  };
}
