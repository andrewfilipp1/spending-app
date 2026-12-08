// Visits every source in sources.json with a real browser, reads the offers out with Gemini and
// uploads the combined list to the sync server. Run by Windows Task Scheduler (see install.ps1).
//
//   node run.mjs              all enabled sources, then upload
//   node run.mjs ab wolt      only these sources, print the result, no upload (for testing)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { extractBatch } from './extract.mjs';
import { batches, buildFeed, checkSources, makeBudget, readJSON, today, toItems, writeJSON } from './lib.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const at = (...p) => path.join(DIR, ...p);
for (const d of ['state', 'logs', 'out']) fs.mkdirSync(at(d), { recursive: true });

const logFile = at('logs', `${today()}.log`);
const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(logFile, `${line}\n`);
};

const MAX_TEXT = 25_000;
const MAX_LINKS = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (min, max) => min + Math.random() * (max - min);

const CONSENT = /^(να επιτρέπονται όλα|αποδοχή( όλων)?|αποδέχομαι( όλα)?|συμφωνώ|accept( all)?( cookies)?|allow all|ok|εντάξει)$/i;

// Opens the page like a person would: accept cookies, scroll to load lazy content.
async function readPage(ctx, url) {
  const page = await ctx.newPage();
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
    await page.waitForTimeout(jitter(2500, 4500));
    for (const b of await page.getByRole('button', { name: CONSENT }).all()) {
      if (await b.isVisible().catch(() => false)) { await b.click({ timeout: 3000 }).catch(() => {}); break; }
    }
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, jitter(900, 1600));
      await page.waitForTimeout(jitter(500, 1100));
    }
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    const { text, links } = await page.evaluate(() => {
      const seen = new Set();
      const links = [];
      for (const a of document.querySelectorAll('a[href]')) {
        const text = (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!text || !a.href.startsWith('https://') || seen.has(a.href)) continue;
        seen.add(a.href);
        links.push({ text, href: a.href });
      }
      return { text: document.body.innerText, links };
    });
    return { text: text.replace(/\n{3,}/g, '\n\n').slice(0, MAX_TEXT), links: links.slice(0, MAX_LINKS) };
  } finally {
    await page.close();
  }
}

async function main() {
  const config = readJSON(at('config.json'), null);
  if (!config?.geminiKey) throw new Error('λείπει το config.json (δες config.example.json)');
  const cfg = readJSON(at('sources.json'), null);
  const errors = checkSources(cfg || {});
  if (errors.length) throw new Error(`sources.json: ${errors.join('; ')}`);

  const only = process.argv.slice(2);
  const enabled = cfg.sources.filter((s) => s.enabled !== false);
  const sources = only.length ? cfg.sources.filter((s) => only.includes(s.id)) : enabled;
  const date = today();
  log(`έναρξη: ${sources.length} πηγές`);

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    locale: 'el-GR',
    timezoneId: 'Europe/Athens',
    viewport: { width: 1366, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const results = {};
  const pages = [];
  // 1. Visit the pages, in random order with pauses, so it does not look like a bot hitting sites in a rhythm.
  for (const source of [...sources].sort(() => Math.random() - 0.5)) {
    const t0 = Date.now();
    try {
      const page = await readPage(ctx, source.url);
      pages.push({ source, ...page });
      log(`σελίδα ${source.id}: ${page.text.length} χαρακτήρες (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (err) {
      results[source.id] = { ok: false };
      log(`FAIL ${source.id}: ${String(err.message || err).split('\n')[0]}`);
    }
    await sleep(jitter(8_000, 20_000));
  }
  await browser.close();

  // 2. Read the offers out, several pages per AI request, within today's request budget.
  const budget = makeBudget(at('state', 'usage.json'), config.maxRequestsPerDay ?? 12, date);
  let stopped = false;
  for (const group of batches(pages)) {
    const ids = group.map((p) => p.source.id).join(', ');
    if (stopped) {
      for (const p of group) results[p.source.id] = { ok: false };
      continue;
    }
    try {
      const answers = await extractBatch({ pages: group, categories: cfg.categories, date, config, budget });
      group.forEach((p, n) => {
        const items = toItems(answers[n], { source: p.source, categories: cfg.categories, links: p.links, date });
        results[p.source.id] = { ok: true, at: Date.now(), items };
        log(`ok   ${p.source.id}: ${items.length} προσφορές`);
      });
    } catch (err) {
      for (const p of group) results[p.source.id] = { ok: false };
      log(`FAIL [${ids}]: ${String(err.message || err).split('\n')[0]}`);
      if (err.name === 'QuotaError') stopped = true; // keep the previous offers for the rest
    }
    await sleep(jitter(15_000, 30_000));
  }
  log(`αιτήματα AI που απομένουν σήμερα: ${budget.left()}`);

  if (only.length) {
    for (const [id, r] of Object.entries(results)) {
      console.log(`\n== ${id}`);
      for (const i of r.items || []) console.log(`  [${i.category}] ${i.store}: ${i.title} ${i.discount} ${i.code ? `κωδ. ${i.code}` : ''} ${i.expires ? `έως ${i.expires}` : ''}\n      ${i.url}`);
    }
    return;
  }

  const previous = readJSON(at('state', 'last.json'), {});
  const { feed, state } = buildFeed({ categories: cfg.categories, sources: enabled, results, previous, date });
  writeJSON(at('state', 'last.json'), state);
  writeJSON(at('out', 'feed.json'), feed);

  const res = await fetch(config.pushUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.pushToken}` },
    body: JSON.stringify(feed),
    signal: AbortSignal.timeout(60_000),
  });
  log(`ανέβηκαν ${feed.items.length} προσφορές → ${res.status} ${await res.text()}`);
  if (!res.ok) process.exitCode = 1;

  // Keep two weeks of logs.
  for (const f of fs.readdirSync(at('logs'))) {
    if (f < `${new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)}.log`) fs.rmSync(at('logs', f));
  }
}

main().catch((err) => {
  log(`ΣΦΑΛΜΑ: ${err.stack || err}`);
  process.exit(1);
});
