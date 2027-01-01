// Puts the styles each page needs inside the page itself, so a visitor sees it without waiting for styles.css.
//
//   node scripts/critical-css.mjs <styles.css> <folder with the pages> <folder to write them to>
//
// scripts/vercel-build.sh runs it on Vercel's build machine only; the pages in site/ stay as they are written.
// For each page it keeps the rules for the tags, classes and ids written in that page: what it shows before any script
// runs. The whole stylesheet follows at the end of the page, just before the scripts. It no longer holds back the first
// view, and the scripts still wait for it, so what they add is never shown unstyled and the final look is the same.
import fs from 'node:fs';
import path from 'node:path';

const [cssFile, siteDir, outDir] = process.argv.slice(2);
if (!cssFile || !siteDir || !outDir) { console.error('usage: critical-css.mjs <styles.css> <pages folder> <output folder>'); process.exit(1); }

/** Index just after the string, comment or bracket group that starts at i; i + 1 for any other character. */
function skip(s, i) {
  const c = s[i];
  if (c === '\\') return i + 2;
  if (c === '"' || c === "'") { for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++; return i + 1; }
  if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); return end < 0 ? s.length : end + 2; }
  if (c === '(' || c === '[') { const close = c === '(' ? ')' : ']'; for (i++; i < s.length && s[i] !== close;) i = skip(s, i); return i + 1; }
  return i + 1;
}

/** [{ head, body }] of a stylesheet or of the inside of an @media block; body is null for statements such as @import. */
function parse(s) {
  const out = [];
  for (let i = 0, start = 0; i < s.length;) {
    if (s[i] === ';') { out.push({ head: s.slice(start, i).trim(), body: null }); start = ++i; continue; }
    if (s[i] !== '{') { i = skip(s, i); continue; }
    const open = i++;
    for (let depth = 1; depth && i < s.length;) {
      if (s[i] === '{') { depth++; i++; } else if (s[i] === '}') { depth--; i++; } else i = skip(s, i);
    }
    out.push({ head: s.slice(start, open).trim(), body: s.slice(open + 1, i - 1) });
    start = i;
  }
  return out;
}

function splitSelectors(s) {
  const out = []; let start = 0;
  for (let i = 0; i < s.length;) { if (s[i] === ',') { out.push(s.slice(start, i)); start = ++i; } else i = skip(s, i); }
  out.push(s.slice(start));
  return out;
}

/** What a page's markup uses: 'div', '.card', '#main'. */
function namesIn(page) {
  const names = new Set();
  for (const [, tag, attrs] of page.matchAll(/<([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    names.add(tag.toLowerCase());
    for (const c of attrs.match(/\sclass="([^"]*)"/i)?.[1].split(/\s+/) ?? []) names.add('.' + c);
    const id = attrs.match(/\sid="([^"]*)"/i)?.[1];
    if (id) names.add('#' + id);
  }
  return names;
}

function usable(selector, names) {
  // What :not(), :is(), :where() and :has() contain is not required, so it is not looked at. Nor are attributes.
  let plain = '';
  for (let i = 0; i < selector.length;) {
    const end = selector[i] === ':' ? i + /^::?[\w-]*/.exec(selector.slice(i))[0].length : skip(selector, i);
    if (!'([:'.includes(selector[i])) plain += selector.slice(i, end);
    i = end;
  }
  return [...plain.matchAll(/[.#]?(?:\\.|[\w-])+/g)].every(([n]) => n.includes('\\') || names.has(/^[.#]/.test(n) ? n : n.toLowerCase()));
}

function purge(rules, names) {
  let out = '';
  for (const { head, body } of rules) {
    if (body === null) { if (head) out += head + ';'; continue; }
    if (/^@(media|supports|layer|container)\b/i.test(head)) {
      if (/^@media\s+print\b/i.test(head)) continue;             // printing can wait for the whole stylesheet
      const inner = purge(parse(body), names);
      if (inner) out += `${head}{${inner}}`;
    } else if (head.startsWith('@')) out += `${head}{${body}}`;  // @font-face, @keyframes: sorted out below
    else {
      const keep = splitSelectors(head).filter(s => usable(s, names));
      if (keep.length) out += `${keep.join(',')}{${body}}`;
    }
  }
  return out;
}

/** Leaves out animations nothing in the kept rules uses. */
function dropUnusedKeyframes(css) {
  const rules = parse(css), isFrames = r => /^@(-\w+-)?keyframes\b/i.test(r.head);
  const rest = rules.filter(r => !isFrames(r)).map(r => r.body ?? '').join(' ');
  const words = new Set(rest.match(/[A-Za-z_][\w-]*/g));
  return rules.filter(r => !isFrames(r) || words.has(r.head.split(/\s+/).pop())).map(r => (r.body === null ? r.head + ';' : `${r.head}{${r.body}}`)).join('');
}

const css = fs.readFileSync(cssFile, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = parse(css);
const LINK = /<link rel="stylesheet" href="(\/?styles\.css[^"]*)">/;

fs.mkdirSync(outDir, { recursive: true });
for (const file of fs.readdirSync(siteDir).filter(f => f.endsWith('.html'))) {
  let page = fs.readFileSync(path.join(siteDir, file), 'utf8');
  const link = page.match(LINK);
  if (!link || page.includes('<style data-full=')) continue;      // no site stylesheet, or done already
  // Addresses inside the styles are relative to styles.css, at the top of the site; the page may be deeper.
  const own = dropUnusedKeyframes(purge(rules, namesIn(page)))
    .replace(/url\((["']?)(?![/#"']|data:|https?:)/g, 'url($1/');
  if (/<\/style/i.test(own)) throw new Error(`${file}: the styles can't be placed inside a page`);
  const full = link[1].replace(/^\/?/, '/');
  const body = page.indexOf('<body'), script = body < 0 ? -1 : page.indexOf('<script', body);
  if (script < 0) continue;
  page = page.slice(0, script) + `<link rel="stylesheet" href="${full}">\n` + page.slice(script);
  // Asked for as early as before, so it is there by the time the scripts are.
  page = page.replace(LINK, () => `<style data-full="${full}">${own}</style><link rel="preload" href="${full}" as="style">`);
  // A page that is always light already says so in its markup: it doesn't have to wait for the theme script.
  if (/<html[^>]*\sdata-lock-mode="light"[^>]*\sdata-mode="light"/.test(page)) page = page.replace(/<script src="(\/js\/theme\.js[^"]*)">/, '<script async src="$1">');
  fs.writeFileSync(path.join(outDir, file), page);
  console.log(`${file}: ${Math.round(own.length / 1024)} KB of ${Math.round(css.length / 1024)} KB styles inside the page`);
}
