// All event data is inserted with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });
const time = (value) => `${ist.format(new Date(value))} IST`;
let key = sessionStorage.getItem('apiKey');
let page = 1;
let timer;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path) {
  const res = await fetch(path, { headers: { 'x-api-key': key } });
  if (res.status === 401) signOut();
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return res;
}

function query() {
  const params = new URLSearchParams();
  for (const [name, value] of new FormData($('filters'))) {
    if (!value) continue;
    // The date inputs are read as Indian Standard Time (UTC+05:30).
    params.set(name, name === 'from' || name === 'to' ? `${value}:00+05:30` : value);
  }
  return params;
}

const actorLabel = (a) => (a.actor_type === 'unknown'
  ? 'Unknown / not supplied by event source'
  : `${a.actor_name ?? 'Name not supplied'} (${a.actor_type})`);

async function load() {
  try {
    const params = query();
    const summary = await (await api(`/api/activities/summary?${params}`)).json();
    params.set('page', page);
    const { data, pagination } = await (await api(`/api/activities?${params}`)).json();

    const unknown = summary.byActorType.find((r) => r.key === 'unknown')?.count ?? 0;
    $('summary').replaceChildren(...[['Activities', summary.total], ['Unknown actor', unknown], ...summary.byCategory.map((r) => [r.key, r.count])]
      .map(([name, count]) => {
        const card = el('div', null, 'card');
        card.append(el('strong', count), el('span', name));
        return card;
      }));

    $('rows').replaceChildren(...data.map((a) => {
      const row = el('tr', null, a.actor_type === 'unknown' ? 'unknown' : '');
      for (const text of [time(a.event_timestamp_utc), a.shop_domain, a.description, a.category, a.action, actorLabel(a), a.source]) {
        row.append(el('td', text));
      }
      const button = el('button', 'Details');
      button.type = 'button';
      button.addEventListener('click', () => showDetail(a.id));
      const cell = el('td');
      cell.append(button);
      row.append(cell);
      return row;
    }));

    $('status').textContent = data.length ? '' : 'No activity matches these filters yet.';
    $('page').textContent = `Page ${pagination.page} of ${Math.max(1, pagination.pages)} (${pagination.total} results)`;
    $('prev').disabled = page <= 1;
    $('next').disabled = page >= pagination.pages;
  } catch (err) {
    $('status').textContent = err.message;
  }
}

async function showDetail(id) {
  const { data: a } = await (await api(`/api/activities/${id}`)).json();
  const list = el('dl');
  for (const [name, value] of [
    ['Store', `${a.store_name} (${a.shop_domain})`], ['Resource', `${a.resource_type}: ${a.resource_name ?? 'name unavailable'}`],
    ['Resource ID', a.resource_id ?? 'Not supplied'], ['Action', a.action], ['Actor', actorLabel(a)], ['How the actor was found', a.actor_note],
    ['Source', a.source], ['Happened', time(a.event_timestamp_utc)], ['Received', time(a.received_at_utc)],
    ['Note', a.diff_note ?? (a.out_of_order ? 'Out of order' : '-')],
  ]) list.append(el('dt', name), el('dd', value));

  const values = { ...a.previous_values, ...a.updated_values };
  const names = Object.keys(values).length ? Object.keys(values) : a.changed_fields ?? [];
  const table = el('table');
  const head = el('tr');
  head.append(el('th', 'Field'), el('th', 'Before'), el('th', 'After'));
  table.append(head);
  const show = (source, name) => (source && name in source ? JSON.stringify(source[name]) : 'Unavailable');
  for (const name of names) {
    const row = el('tr');
    row.append(el('td', name), el('td', show(a.previous_values, name), 'before'), el('td', show(a.updated_values, name), 'after'));
    table.append(row);
  }
  $('detail-body').replaceChildren(el('h2', a.description), list, names.length ? table : el('p', 'Before and after values are unavailable.'));
  $('detail').showModal();
}

async function start() {
  $('login').hidden = true;
  $('dashboard').hidden = false;
  $('signout').hidden = false;
  const { data } = await (await api('/api/stores')).json();
  const select = $('filters').elements.storeId;
  select.replaceChildren(new Option('All stores', ''), ...data.map((s) => new Option(`${s.store_name} (${s.shop_domain})`, s.id)));
  await load();
  timer = setInterval(() => { if (!$('detail').open) load(); }, 5000);
}

function signOut() {
  sessionStorage.removeItem('apiKey');
  clearInterval(timer);
  $('login').hidden = false;
  $('dashboard').hidden = true;
  $('signout').hidden = true;
}

$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  key = new FormData(event.target).get('key');
  sessionStorage.setItem('apiKey', key);
  event.target.reset();
  start().catch(signOut);
});
$('signout').addEventListener('click', signOut);
$('filters').addEventListener('submit', (event) => { event.preventDefault(); page = 1; load(); });
$('prev').addEventListener('click', () => { page -= 1; load(); });
$('next').addEventListener('click', () => { page += 1; load(); });
$('export').addEventListener('click', async () => {
  const blob = await (await api(`/api/activities/export?${query()}`)).blob();
  const link = el('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'activities.csv';
  link.click();
  URL.revokeObjectURL(link.href);
});
if (key) start().catch(signOut);
