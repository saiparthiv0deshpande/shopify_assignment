// Read side. Every query is restricted to the stores the caller may see.

export const FILTERS = ['storeId', 'category', 'action', 'actorType', 'from', 'to', 'q'];

export class BadFilter extends Error {}

function where(filters, allowedDomains) {
  const clauses = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    clauses.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (allowedDomains) add('s.shop_domain = ANY(?)', allowedDomains);
  if (filters.storeId) {
    if (!/^\d+$/.test(filters.storeId)) throw new BadFilter('storeId must be a number');
    add('a.store_id = ?', Number(filters.storeId));
  }
  for (const [name, column] of [['category', 'a.category'], ['action', 'a.action'], ['actorType', 'a.actor_type']]) {
    if (filters[name]) add(`${column} = ?`, String(filters[name]));
  }
  for (const [name, operator] of [['from', '>='], ['to', '<=']]) {
    if (!filters[name]) continue;
    const date = new Date(filters[name]);
    if (Number.isNaN(date.getTime())) throw new BadFilter(`${name} must be an ISO date and time`);
    add(`a.event_timestamp_utc ${operator} ?`, date.toISOString());
  }
  if (filters.q) {
    const term = `%${String(filters.q).replace(/[\\%_]/g, '\\$&')}%`;
    add('(a.resource_name ILIKE ? OR a.resource_id ILIKE ? OR a.description ILIKE ?)', term);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

const FROM = 'FROM activities a JOIN stores s ON s.id = a.store_id';
const COLUMNS = 'a.*, s.store_name, s.shop_domain';
const ORDER = 'ORDER BY a.event_timestamp_utc DESC, a.id DESC';

export async function listActivities(db, filters, allowed) {
  const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit, 10) || 25));
  const { sql, params } = where(filters, allowed);
  const [{ total }] = await db.query(`SELECT count(*)::int AS total ${FROM} ${sql}`, params);
  const data = await db.query(`SELECT ${COLUMNS} ${FROM} ${sql} ${ORDER} LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params);
  return { data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

export async function getActivity(db, id, allowed) {
  if (!/^\d{1,9}$/.test(id)) return null;
  const { sql, params } = where({}, allowed);
  const rows = await db.query(`SELECT ${COLUMNS} ${FROM} ${sql ? `${sql} AND` : 'WHERE'} a.id = $${params.length + 1}`, [...params, Number(id)]);
  return rows[0] ?? null;
}

export async function summarize(db, filters, allowed) {
  const { sql, params } = where(filters, allowed);
  const group = (column) => db.query(`SELECT ${column} AS key, count(*)::int AS count ${FROM} ${sql} GROUP BY 1 ORDER BY 2 DESC`, params);
  const [byStore, byCategory, byActorType] = [await group('s.shop_domain'), await group('a.category'), await group('a.actor_type')];
  return { total: byCategory.reduce((sum, row) => sum + row.count, 0), byStore, byCategory, byActorType };
}

// Quotes every cell and neutralises spreadsheet formulas.
const cell = (value) => {
  let text = value instanceof Date ? value.toISOString() : String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};

const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });

export async function exportCsv(db, filters, allowed) {
  const { sql, params } = where(filters, allowed);
  const rows = await db.query(`SELECT ${COLUMNS} ${FROM} ${sql} ${ORDER} LIMIT 5000`, params);
  const header = ['time_ist', 'time_utc', 'store', 'category', 'action', 'resource_type', 'resource_id', 'resource_name', 'actor_type', 'actor_name', 'source', 'description'];
  const lines = rows.map((r) => [ist.format(new Date(r.event_timestamp_utc)), new Date(r.event_timestamp_utc), r.shop_domain, r.category,
    r.action, r.resource_type, r.resource_id, r.resource_name, r.actor_type, r.actor_name ?? 'Unknown', r.source, r.description].map(cell).join(','));
  return [header.join(','), ...lines].join('\r\n');
}
