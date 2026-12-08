// Edit sources.json from the command line (or just edit the file; the next run picks it up).
//
//   node manage.mjs list
//   node manage.mjs add <id> <category> <url> ["Όνομα καταστήματος"]
//   node manage.mjs remove <id>
//   node manage.mjs disable <id>  |  enable <id>
//   node manage.mjs category <id> "Όνομα" <emoji>      (adds or renames a category)
//   node manage.mjs test <id>                          (fetches one source and prints what it found)

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSources, readJSON, writeJSON } from './lib.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(DIR, 'sources.json');
const cfg = readJSON(FILE, { categories: [], sources: [] });
const [cmd, ...a] = process.argv.slice(2);
const find = (id) => cfg.sources.find((s) => s.id === id) || die(`δεν υπάρχει πηγή ${id}`);
function die(msg) { console.error(msg); process.exit(1); }

switch (cmd) {
  case 'list':
    for (const c of cfg.categories) {
      console.log(`\n${c.emoji} ${c.name} (${c.id})`);
      for (const s of cfg.sources.filter((x) => x.category === c.id)) {
        console.log(`  ${s.enabled === false ? '✗' : '✓'} ${s.id.padEnd(22)} ${s.store || '(πολλά καταστήματα)'} — ${s.url}`);
      }
    }
    break;
  case 'add': {
    const [id, category, url, store] = a;
    if (cfg.sources.some((s) => s.id === id)) die(`υπάρχει ήδη πηγή ${id}`);
    cfg.sources.push({ id, category, ...(store ? { store } : {}), url });
    break;
  }
  case 'remove': cfg.sources = cfg.sources.filter((s) => s.id !== find(a[0]).id); break;
  case 'disable': find(a[0]).enabled = false; break;
  case 'enable': delete find(a[0]).enabled; break;
  case 'category': {
    const [id, name, emoji = '🏷️'] = a;
    const c = cfg.categories.find((x) => x.id === id);
    if (c) Object.assign(c, { name, emoji });
    else cfg.categories.push({ id, name, emoji });
    break;
  }
  case 'test':
    find(a[0]);
    process.exit(spawnSync(process.execPath, [path.join(DIR, 'run.mjs'), a[0]], { stdio: 'inherit' }).status ?? 1);
  default:
    die('εντολές: list | add | remove | disable | enable | category | test (δες την αρχή του manage.mjs)');
}

if (cmd !== 'list') {
  const errors = checkSources(cfg);
  if (errors.length) die(`δεν αποθηκεύτηκε: ${errors.join('; ')}`);
  writeJSON(FILE, cfg);
  console.log('αποθηκεύτηκε — ισχύει από την επόμενη εκτέλεση');
}
