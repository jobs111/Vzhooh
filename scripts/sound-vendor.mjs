// Copies Undertone (https://github.com/sparkyniner/undertone, MIT) into public/sound/ — the "Sound" mode of Vzhooh.
//
//   node scripts/sound-vendor.mjs                 latest version from GitHub
//   node scripts/sound-vendor.mjs --ref <commit>  a given commit, tag or branch
//   node scripts/sound-vendor.mjs --from <dir>    an existing local checkout
//
// The copy is pinned on purpose: Undertone runs on the same site as the chats, so a new version is
// taken deliberately (run this, test, commit), never automatically. Undertone's own files are copied
// as they are, with a few small, checked changes for Vzhooh:
//   1. app.js gets ROOM.stop(): a clean stop, so switching to network mode frees the microphone;
//   2. index.html loads vz-bridge.js (scripts/sound-bridge.js), the pause/resume bridge;
//   3. every page loads vz-ru.js (scripts/sound-ru.js) first: Russian on screen, following Vzhooh's language;
//   4. every page shows Vzhooh's name on top (vz.css = scripts/sound-skin.css); the author's credit and the
//      MIT license stay, as one small line at the bottom that links to LICENSE.txt;
//   5. sw.js is built the way Undertone's own build does it (file list inlined, versioned cache name).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'https://github.com/sparkyniner/undertone';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'sound');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

// ---------- get the source ----------
let src = opt('--from');
let tmp = '';
if (!src) {
  tmp = mkdtempSync(join(tmpdir(), 'undertone-'));
  src = join(tmp, 'undertone');
  const ref = opt('--ref');
  execFileSync('git', ['clone', '--quiet', ...(ref ? [] : ['--depth', '1']), REPO, src], { stdio: 'inherit' });
  if (ref) execFileSync('git', ['-C', src, 'checkout', '--quiet', ref], { stdio: 'inherit' });
}
const app = join(src, 'app');
let commit = '', date = '';
try {
  commit = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD']).toString().trim();
  date = execFileSync('git', ['-C', src, 'log', '-1', '--format=%cI']).toString().trim();
} catch { /* not a git checkout */ }

// ---------- the file list, read as data (Undertone's code is never executed here) ----------
const listText = readFileSync(join(app, 'site-files.js'), 'utf8');
const files = [...listText.matchAll(/^\s*'([^']+)',?\s*$/gm)].map(m => m[1]);
if (files.length < 10 || !files.includes('index.html') || !files.includes('app.js')) throw new Error('site-files.js: unexpected format');
for (const f of files) if (!/^\w[\w.-]*(\/\w[\w.-]*)*$/.test(f) || f.includes('..')) throw new Error('unexpected file name: ' + f);

// ---------- patches (each one must apply exactly once, so an upstream change cannot slip by unnoticed) ----------
function patch(text, name, anchor, insert, where = 'after') {
  const n = text.split(anchor).length - 1;
  if (n !== 1) throw new Error(`${name}: the patch anchor was found ${n} times — Undertone changed, update scripts/sound-vendor.mjs`);
  return text.replace(anchor, where === 'after' ? anchor + insert : insert + anchor);
}
const STOP = `
  // [Vzhooh] Clean stop, used when the page around this one switches to network mode:
  // frees the microphone and the speaker. Queued messages stay queued. Returns true if sound was on.
  ROOM.stop = () => {
    if (starting) { starting.then(() => ROOM.stop(), () => {}); return true; }
    if (!modem.started) return false;
    if (pair.on) endPair('Paused: sound mode was switched off.');
    stopTimers();
    modem.stop();
    document.body.classList.toggle('on', false);
    $('meter').style.width = '0%';
    $('state').hidden = false;
    for (const b of document.querySelectorAll('[data-start],#start')) b.disabled = false;
    $('start').lastChild.textContent = 'Turn on';
    renderAll();
    return true;
  };
`;
const RU = '<script src="vz-ru.js"></script>\n';
/** Like patch(), for a pattern (with the g flag) that must match exactly once. */
function swap(text, name, re, rep) {
  const n = (text.match(re) || []).length;
  if (n !== 1) throw new Error(`${name}: ${re} matched ${n} times — Undertone changed, update scripts/sound-vendor.mjs`);
  return text.replace(re, rep);
}
// Vzhooh's icon (public/icon.svg) and name instead of Undertone's wordmark and byline.
const ICON = '<svg viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#2f6bff"/><path d="M290 64 138 284h96l-26 164 166-236h-98z" fill="#fff"/></svg>';
const CREDIT = '<footer class="creator-footer vzcredit"><a href="LICENSE.txt" target="_blank" rel="noopener">Based on Undertone © sparkyniner (Sairaj Balaji) · MIT License</a></footer>';
function rebrand(name, t) {
  t = swap(t, name, /<a class="brand" href="([^"]*)" aria-label="Undertone feed"><img src="relay-wordmark\.svg"[^>]*><\/a>/g,
    (m, href) => `<a class="brand vzbrand" href="${href}" aria-label="Vzhooh">${ICON}<span>Vzhooh</span></a>`);
  t = swap(t, name, /\n[ \t]*<a class="byline"[\s\S]*?<\/a>/g, '');
  t = swap(t, name, /<footer class="creator-footer">[\s\S]*?<\/footer>/g, CREDIT);
  t = swap(t, name, /<title>[^<]*<\/title>/g, m => m.replace(/Undertone/g, 'Vzhooh'));
  return patch(t, name, '<link rel="stylesheet" href="creator.css">', '\n<link rel="stylesheet" href="vz.css">');
}
const page = (name, t) => rebrand(name, patch(t.replace('<html lang="en">', '<html lang="en" data-static>'), name, '<head>\n', RU));
const transform = {
  'app.js': t => patch(t, 'app.js', '  ROOM.started = () => modem.started;\n', STOP),
  'index.html': t => patch(page('index.html', t), 'index.html', '</body>', '<script src="vz-bridge.js"></script>\n', 'before'),
  'music.html': t => page('music.html', t),
  'range.html': t => page('range.html', t),
  'manifest.json': t => JSON.stringify({ ...JSON.parse(t), name: 'ВЖУХ-Х · Звук', short_name: 'ВЖУХ-Х' }, null, 2) + '\n',
};

// ---------- copy ----------
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const hash = createHash('sha256');
function write(name, data) {
  const target = join(out, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  hash.update(name).update(data);
}
for (const name of [...files, 'site-files.js']) {
  let data = readFileSync(join(app, name));
  if (name.endsWith('.html')) data = Buffer.from(data.toString().replace('<html lang="en">', '<html lang="en" data-static>'));
  if (transform[name]) data = Buffer.from(transform[name](readFileSync(join(app, name), 'utf8')));
  write(name, data);
}
write('vz-bridge.js', readFileSync(join(root, 'scripts', 'sound-bridge.js')));
write('vz-ru.js', readFileSync(join(root, 'scripts', 'sound-ru.js')));
write('vz.css', readFileSync(join(root, 'scripts', 'sound-skin.css')));
write('LICENSE.txt', readFileSync(join(src, 'LICENSE')));
if (existsSync(join(src, 'docs', 'THIRD_PARTY.md'))) write('THIRD_PARTY.txt', readFileSync(join(src, 'docs', 'THIRD_PARTY.md')));

// Service worker, built like Undertone's own GitHub Pages build: the file list is inlined (so a browser
// that still has an old site-files.js cannot mix versions) and the cache name carries a content hash.
const cached = [...files, 'vz-bridge.js', 'vz-ru.js', 'vz.css'];
let sw = readFileSync(join(app, 'sw.js'), 'utf8');
sw = patch(sw, 'sw.js', "importScripts('./site-files.js');", '', 'before').replace("importScripts('./site-files.js');", 'const SITE_FILES = ' + JSON.stringify(cached) + ';');
const revision = hash.update(sw).digest('hex').slice(0, 16);
if (!/const CACHE = PREFIX \+ '[^']+';/.test(sw)) throw new Error('sw.js: cache name not found — Undertone changed');
writeFileSync(join(out, 'sw.js'), sw.replace(/const CACHE = PREFIX \+ '[^']+';/, "const CACHE = PREFIX + 'vz-" + revision + "';"));

const version = (readFileSync(join(app, 'app.js'), 'utf8').match(/Undertone (v[\d.]+)/) || [])[1] || '';
writeFileSync(join(out, 'VZHOOH.json'), JSON.stringify({ upstream: REPO, version, commit, date, revision, files: cached.length, copied: new Date().toISOString() }, null, 2) + '\n');
if (tmp) rmSync(tmp, { recursive: true, force: true });
console.log(`Undertone ${version} (${commit.slice(0, 7) || 'local copy'}) → public/sound/ · ${cached.length} files · cache ${revision}`);
