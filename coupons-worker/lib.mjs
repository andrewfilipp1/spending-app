// Pure helpers (no network, no browser) so they can be tested.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const today = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Athens' }); // YYYY-MM-DD

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export const makeId = (sourceId, store, title, code = '') =>
  crypto.createHash('sha1').update([sourceId, norm(store), norm(title), norm(code)].join('|')).digest('hex').slice(0, 16);

export function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJSON(file, data) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

const s = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Turns the model's answer for one page into feed items.
// `links` is the numbered list of links the model was shown; it picks one by index or -1.
export function toItems(answer, { source, categories, links, now = Date.now(), date = today() }) {
  const catIds = new Set(categories.map((c) => c.id));
  const out = [];
  for (const r of Array.isArray(answer?.items) ? answer.items : []) {
    const title = s(r.title, 160);
    const store = s(r.store, 60) || source.store || '';
    if (!title || !store) continue;
    // A code shown only in part (Picodi shows the last 3 characters) is useless; keep it out.
    const code = s(r.code, 40);
    const fullCode = code.length >= 4 && !/[*•…]/.test(code) ? code : '';
    const expires = /^\d{4}-\d{2}-\d{2}$/.test(r.expires) ? r.expires : '';
    if (expires && expires < date) continue;
    const link = Number.isInteger(r.link) && r.link >= 0 && r.link < links.length ? links[r.link].href : '';
    out.push({
      id: makeId(source.id, store, title, fullCode),
      store,
      category: catIds.has(r.category) ? r.category : source.category,
      kind: r.kind === 'code' ? 'code' : 'offer',
      title,
      details: s(r.details, 400),
      code: fullCode,
      discount: s(r.discount, 30),
      expires,
      url: /^https:\/\//.test(link) ? link : source.url,
      source: source.id,
      seen: now,
    });
  }
  return out;
}

// Builds the feed from this run's results, falling back to the last good results of a source
// that failed this time (if they are less than `maxAgeMs` old). Keeps each item's first-seen time.
export function buildFeed({ categories, sources, results, previous, now = Date.now(), maxAgeMs = 3 * 86400000, date = today() }) {
  const firstSeen = new Map();
  for (const r of Object.values(previous)) for (const i of r.items || []) firstSeen.set(i.id, i.seen);
  const state = {};
  const items = [];
  const seen = new Set();
  for (const src of sources) {
    let r = results[src.id];
    if (!r?.ok) {
      const old = previous[src.id];
      r = old && now - old.at < maxAgeMs ? old : null;
    }
    if (!r) continue;
    const kept = r.items.filter((i) => !i.expires || i.expires >= date)
      .map((i) => ({ ...i, seen: firstSeen.get(i.id) || i.seen || now }));
    state[src.id] = { ok: true, at: r.at ?? now, items: kept };
    for (const i of kept) {
      if (seen.has(i.id)) continue;
      seen.add(i.id);
      items.push(i);
    }
  }
  return { feed: { categories, items }, state };
}

// Checks sources.json so that a typo is reported instead of silently skipping a source.
export function checkSources(cfg) {
  const errors = [];
  const cats = new Set();
  for (const c of cfg.categories || []) {
    if (!/^[a-z0-9_-]{1,40}$/.test(c.id || '')) errors.push(`κατηγορία με λάθος id: ${JSON.stringify(c.id)}`);
    if (!c.name) errors.push(`κατηγορία ${c.id} χωρίς όνομα`);
    if (cats.has(c.id)) errors.push(`διπλή κατηγορία ${c.id}`);
    cats.add(c.id);
  }
  const ids = new Set();
  for (const src of cfg.sources || []) {
    if (!/^[a-z0-9_-]{1,40}$/.test(src.id || '')) errors.push(`πηγή με λάθος id: ${JSON.stringify(src.id)}`);
    if (ids.has(src.id)) errors.push(`διπλή πηγή ${src.id}`);
    ids.add(src.id);
    if (!cats.has(src.category)) errors.push(`η πηγή ${src.id} έχει άγνωστη κατηγορία ${src.category}`);
    if (!/^https:\/\//.test(src.url || '')) errors.push(`η πηγή ${src.id} θέλει https:// URL`);
  }
  return errors;
}

// Counts AI requests per day (Athens time) in a small file, so a run never goes over the
// free-tier daily quota — the same API key may also be serving the app's photo estimates.
export function makeBudget(file, max, date = today()) {
  const read = () => {
    const u = readJSON(file, null);
    return u?.date === date ? u.n : 0;
  };
  return {
    left: () => Math.max(0, max - read()),
    use() {
      const n = read();
      if (n >= max) {
        const err = new Error(`έφτασε το ημερήσιο όριο αιτημάτων (${max})`);
        err.name = 'QuotaError';
        throw err;
      }
      writeJSON(file, { date, n: n + 1 });
    },
  };
}

// Groups pages into requests of at most `maxChars` text and `maxPages` pages.
export function batches(pages, maxChars = 120_000, maxPages = 6) {
  const out = [];
  let cur = [];
  let size = 0;
  for (const p of pages) {
    const len = p.text.length + p.links.reduce((s, l) => s + l.text.length + l.href.length + 8, 0);
    if (cur.length && (size + len > maxChars || cur.length >= maxPages)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += len;
  }
  if (cur.length) out.push(cur);
  return out;
}
