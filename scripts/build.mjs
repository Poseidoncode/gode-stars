// Builds site/stars.json: GitHub star counts for every repository the Gode agent
// stores can show. No dependencies; needs Node 20+, git, and GITHUB_TOKEN (the
// Actions-provided one is enough: GraphQL, 5000 points an hour, 100 repos a query).
//
// Where the repository list comes from: shallow clones of each CLI's official
// marketplace (every GitHub repo mentioned in their marketplace.json / plugin.json,
// plus the marketplace repo itself) and the npm search Pi Agent uses. It is a
// superset on purpose: a stray extra repository costs nothing, a missing one only
// makes the app fall back to a live API call.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Official marketplaces to read. Keep in step with internal/agentstore in go-ide.
// agy is absent: its marketplace sources are not public, so the app asks live.
export const MARKETPLACES = [
  'anthropics/claude-plugins-official', // Claude Code
  'openai/plugins',                     // Codex
  'github/awesome-copilot',             // Copilot CLI
  'NousResearch/hermes-agent',          // Hermes (optional-skills live inside it)
];
const NPM_SEARCH = 'https://registry.npmjs.org/-/v1/search?text=keywords:pi-package&popularity=1.0&quality=0.0&maintenance=0.0';
const JSON_NAMES = new Set(['marketplace.json', 'plugin.json']);
const MAX_DEPTH = 6;
const BATCH = 100;

const URL_RE = /github\.com[/:]([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})/g;
const SHORTHAND_RE = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/;
const SHORTHAND_KEYS = new Set(['repo', 'repository', 'source']);

export function cleanName(name) {
  const n = name.replace(/\.git$/, '');
  return n === '' || n === '.' || n === '..' ? '' : n;
}

// slugsFromText returns "owner/name" for every github.com URL in a string.
export function slugsFromText(text) {
  const out = new Set();
  for (const m of text.matchAll(URL_RE)) {
    const name = cleanName(m[2]);
    if (name) out.add(`${m[1]}/${name}`);
  }
  return out;
}

// slugsFromJSON walks a parsed marketplace/plugin file: URLs anywhere, and an
// owner/repo shorthand only under the keys marketplaces use for a source.
export function slugsFromJSON(node, out = new Set(), key = '') {
  if (typeof node === 'string') {
    for (const s of slugsFromText(node)) out.add(s);
    const m = SHORTHAND_KEYS.has(key) && !node.startsWith('.') ? SHORTHAND_RE.exec(node) : null;
    if (m && cleanName(m[2])) out.add(`${m[1]}/${cleanName(m[2])}`);
  } else if (Array.isArray(node)) {
    for (const v of node) slugsFromJSON(v, out, key);
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) slugsFromJSON(v, out, k);
  }
  return out;
}

function* walk(dir, depth = 0) {
  if (depth > MAX_DEPTH) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, depth + 1);
    else if (JSON_NAMES.has(e.name)) yield p;
  }
}

function fromMarketplace(repo, work) {
  const dir = join(work, repo.replace('/', '__'));
  execFileSync('git', ['clone', '--depth', '1', '--quiet', `https://github.com/${repo}.git`, dir], { stdio: 'inherit' });
  const out = new Set([repo]);
  for (const f of walk(dir)) {
    try {
      for (const s of slugsFromJSON(JSON.parse(readFileSync(f, 'utf8')))) out.add(s);
    } catch (e) {
      console.warn(`skip ${f}: ${e.message}`); // one bad file must not lose the rest
    }
  }
  return out;
}

async function fromNpm() {
  const out = new Set();
  for (let page = 0; page < 2; page++) { // same 500 packages the app lists
    const res = await fetch(`${NPM_SEARCH}&size=250&from=${page * 250}`);
    if (!res.ok) throw new Error(`npm search: HTTP ${res.status}`);
    for (const o of (await res.json()).objects ?? []) {
      for (const s of slugsFromText(o.package?.links?.repository ?? '')) out.add(s);
    }
  }
  return out;
}

// One aliased GraphQL query per 100 repositories. A repository that does not
// exist (or became private) comes back null and is left out. Creation and last-push
// times ride along in the same query (Unix seconds); they are optional, so a repository
// with a count but no parsable date still gets its stars.
export function toUnix(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) && t > 0 ? Math.floor(t / 1000) : 0;
}

async function fetchStars(slugs, token) {
  const stars = {};
  const created = {};
  const pushed = {};
  for (let i = 0; i < slugs.length; i += BATCH) {
    const chunk = slugs.slice(i, i + BATCH);
    const q = chunk.map((s, j) => {
      const [owner, name] = s.split('/');
      return `r${j}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { stargazerCount createdAt pushedAt }`;
    });
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'gode-stars' },
      body: JSON.stringify({ query: `{ ${q.join('\n')} }` }),
    });
    if (!res.ok) throw new Error(`GraphQL: HTTP ${res.status}`);
    const body = await res.json();
    // "Could not resolve to a Repository" is expected for dead links; anything else is fatal.
    const fatal = (body.errors ?? []).filter((e) => e.type !== 'NOT_FOUND');
    if (fatal.length) throw new Error(`GraphQL: ${fatal.map((e) => e.message).join('; ')}`);
    chunk.forEach((s, j) => {
      const n = body.data?.[`r${j}`]?.stargazerCount;
      if (!Number.isInteger(n) || n < 0) return;
      const key = s.toLowerCase();
      stars[key] = n;
      const c = toUnix(body.data[`r${j}`].createdAt);
      const p = toUnix(body.data[`r${j}`].pushedAt);
      if (c) created[key] = c;
      if (p) pushed[key] = p;
    });
  }
  return { stars, created, pushed };
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const work = mkdtempSync(join(tmpdir(), 'gode-stars-'));
  try {
    const all = new Set();
    for (const repo of MARKETPLACES) {
      const found = fromMarketplace(repo, work);
      console.log(`${repo}: ${found.size} repositories`);
      for (const s of found) all.add(s);
    }
    const npm = await fromNpm();
    console.log(`npm pi-package: ${npm.size} repositories`);
    for (const s of npm) all.add(s);

    // Lower-case keys are the snapshot's keys (GitHub names are case-insensitive).
    const slugs = [...new Map([...all].map((s) => [s.toLowerCase(), s])).values()].sort();
    const { stars, created, pushed } = await fetchStars(slugs, token);
    const min = Math.floor(slugs.length / 2);
    // A mostly empty answer means something broke upstream; fail so the last good
    // snapshot stays published instead of replacing it with a hollow one.
    if (Object.keys(stars).length < Math.max(1, min)) {
      throw new Error(`only ${Object.keys(stars).length} of ${slugs.length} repositories resolved`);
    }
    mkdirSync('site', { recursive: true });
    const byKey = (m) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));
    const sorted = byKey(stars);
    writeFileSync('site/stars.json', JSON.stringify({ generatedAt: new Date().toISOString(), stars: sorted, created: byKey(created), pushed: byKey(pushed) }) + '\n');
    console.log(`wrote site/stars.json: ${Object.keys(sorted).length} of ${slugs.length} repositories`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
