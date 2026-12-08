// Reads the offers out of a page's text with Gemini, so a new source needs only its URL
// (no per-site selectors that break when the site changes its layout).

const SYSTEM = `You read the text of a Greek shop or coupon website and list the discounts, coupons and offers on it, for a personal budgeting app.
Rules:
- Only real, currently usable offers: a coupon code, a percentage or euro discount, "1+1", a reduced price, free delivery, a bank/loyalty-card offer. Skip cookie notices, newsletter or cashback sign-up adverts, menus, "how it works" texts and generic marketing with no concrete benefit.
- "store" is the shop the offer is for (e.g. "Wolt", "Κωτσόβολος", "Σκλαβενίτης"), not the coupon website.
- "kind" is "code" when the offer needs a promo code, otherwise "offer".
- "code": the promo code only if it is fully visible in the text; if it is hidden or partly shown, leave it empty.
- "title": short, in Greek, saying what you get (e.g. "-6€ στις 2 πρώτες παραγγελίες άνω των 12€", "Φέτα ΠΟΠ Eurofood 400γρ 1+1").
- "discount": the headline benefit in a few characters (e.g. "-30%", "-6€", "1+1", "Δωρεάν μεταφορικά"), or empty.
- "details": conditions in one or two short Greek sentences (new customers only, minimum order, card needed…), or empty.
- "expires": the last valid day as YYYY-MM-DD if the text gives one, else empty. Today is {TODAY}; dates like 1/1/27 mean 2027-01-01.
- "category": the best fitting id from: {CATEGORIES}.
- "link": the number of the link (from the LINKS list) that leads to this offer, or -1.
- For a supermarket page with many discounted products, list at most {MAX} with the biggest discounts.
- If there are no offers, return an empty list.`;

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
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
        required: ['store', 'kind', 'title', 'code', 'discount', 'details', 'expires', 'category', 'link'],
      },
    },
  },
  required: ['items'],
};

export async function extractOffers({ text, links, source, categories, date, config, max = 40 }) {
  const system = SYSTEM.replace('{TODAY}', date)
    .replace('{CATEGORIES}', categories.map((c) => `${c.id} (${c.name})`).join(', '))
    .replace('{MAX}', String(max));
  const prompt = [
    `Page: ${source.url}`,
    source.store ? `This page belongs to the shop "${source.store}".` : 'This is a coupon website listing many shops.',
    `Default category: ${source.category}`,
    '',
    'LINKS:',
    links.map((l, i) => `${i}. ${l.text} → ${l.href}`).join('\n'),
    '',
    'PAGE TEXT:',
    text,
  ].join('\n');

  const model = config.model || 'gemini-3.6-flash';
  for (let attempt = 1; ; attempt++) {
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
      signal: AbortSignal.timeout(180_000),
      });
    } catch (err) {
      // A slow or dropped answer (timeout, network blip on Starlink): try again a little later.
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 20_000 * attempt));
        continue;
      }
      throw err;
    }
    if (res.ok) {
      const msg = await res.json();
      const out = (msg.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      return JSON.parse(out);
    }
    const body = (await res.text()).replace(/\s+/g, ' ').slice(0, 300);
    // Free tier: a few requests per minute. Wait and retry instead of losing the source.
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 60_000 * attempt));
      continue;
    }
    throw new Error(`Gemini ${res.status}: ${body}`);
  }
}
