import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFeed, checkSources, makeId, toItems } from '../lib.mjs';

const categories = [{ id: 'delivery', name: 'Delivery' }, { id: 'eshop', name: 'E-shops' }];
const source = { id: 'picodi-wolt', category: 'delivery', store: 'Wolt', url: 'https://www.picodi.com/gr/wolt' };
const links = [{ text: 'Wolt', href: 'https://wolt.com/el/grc' }, { text: 'bad', href: 'http://x.gr' }];

test('toItems keeps good offers, drops expired, partial codes and bad links', () => {
  const answer = { items: [
    { store: 'Wolt', kind: 'code', title: '-6€ στις 2 πρώτες', code: '6H2', discount: '-6€', details: '', expires: '2027-01-01', category: 'delivery', link: 0 },
    { store: '', kind: 'offer', title: 'Χωρίς κατάστημα → παίρνει της πηγής', code: '', discount: '', details: '', expires: '', category: 'zzz', link: 1 },
    { store: 'Wolt', kind: 'offer', title: 'Ληγμένη', code: '', discount: '', details: '', expires: '2026-01-01', category: 'delivery', link: -1 },
    { store: 'Wolt', kind: 'code', title: 'Με πλήρη κωδικό', code: 'XMAS2026', discount: '-10%', details: '', expires: '', category: 'eshop', link: 5 },
  ] };
  const items = toItems(answer, { source, categories, links, now: 1, date: '2026-12-08' });
  assert.equal(items.length, 3);
  assert.equal(items[0].code, '');               // only the last 3 characters were visible
  assert.equal(items[0].url, 'https://wolt.com/el/grc');
  assert.equal(items[1].store, 'Wolt');
  assert.equal(items[1].category, 'delivery');   // unknown category → the source's
  assert.equal(items[1].url, source.url);        // http link refused → the source page
  assert.equal(items[2].code, 'XMAS2026');
  assert.equal(items[2].category, 'eshop');
  assert.equal(items[0].id, makeId('picodi-wolt', 'wolt', '-6€ ΣΤΙΣ 2 ΠΡΩΤΕΣ', ''));
});

test('buildFeed reuses a failed source\'s recent results and keeps first-seen times', () => {
  const sources = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const item = (id, extra = {}) => ({ id, store: 'S', title: id, seen: 500, ...extra });
  const previous = {
    a: { ok: true, at: 100, items: [item('x', { seen: 7 })] },
    b: { ok: true, at: 900, items: [item('y'), item('old', { expires: '2026-12-01' })] },
    c: { ok: true, at: 0, items: [item('z')] },
  };
  const results = { a: { ok: true, at: 1000, items: [item('x', { seen: 1000 }), item('w', { seen: 1000 })] }, b: { ok: false }, c: { ok: false } };
  const { feed, state } = buildFeed({ categories, sources, results, previous, now: 1000, maxAgeMs: 500, date: '2026-12-08' });
  assert.deepEqual(feed.items.map((i) => i.id), ['x', 'w', 'y']); // c too old, 'old' expired
  assert.equal(feed.items[0].seen, 7);
  assert.equal(state.b.at, 900);
  assert.equal(state.c, undefined);
});

test('the shipped sources.json is valid', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../sources.json', import.meta.url)));
  assert.deepEqual(checkSources(cfg), []);
  assert.ok(checkSources({ categories: [{ id: 'A B', name: '' }], sources: [{ id: 'x', category: 'q', url: 'http://' }] }).length >= 4);
});

test('daily request budget and batching', async () => {
  const { makeBudget, batches } = await import('../lib.mjs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-')), 'usage.json');
  const b = makeBudget(file, 2, '2026-12-08');
  b.use(); b.use();
  assert.equal(b.left(), 0);
  assert.throws(() => b.use(), { name: 'QuotaError' });
  assert.equal(makeBudget(file, 2, '2026-12-09').left(), 2); // a new day starts again
  const page = (n) => ({ text: 'x'.repeat(n), links: [] });
  assert.deepEqual(batches([page(50), page(50), page(50), page(10)], 120, 6).map((b) => b.length), [2, 2]);
  assert.deepEqual(batches([page(1), page(1), page(1)], 1000, 2).map((b) => b.length), [2, 1]);
  assert.equal(batches([page(500)], 100).length, 1); // a big page still gets its own request
});
