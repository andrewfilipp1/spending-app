// Discount coupons and offers found by the scraper (coupons-worker/, runs on a home PC).
// The list is public information and the same for everyone; the apps match it against the user's
// stores on the device, so the server never learns where anyone shops.
//
//   GET  /v1/coupons                                → { updated, categories: [...], items: [...] }
//   POST /v1/coupons  Bearer COUPONS_TOKEN  {feed}  → { ok, items }   (replaces the whole list)
//
// Without COUPONS_TOKEN set, POST answers 503.

const MAX_ITEMS = 3000;
const MAX_CATEGORIES = 50;
const ID_RE = /^[a-z0-9_-]{1,40}$/;

const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const httpsUrl = (v) => {
  if (typeof v !== 'string' || v.length > 1000) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
};

// Keeps only well-formed fields; anything else the scraper sends is dropped.
export function cleanFeed(raw) {
  if (!raw || !Array.isArray(raw.categories) || !Array.isArray(raw.items)) return null;
  const categories = raw.categories.slice(0, MAX_CATEGORIES)
    .filter((c) => c && ID_RE.test(c.id) && str(c.name, 40))
    .map((c) => ({ id: c.id, name: str(c.name, 40), emoji: str(c.emoji, 8) }));
  const catIds = new Set(categories.map((c) => c.id));
  const seen = new Set();
  const items = [];
  for (const i of raw.items) {
    if (items.length >= MAX_ITEMS) break;
    if (!i || !catIds.has(i.category)) continue;
    const item = {
      id: str(i.id, 64),
      store: str(i.store, 60),
      category: i.category,
      kind: i.kind === 'code' ? 'code' : 'offer',
      title: str(i.title, 160),
      details: str(i.details, 400),
      code: str(i.code, 40),
      discount: str(i.discount, 30),
      expires: isDate(i.expires) ? i.expires : '',
      url: httpsUrl(i.url),
      source: str(i.source, 60),
      seen: Number.isInteger(i.seen) && i.seen > 0 ? i.seen : 0,
    };
    if (!item.id || !item.store || !item.title || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return { categories, items };
}

export async function coupons(req, env, json) {
  if (req.method === 'GET') {
    const row = await env.DB.prepare('SELECT data, updated FROM coupons WHERE id = 1').first();
    const feed = row ? JSON.parse(row.data) : { categories: [], items: [] };
    return json({ updated: row?.updated ?? 0, ...feed });
  }
  if (req.method !== 'POST') return json({ error: 'not_found' }, 404);
  if (!env.COUPONS_TOKEN) return json({ error: 'disabled' }, 503);
  const m = /^Bearer (\S+)$/.exec(req.headers.get('Authorization') || '');
  if (!m || !(await sameSecret(m[1], env.COUPONS_TOKEN))) return json({ error: 'unauthorized' }, 401);
  let raw;
  try { raw = JSON.parse(await req.text()); } catch { return json({ error: 'bad_request' }, 400); }
  const feed = cleanFeed(raw);
  if (!feed) return json({ error: 'bad_request' }, 400);
  await env.DB.prepare('INSERT INTO coupons (id, data, updated) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated')
    .bind(JSON.stringify(feed), Date.now()).run();
  return json({ ok: true, items: feed.items.length });
}

// Compares hashes so the time taken does not reveal how much of the token matched.
async function sameSecret(a, b) {
  const h = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
