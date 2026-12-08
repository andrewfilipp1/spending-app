// Reads the offers out of pages' text with Gemini, so a new source needs only its URL
// (no per-site selectors that break when the site changes its layout).
//
// Free-tier quotas are small (requests per day, per model), so several pages go in one request,
// and a daily request budget (config.maxRequestsPerDay) is never exceeded. Use a model other than
// the one the sync server uses for photo estimates, or a separate API key, so the two never compete.

export class QuotaError extends Error {
  name = 'QuotaError';
}

const SYSTEM = `You read the text of Greek shop and coupon web pages and list the discounts, coupons and offers on them, for a personal budgeting app.
Each page starts with "=== PAGE n ===". Put the page number in "page" for every offer.
Rules:
- Only real, currently usable offers: a coupon code, a percentage or euro discount, "1+1", a reduced price, free delivery, a bank/loyalty-card offer. Skip cookie notices, newsletter or cashback sign-up adverts, menus, "how it works" texts and generic marketing with no concrete benefit.
- "store" is the shop the offer is for (e.g. "Wolt", "Κωτσόβολος", "Σκλαβενίτης"), not the coupon website.
- "kind" is "code" when the offer needs a promo code, otherwise "offer".
- "code": the promo code only if it is fully visible in the text; if it is hidden or partly shown, leave it empty.
- "title": short, in Greek, saying what you get (e.g. "-6€ στις 2 πρώτες παραγγελίες άνω των 12€", "Φέτα ΠΟΠ Eurofood 400γρ 1+1").
- "discount": the headline benefit in a few characters (e.g. "-30%", "-6€", "1+1", "Δωρεάν μεταφορικά"), or empty.
- "details": conditions in one short Greek sentence (new customers only, minimum order, card needed…), or empty.
- "expires": the last valid day as YYYY-MM-DD if the text gives one, else empty. Today is {TODAY}; dates like 1/1/27 mean 2027-01-01.
- "category": the best fitting id from: {CATEGORIES}.
- "link": the number of the link (from that page's LINKS list) that leads to this offer, or -1.
- At most {MAX} offers per page; for a supermarket page with many discounted products keep the biggest discounts.`;

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          page: { type: 'integer' },
          store: { type: 'string' },
          kind: { type: 'string', enum: ['code', 'offer'] },
          title: { type: 'string' },
          code: { type: 'string' },
          discount: { type: 'string' },
          details: { type: 'string' },
          expires: { type: 'string' },
          category: { type: 'string' },
          link: { type: 'integer' },
        },
        required: ['page', 'store', 'kind', 'title', 'code', 'discount', 'details', 'expires', 'category', 'link'],
      },
    },
  },
  required: ['items'],
};

// pages: [{ source, text, links }] → array (same order) of { items: [...] } answers, one per page.
export async function extractBatch({ pages, categories, date, config, budget, max = 30 }) {
  const system = SYSTEM.replace('{TODAY}', date)
    .replace('{CATEGORIES}', categories.map((c) => `${c.id} (${c.name})`).join(', '))
    .replace('{MAX}', String(max));
  const prompt = pages.map((p, n) => [
    `=== PAGE ${n} ===`,
    `URL: ${p.source.url}`,
    p.source.store ? `This page belongs to the shop "${p.source.store}".` : 'This is a coupon website listing many shops.',
    `Default category: ${p.source.category}`,
    'LINKS:',
    p.links.map((l, i) => `${i}. ${l.text} → ${l.href}`).join('\n'),
    'TEXT:',
    p.text,
  ].join('\n')).join('\n\n');

  const answer = await ask(system, prompt, config, budget);
  const out = pages.map(() => ({ items: [] }));
  for (const it of Array.isArray(answer?.items) ? answer.items : []) {
    if (Number.isInteger(it.page) && out[it.page]) out[it.page].items.push(it);
  }
  return out;
}

async function ask(system, prompt, config, budget) {
  const model = config.model || 'gemini-3.5-flash-lite';
  for (let attempt = 1; ; attempt++) {
    budget.use(); // throws QuotaError when today's budget is spent
    let res;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { response_mime_type: 'application/json', response_schema: SCHEMA, temperature: 0 },
        }),
        signal: AbortSignal.timeout(240_000),
      });
    } catch (err) {
      if (attempt < 2) { await sleep(30_000); continue; } // slow answer or a network blip
      throw err;
    }
    if (res.ok) {
      const msg = await res.json();
      const text = (msg.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
      return JSON.parse(text);
    }
    const body = (await res.text()).replace(/\s+/g, ' ');
    // A daily limit will not clear by waiting: stop using the API for this run.
    if (res.status === 429 && /per ?day|PerDay/i.test(body)) throw new QuotaError(`Gemini: ημερήσιο όριο (${model})`);
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(60_000 * attempt); continue; }
    throw new Error(`Gemini ${res.status}: ${body.slice(0, 300)}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
