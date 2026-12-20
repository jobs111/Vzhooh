// End-to-end test: two isolated browsers (host + guest) talking through a local relay.
const { chromium } = require('playwright');
const path = require('path'), fs = require('fs');
const { serve } = require('./serve.cjs');
const { broker } = require('./broker.cjs');

const DIST = path.join(__dirname, '..', 'dist');
const OUT = path.join(__dirname, 'out');
const WEB = 4173, MQ = 18830;
const URL0 = `http://127.0.0.1:${WEB}/`;
let failed = 0;
const ok = (name, cond, extra = '') => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (extra ? ' — ' + extra : '')); if (!cond) failed++; };
const only = process.argv[2];

async function ctx(browser, conf = {}, viewport = { width: 420, height: 800 }) {
  const c = await browser.newContext({ permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'], locale: 'ru-RU', viewport, acceptDownloads: true });
  const all = { brokers: process.env.REAL ? ['wss://public:public@public.cloud.shiftr.io'] : [`ws://127.0.0.1:${MQ}`], ice: [], lang: 'ru', debug: true, ...conf };
  await c.addInitScript(cfg => { for (const [k, v] of Object.entries(cfg)) if (localStorage.getItem('vz.' + k) == null) localStorage.setItem('vz.' + k, JSON.stringify(v)); }, all);
  const p = await c.newPage();
  p.on('pageerror', e => { console.log('   [pageerror]', e.message); failed++; });
  p.on('console', m => { if (m.type() === 'error' || process.env.VERBOSE) console.log('   [console.' + m.type() + ']', m.text().slice(0, 300)); });
  p.on('dialog', d => d.accept());
  return p;
}
const st = (p, id) => p.evaluate(i => { const r = i ? __vz.rooms.get(i) : [...__vz.rooms.values()][0]; return r ? { state: r.state, online: r.online, direct: r.direct, n: r.msgs.length, reject: r.reject, sas: r.sas, call: r.call.st, mode: r.rec.mode } : null; }, id);
const until = async (fn, ms = 15000, step = 150) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await new Promise(r => setTimeout(r, step)); } };

async function makeRoom(host, { secure = false } = {}) {
  await host.goto(URL0);
  await host.getByRole('button', { name: /Новый чат/ }).click();
  if (secure) await host.getByRole('button', { name: /Защищённый/ }).click();
  await host.getByRole('button', { name: 'Создать' }).click();
  await host.waitForSelector('#invite-url');
  return host.inputValue('#invite-url');
}
async function pair(browser, opts = {}) {
  const host = await ctx(browser, opts.hostConf, opts.vp), guest = await ctx(browser, opts.guestConf, opts.vp);
  const link = await makeRoom(host, opts);
  await guest.goto(link);
  const up = await until(async () => { const a = await st(host), b = await st(guest); return a && b && a.state === 'up' && b.state === 'up' && a.online && b.online; });
  return { host, guest, link, up };
}
const sendText = async (p, text) => { await p.fill('textarea', text); await p.keyboard.press('Enter'); };
const hasText = (p, text) => until(() => p.evaluate(x => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === x), text));

const jsQR = require('jsqr');
const sha = b => require('crypto').createHash('sha256').update(b).digest('hex');
const rndFile = (name, size) => { const d = require('crypto').randomBytes(size); fs.writeFileSync(path.join(OUT, name), d); return { file: path.join(OUT, name), hash: sha(d) }; };
/** Read the QR code drawn on a canvas the way a phone camera would. */
async function scanQr(page, selector) {
  const img = await page.evaluate(sel => { const c = document.querySelector(sel); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height); return { w: c.width, h: c.height, data: Array.from(d.data) }; }, selector);
  const r = jsQR(Uint8ClampedArray.from(img.data), img.w, img.h);
  return r && r.data;
}
const hashOf = (p, name, ms = 40000) => until(() => p.evaluate(async n => {
  const all = [...__vz.rooms.values()].flatMap(r => [...r.xfer.inc.values()]);
  const i = all.find(x => x.name === n);
  if (!i || i.state !== 'done') return null;
  const h = await crypto.subtle.digest('SHA-256', await i.blob.arrayBuffer());
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}, name), ms, 300);
const stOf = (p, filter) => p.evaluate(f => [...__vz.rooms.values()].filter(r => !f || (f === 'lobby' ? r.rec.lid : true)).map(r => ({ id: r.rec.id, state: r.state, online: r.online, direct: r.direct, n: r.msgs.length, reject: r.reject, lid: r.rec.lid, share: r.rec.share })), filter);

const tests = {
  async basic(browser) {
    const { host, guest, link, up } = await pair(browser);
    ok('session established', !!up);
    ok('invite link is short', link.length < 120, link.replace(/#.*/, '#…') + ' (' + link.length + ')');
    const direct = await until(async () => (await st(host)).direct && (await st(guest)).direct, 12000);
    ok('direct P2P link', !!direct);
    const a = await st(host), b = await st(guest);
    ok('safety codes match', a.sas && a.sas === b.sas, a.sas);
    await sendText(host, 'привет от хоста');
    ok('guest receives text', !!(await hasText(guest, 'привет от хоста')));
    await sendText(guest, 'ответ гостя https://example.com/x');
    ok('host receives text', !!(await hasText(host, 'ответ гостя https://example.com/x')));
    ok('delivery tick', !!(await until(() => host.evaluate(() => [...document.querySelectorAll('.msg.me .meta')].some(e => e.textContent.includes('✓'))))));
    ok('invite secret removed from URL', !(await guest.url()).includes('#j='));
    // file transfer P2P (5 MB) with integrity check
    const big = path.join(OUT, 'big.bin');
    const data = require('crypto').randomBytes(5 * 1024 * 1024); fs.writeFileSync(big, data);
    await host.setInputFiles('input[type=file]', big);
    const got = await until(() => guest.evaluate(async () => {
      const r = [...__vz.rooms.values()][0]; const i = [...r.xfer.inc.values()].find(x => x.name === 'big.bin');
      if (!i || i.state !== 'done') return null;
      const h = await crypto.subtle.digest('SHA-256', await i.blob.arrayBuffer());
      return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
    }), 30000);
    ok('5 MB file arrives intact', got === require('crypto').createHash('sha256').update(data).digest('hex'));
    // image shows inline
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(OUT, 'dot.png'), png);
    await guest.setInputFiles('input[type=file]', path.join(OUT, 'dot.png'));
    ok('image shown inline on host', !!(await until(() => host.evaluate(() => !!document.querySelector('.msg:not(.me) img.media')))));
    // voice message
    await host.click('button[title="Голосовое"]');
    await host.waitForTimeout(1500);
    await host.click('#rec-send');
    ok('voice message plays on guest', !!(await until(() => guest.evaluate(() => !!document.querySelector('.msg:not(.me) audio')))));
    await host.screenshot({ path: path.join(OUT, 'chat-host.png') });
    await guest.screenshot({ path: path.join(OUT, 'chat-guest.png') });
    // reload guest → resume (fast mode keeps history)
    await guest.reload();
    const again = await until(async () => { const b = await st(guest); return b && b.state === 'up' && b.online && b.direct; }, 20000);
    ok('guest resumes after reload', !!again);
    ok('history kept after reload', (await st(guest)).n >= 4);
    await sendText(guest, 'после перезагрузки');
    ok('messages flow after resume', !!(await hasText(host, 'после перезагрузки')));
    // second device cannot reuse the one-time invite
    const thief = await ctx(browser);
    await thief.goto(link);
    const rej = await until(async () => (await st(thief))?.reject, 10000);
    ok('one-time invite rejected for another device', rej === 'used', String(rej));
    // wipe
    await host.click('#menu-btn');
    await host.getByRole('button', { name: /Удалить всё у обоих/ }).click();
    ok('wipe removes room on both sides', !!(await until(async () => !(await st(host)) && !(await st(guest)), 8000)));
  },
  async multi(browser) {
    // one host, two rooms with two guests at once; host reload must resume both
    const host = await ctx(browser), g1 = await ctx(browser), g2 = await ctx(browser);
    const l1 = await makeRoom(host); const l2 = await makeRoom(host);
    await g1.goto(l1); await g2.goto(l2);
    const both = () => host.evaluate(() => [...__vz.rooms.values()].every(r => r.state === 'up' && r.online) && __vz.rooms.size === 2);
    ok('two rooms up at once', !!(await until(both)));
    await sendText(g1, 'от первого');
    ok('unread badge for background room', !!(await until(() => host.evaluate(() => [...__vz.rooms.values()].some(r => r.rec.unread === 1)))));
    await host.reload();
    const resumed = await until(both, 20000);
    ok('host reload resumes both rooms', !!resumed, resumed ? '' : JSON.stringify(await host.evaluate(() => [...__vz.rooms.values()].map(r => ({ st: r.state, on: r.online, d: r.direct, dead: r.rec.dead, tmp: r.rec.tmp, role: r.rec.role })))) + ' g1=' + JSON.stringify(await st(g1)) + ' g2=' + JSON.stringify(await st(g2)));
    await sendText(g2, 'после перезапуска хоста');
    ok('guest → host after host reload', !!(await hasText(host, 'после перезапуска хоста')));
    await host.goto(URL0);
    await host.screenshot({ path: path.join(OUT, 'home-host.png') });
    // XSS probe: hostile file name and type must stay inert
    await g2.evaluate(() => { const r = [...__vz.rooms.values()][0]; r.sendFile(new Blob(['<script>window.__pwn=1</script><svg onload="window.__pwn=1">'], { type: 'text/html' }), '<img src=x onerror=window.__pwn=1>.html'); r.sendText('<img src=x onerror=window.__pwn=1>'); });
    await host.click('.room:not(.fav) >> nth=0');
    const types = await until(() => host.evaluate(() => { const t = [...__vz.rooms.values()].flatMap(r => [...r.xfer.inc.values()]).filter(i => i.state === 'done').map(i => i.blob.type); return t.length ? t : null; }), 12000);
    ok('hostile file is stored as an opaque download', !!types && types.every(x => x === 'application/octet-stream'), JSON.stringify(types));
    ok('hostile text shown as plain text', !!(await hasText(host, '<img src=x onerror=window.__pwn=1>')));
    await host.waitForTimeout(500);
    ok('no script executed', !(await host.evaluate(() => !!window.__pwn)) && await host.evaluate(() => !document.querySelector('.msgs img[src=x]')));
  },
  async scroll(browser) {
    const vp = { width: 360, height: 640 };
    const { host, guest, up } = await pair(browser, { vp });
    ok('session (phone screen 360×640)', !!up);
    await host.evaluate(() => { const r = [...__vz.rooms.values()][0]; for (let i = 0; i < 70; i++) r.sendText('сообщение номер ' + i + ' ' + 'текст '.repeat(i % 7)); });
    ok('70 messages arrive', !!(await until(async () => (await st(guest)).n >= 70, 20000)));
    await guest.waitForTimeout(400);
    const g = await guest.evaluate(() => { const l = document.getElementById('msgs'), c = document.querySelector('.composer').getBoundingClientRect(); return { sh: l.scrollHeight, ch: l.clientHeight, top: l.scrollTop, comp: c.bottom, doc: document.scrollingElement.scrollHeight, ih: innerHeight }; });
    ok('message list is a real scroll area', g.sh > g.ch + 500 && g.ch > 250, JSON.stringify(g));
    ok('opens at the newest message', g.top + g.ch >= g.sh - 4);
    ok('composer stays on screen', g.comp <= vp.height + 1);
    ok('page itself does not scroll (no double scroll)', g.doc <= g.ih + 1);
    await guest.mouse.move(180, 300);
    await guest.mouse.wheel(0, -2500);
    await guest.waitForTimeout(400);
    const top2 = await guest.evaluate(() => document.getElementById('msgs').scrollTop);
    ok('wheel/swipe scrolls the list up', top2 < g.top - 1500, g.top + ' → ' + top2);
    await host.evaluate(() => [...__vz.rooms.values()][0].sendText('новое внизу'));
    await guest.waitForTimeout(800);
    ok('reading history is not interrupted by a new message', Math.abs((await guest.evaluate(() => document.getElementById('msgs').scrollTop)) - top2) < 5);
    // home with many chats
    await host.evaluate(async () => { for (let i = 0; i < 25; i++) await __vz.createRoom({ name: 'Чат ' + i, secure: false, life: 3600e3, invTtl: 3600e3 }); });
    const saved = await until(() => host.evaluate(() => new Promise(r => { const q = indexedDB.open('vzhooh'); q.onsuccess = () => { const c = q.result.transaction('rooms').objectStore('rooms').count(); c.onsuccess = () => r(c.result >= 26); }; })), 8000);
    ok('26 chats saved on the device', !!saved);
    await host.goto(URL0);
    await host.waitForTimeout(500);
    await until(() => host.evaluate(() => document.querySelectorAll('.rooms .room').length >= 26), 8000);
    const hm = await host.evaluate(() => { const b = document.querySelector('.body'); return { sh: b.scrollHeight, ch: b.clientHeight, rooms: document.querySelectorAll('.rooms .room').length, all: __vz.visibleRooms.length }; });
    ok('home screen list scrolls', hm.sh > hm.ch + 300, JSON.stringify(hm));
    await host.mouse.move(180, 400);
    await host.mouse.wheel(0, 20000);
    await host.waitForTimeout(400);
    ok('bottom of home reachable', await host.evaluate(() => { const f = document.querySelector('.foot').getBoundingClientRect(); return f.bottom <= innerHeight + 1 && f.top >= 0; }));
    // settings: the last button must be reachable
    await host.goto(URL0 + '#set');
    await host.mouse.move(180, 400);
    await host.mouse.wheel(0, 20000);
    await host.waitForTimeout(400);
    ok('bottom of settings reachable', await host.evaluate(() => { const f = document.querySelector('.foot').getBoundingClientRect(); return f.bottom <= innerHeight + 1; }));
    // a fresh chat with the invite panel open on a small screen
    await host.goto(URL0 + '#new');
    await host.getByRole('button', { name: 'Создать' }).click();
    await host.waitForSelector('#invite-url');
    const pv = await host.evaluate(() => ({ comp: document.querySelector('.composer').getBoundingClientRect().bottom, panel: document.querySelector('.panel').getBoundingClientRect().height }));
    ok('invite panel fits and composer visible', pv.comp <= vp.height + 1 && pv.panel > 150, JSON.stringify(pv));
    await guest.screenshot({ path: path.join(OUT, 'phone-chat.png') });
    await host.screenshot({ path: path.join(OUT, 'phone-invite.png') });
  },
  async qr(browser) {
    const p = await ctx(browser);
    await p.goto(URL0);
    await p.click('#act-qr');
    await p.fill('#qr-input', 'https://vk.com/vzhooh_test?x=1&y=привет');
    await p.waitForSelector('canvas.qr');
    await p.waitForTimeout(300);
    ok('QR from a link scans back to the same text', (await scanQr(p, 'canvas.qr')) === 'https://vk.com/vzhooh_test?x=1&y=привет');
    const dl = p.waitForEvent('download');
    await p.getByRole('button', { name: /Скачать PNG/ }).click();
    const d = await dl;
    const png = await fs.promises.readFile(await d.path());
    ok('PNG download works', d.suggestedFilename() === 'qr.png' && png.slice(1, 4).toString() === 'PNG' && png.length > 2000, png.length + ' B');
    await p.getByRole('button', { name: /На весь экран/ }).click();
    ok('full-screen QR opens', await p.locator('.qrfull canvas').count() === 1);
    await p.click('.qrfull');
    ok('full-screen QR closes on tap', await p.locator('.qrfull').count() === 0);
    await p.reload();
    ok('last text remembered', (await p.inputValue('#qr-input')).startsWith('https://vk.com/'));
    // invite QR codes must scan to the invite link
    const link = await makeRoom(p);
    ok('invite QR scans to the invite link', (await scanQr(p, '.panel canvas.qr')) === link);
  },
  async qrtext(browser) {
    const p = await ctx(browser), reader = await ctx(browser);
    await p.goto(URL0 + '#qr');
    const scanAll = async () => { const n = await p.locator('.qrcard canvas').count(); const out = []; for (let i = 0; i < n; i++) out.push(await scanQr(p, `.qrcard:nth-child(${i + 1}) canvas`)); return out; };
    // 1. short text → one code → opens as a page with the same text
    const short = 'Встреча в 18:30 у входа.\nПароль от Wi‑Fi: «Кот_2026» 🙂';
    await p.fill('#qr-input', short);
    await p.waitForSelector('.qrcard canvas'); await p.waitForTimeout(400);
    let codes = await scanAll();
    ok('short text: one code that scans', codes.length === 1 && !!codes[0] && codes[0].includes('#t='));
    await reader.goto(codes[0]);
    ok('scanned code opens the exact text in the browser', (await reader.textContent('#tv-text')) === short);
    const dl = reader.waitForEvent('download'); await reader.click('#tv-save');
    ok('text can be saved as .txt', (await fs.promises.readFile(await (await dl).path(), 'utf8')) === short);
    // 2. long text → numbered series; scanning in a shuffled order assembles it
    let long = ''; for (let i = 0; i < 260; i++) long += `Строка ${i}: ${require('crypto').randomBytes(9).toString('base64')} — проверка длинного текста, ёЁ, «кавычки», emoji 🚀.\n`;
    long = long.trim();
    await p.fill('#qr-input', long);
    await until(async () => (await p.locator('.qrcard canvas').count()) > 3, 8000); await p.waitForTimeout(500);
    codes = await scanAll();
    ok('long text (' + long.length + ' chars) → series of codes, every one scans', codes.length > 3 && codes.every(c => c && c.includes('#t=')), codes.length + ' codes');
    const order = codes.map((c, i) => i).sort(() => Math.random() - 0.5);
    for (let k = 0; k < order.length; k++) {
      await reader.goto(codes[order[k]]); await reader.reload(); await reader.waitForSelector('#tv-wait, #tv-text');
      if (k < order.length - 1 && k === 0) ok('partial series shows progress', (await reader.textContent('#tv-wait')).includes('1 из ' + codes.length));
    }
    ok('series assembles into the exact long text', (await reader.textContent('#tv-text')) === long);
    // 3. plain mode: the code holds the text itself
    await p.click('#qr-plain'); await p.fill('#qr-input', 'просто текст ✓'); await p.waitForTimeout(500);
    ok('plain mode: code holds the text itself', (await scanAll())[0] === 'просто текст ✓');
    // 4. a bare link is always encoded as is
    await p.click('#qr-link'); await p.fill('#qr-input', 'https://vk.com/id1?x=я'); await p.waitForTimeout(500);
    ok('bare link is encoded as is (opens directly)', (await scanAll())[0] === 'https://vk.com/id1?x=я');
    // 5. without the internet
    await p.context().setOffline(true);
    await p.fill('#qr-input', 'офлайн-текст ' + 'я'.repeat(900)); await p.waitForTimeout(700);
    codes = await scanAll();
    ok('codes are generated without the internet', codes.length >= 1 && codes.every(Boolean));
    await p.context().setOffline(false);
    await p.screenshot({ path: path.join(OUT, 'qrtext.png') });
  },
  async lobby(browser) {
    const host = await ctx(browser);
    await host.goto(URL0);
    await host.click('#act-chat');
    await host.click('#who-many');
    await host.getByRole('button', { name: 'Создать' }).click();
    await host.waitForSelector('#lobby-url');
    const link = await host.inputValue('#lobby-url');
    ok('one QR for many devices created', link.includes('#j='));
    ok('lobby QR scans to its link', (await scanQr(host, '.invite canvas.qr')) === link);
    const gs = [];
    for (let i = 0; i < 3; i++) { const g = await ctx(browser); await g.goto(link); gs.push(g); }
    const allUp = await until(async () => { for (const g of gs) { const s = await st(g); if (!s || s.state !== 'up' || !s.online) return false; } return true; }, 25000);
    ok('3 devices connected with one QR', !!allUp);
    ok('owner has 3 separate chats', (await stOf(host, 'lobby')).length === 3);
    for (let i = 0; i < 3; i++) await sendText(gs[i], 'я устройство ' + i);
    const sep = await until(async () => {
      const rows = await host.evaluate(() => [...__vz.rooms.values()].filter(r => r.rec.lid).map(r => r.msgs.filter(m => !m.mine).map(m => m.text)));
      return rows.length === 3 && rows.every(x => x.length === 1) && new Set(rows.map(x => x[0])).size === 3;
    }, 15000);
    ok('each device talks only in its own chat', !!sep);
    await host.waitForSelector('.rooms .room');
    ok('lobby screen lists the devices', await host.locator('.rooms .room').count() === 3);
    await gs[0].reload();
    await until(async () => (await st(gs[0]))?.state === 'up', 15000);
    await gs[0].goto(link);
    await gs[0].waitForTimeout(2500);
    ok('reopening the link returns to the same chat (no duplicate)', (await stOf(gs[0])).length === 1 && (await stOf(host, 'lobby')).length === 3);
    // reply from the owner reaches only that device
    await host.evaluate(() => { const r = [...__vz.rooms.values()].find(r => r.rec.lid && r.msgs.some(m => m.text === 'я устройство 1')); r.sendText('ответ второму'); });
    ok('owner reply reaches the right device', !!(await hasText(gs[1], 'ответ второму')));
    await gs[2].waitForTimeout(800);
    ok('…and not the others', !(await gs[2].evaluate(() => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === 'ответ второму'))));
    // expired lobby refuses new devices
    await host.evaluate(() => { const l = [...__vz.lobbies.values()][0]; l.rec.invExp = Date.now() - 1000; });
    const late = await ctx(browser);
    await late.goto(link.replace(/#j=.*/, '') + '#j=' + link.split('#j=')[1]);
    const rej = await until(async () => (await st(late))?.reject, 15000);
    ok('expired shared invite refuses new devices', rej === 'exp', String(rej));
  },
  async share(browser) {
    const host = await ctx(browser);
    await host.goto(URL0);
    await host.click('#act-share');
    const big = rndFile('presentation.pdf', 3 * 1024 * 1024), small = rndFile('notes.txt', 2500);
    await host.setInputFiles('#share-files', [big.file, small.file]);
    await host.fill('textarea', 'Материалы встречи https://example.com/agenda');
    await host.click('#share-create');
    await host.waitForSelector('#lobby-url');
    const link = await host.inputValue('#lobby-url');
    const a = await ctx(browser), b = await ctx(browser, { nop2p: true });
    await Promise.all([a.goto(link), b.goto(link)]);
    ok('guest A downloads the 3 MB file intact', (await hashOf(a, 'presentation.pdf')) === big.hash);
    ok('guest A downloads the small file intact', (await hashOf(a, 'notes.txt')) === small.hash);
    ok('guest A sees the caption with a link', !!(await until(() => a.evaluate(() => !!document.querySelector('.notes a[href="https://example.com/agenda"]')))));
    ok('relay-only guest B gets the small file', (await hashOf(b, 'notes.txt')) === small.hash);
    ok('relay-only guest B gets the 3 MB file through the relay', (await hashOf(b, 'presentation.pdf')) === big.hash);
    ok('download counter on the owner side', !!(await until(() => host.evaluate(() => [...__vz.lobbies.values()][0].rec.dl >= 3), 10000)));
    await a.screenshot({ path: path.join(OUT, 'share-guest.png') });
    await host.screenshot({ path: path.join(OUT, 'share-host.png') });
    ok('A has a working save button', await a.locator('a.btn[download="presentation.pdf"]').count() === 1);
    ok('guest sees the share name', !!(await until(() => a.evaluate(() => document.querySelector('.bar .ttl').textContent.includes('presentation.pdf')))));
    await a.reload();
    ok('reloaded download page reconnects to the share', (await hashOf(a, 'presentation.pdf')) === big.hash);
    // owner restarts the app: the share survives and keeps serving
    await host.reload();
    await host.waitForTimeout(1500);
    const c = await ctx(browser);
    await c.goto(link);
    ok('after owner restart a new guest still gets the file', (await hashOf(c, 'presentation.pdf')) === big.hash);
    ok('no duplicated files after the owner restart', (await a.evaluate(() => document.querySelectorAll('.fcard').length)) === 2);
    await host.goto(URL0 + '#l=' + (await host.evaluate(() => [...__vz.lobbies.keys()][0])));
    await host.click('#lobby-del');
    ok('share deleted with its rooms', !!(await until(() => host.evaluate(() => __vz.lobbies.size === 0 && ![...__vz.rooms.values()].some(r => r.rec.share)), 8000)));
  },
  async callroom(browser) {
    const host = await ctx(browser), guest = await ctx(browser);
    await host.goto(URL0);
    await host.click('#act-call');
    await host.click('#call-video');
    await host.waitForSelector('#invite-url');
    ok('call room shows its invite', (await host.textContent('.panel')).includes('Комната для звонка'));
    await host.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d');
        setInterval(() => { g.fillStyle = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); g.fillRect(0, 0, 640, 360); }, 80);
        return c.captureStream(15);
      };
    });
    await guest.goto(await host.inputValue('#invite-url'));
    ok('guest gets rung automatically', !!(await until(async () => (await st(guest))?.call === 'in', 20000)));
    await guest.click('#call-accept-video');
    ok('call is on', !!(await until(async () => (await st(host)).call === 'on' && (await st(guest)).call === 'on', 10000)));
    const frames = p => p.evaluate(async () => { const r = [...__vz.rooms.values()][0]; let v = 0, a = 0; (await r.rtc.pc.getStats()).forEach(x => { if (x.type === 'inbound-rtp') { if (x.kind === 'video') v = x.framesDecoded || 0; if (x.kind === 'audio') a = x.packetsReceived || 0; } }); return { v, a }; });
    ok('audio + video both ways', !!(await until(async () => { const x = await frames(host), y = await frames(guest); return x.v > 5 && y.v > 5 && x.a > 20 && y.a > 20; }, 15000, 500)));
    await host.click('#call-screen');
    ok('screen sharing starts', !!(await until(() => host.evaluate(() => [...__vz.rooms.values()][0].call.scr), 8000)));
    const v0 = (await frames(guest)).v;
    ok('guest receives the shared screen', !!(await until(async () => (await frames(guest)).v > v0 + 15, 10000, 500)));
    await host.click('#call-screen');
    ok('screen sharing stops (back to camera)', !!(await until(() => host.evaluate(() => { const r = [...__vz.rooms.values()][0]; return !r.call.scr && r.rtc.local.getVideoTracks().length === 1; }), 8000)));
    await host.click('#call-end');
    ok('call ends; no automatic re-dial', !!(await until(async () => (await st(guest)).call === 'idle', 8000)) && (await host.evaluate(() => [...__vz.rooms.values()][0].rec.called)));
  },
  async extras(browser) {
    const { host, guest, up } = await pair(browser);
    ok('session', !!up);
    await sendText(host, 'удали меня');
    await sendText(host, 'останусь');
    ok('messages arrive', !!(await hasText(guest, 'останусь')));
    await host.locator('.msg.me .txt', { hasText: 'удали меня' }).click();
    await host.getByRole('button', { name: /Удалить у всех/ }).click();
    const gone = await until(async () => !(await guest.evaluate(() => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === 'удали меня'))) && !(await host.evaluate(() => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === 'удали меня'))), 8000);
    ok('"delete for everyone" removes it on both sides', !!gone);
    ok('other messages stay', !!(await hasText(guest, 'останусь')));
    await guest.locator('.msg .txt', { hasText: 'останусь' }).click();
    await guest.getByRole('button', { name: /Копировать/ }).click();
    ok('copy text works', (await guest.evaluate(() => navigator.clipboard.readText())) === 'останусь');
  },
  async reconnect(browser, env) {
    const { host, guest, up } = await pair(browser, { hostConf: { nop2p: true }, guestConf: { nop2p: true } });
    ok('session via relay', !!up);
    await env.mq.close();
    ok('outage shown: "reconnecting"', !!(await until(() => host.evaluate(() => { const n = document.querySelector('.netbar'); return n && !n.hidden && n.textContent.includes('переподключаюсь'); }), 12000)));
    ok('chat status says reconnecting', !!(await until(async () => (await host.textContent('.bar .sub')).includes('переподключ'), 4000)));
    await sendText(host, 'написано без связи');
    env.mq = await broker(MQ);
    const btn = host.getByRole('button', { name: 'Переподключить сейчас' });
    if (await btn.isVisible()) await btn.click({ timeout: 3000 }).catch(() => {});   // it may already have reconnected by itself
    await guest.evaluate(() => __vz.kick());
    ok('connection restored automatically', !!(await until(async () => { const a = await st(host), b = await st(guest); return a.online && b.online && a.state === 'up'; }, 30000)));
    ok('message written offline is delivered', !!(await hasText(guest, 'написано без связи')));
    ok('banner disappears', !!(await until(() => host.evaluate(() => document.querySelector('.netbar').hidden), 6000)));
  },
  async group(browser) {
    const host = await ctx(browser);
    await host.goto(URL0);
    await host.click('#act-chat'); await host.click('#who-group');
    await host.fill('input[type=text]', 'Штаб');
    await host.getByRole('button', { name: 'Создать' }).click();
    await host.waitForSelector('#invite-url');
    const link = await host.inputValue('#invite-url');
    const gs = [];
    for (let i = 0; i < 3; i++) { const g = await ctx(browser); await g.goto(link); gs.push(g); }
    const upAll = list => until(async () => { for (const g of list) { const x = await st(g); if (!x || x.state !== 'up' || !x.online) return false; } return true; }, 25000);
    ok('3 members joined the group by one QR', !!(await upAll(gs)));
    ok('owner sees one group chat, member links hidden', await host.evaluate(() => __vz.visibleRooms.length === 1 && __vz.visibleRooms[0].members.all === 3));
    ok('member sees the group name', !!(await until(() => gs[0].evaluate(() => document.querySelector('.bar .ttl').textContent.includes('Штаб')))));
    await sendText(host, 'всем привет');
    for (const g of gs) ok('member receives owner message', !!(await hasText(g, 'всем привет')));
    ok('sender label shown', await gs[0].evaluate(() => [...document.querySelectorAll('.msg .from')].some(e => e.textContent === 'Админ')));
    await gs[0].evaluate(() => { localStorage.setItem('vz.nick', '"Оля"'); [...__vz.rooms.values()][0].sendNick(); });
    await gs[0].waitForTimeout(700);
    await sendText(gs[0], 'я первый');
    ok('owner sees member message', !!(await hasText(host, 'я первый')));
    ok('other members see it with the name', !!(await hasText(gs[1], 'я первый')) && !!(await hasText(gs[2], 'я первый')) && await gs[1].evaluate(() => [...document.querySelectorAll('.msg .from')].some(e => e.textContent === 'Оля')));
    await gs[0].waitForTimeout(800);
    ok('sender does not get an echo', await gs[0].evaluate(() => [...document.querySelectorAll('.msg .txt')].filter(e => e.textContent === 'я первый').length === 1));
    const f1 = rndFile('from-member.bin', 300 * 1024);
    await gs[1].setInputFiles('input[type=file]', f1.file);
    ok('member file reaches another member intact', (await hashOf(gs[2], 'from-member.bin')) === f1.hash);
    ok('…and the owner', (await hashOf(host, 'from-member.bin')) === f1.hash);
    const f2 = rndFile('from-owner.bin', 3 * 1024 * 1024);
    await host.setInputFiles('input[type=file]', f2.file);
    ok('3 MB file from the owner reaches members (direct link on demand)', (await hashOf(gs[0], 'from-owner.bin')) === f2.hash && (await hashOf(gs[2], 'from-owner.bin')) === f2.hash);
    const late = await ctx(browser); await late.goto(link);
    ok('late joiner gets the history', !!(await hasText(late, 'всем привет')) && !!(await hasText(late, 'я первый')));
    await gs[2].reload();
    ok('member returns after reload with history', !!(await upAll([gs[2]])) && !!(await hasText(gs[2], 'я первый')));
    await host.reload();
    ok('group survives owner restart', !!(await until(() => host.evaluate(() => { const h = __vz.visibleRooms[0]; return h && h.rec.hub && h.members.on === 4; }), 25000)));
    await sendText(late, 'после перезапуска');
    ok('messages flow after owner restart', !!(await hasText(host, 'после перезапуска')) && !!(await hasText(gs[1], 'после перезапуска')));
    await host.screenshot({ path: path.join(OUT, 'group-host.png') });
    await host.click('#menu-btn');
    await host.getByRole('button', { name: /Удалить группу у всех/ }).click();
    ok('deleting the group removes it for members', !!(await until(async () => !(await st(gs[1])) && !(await st(late)) && await host.evaluate(() => __vz.rooms.size === 0 || [...__vz.rooms.values()].every(r => r.rec.fav)), 10000)));
  },
  async fav(browser) {
    const p = await ctx(browser);
    await p.goto(URL0);
    await p.click('#fav-row');
    await sendText(p, 'заметка на память');
    const f = rndFile('doc.pdf', 200000);
    await p.setInputFiles('input[type=file]', f.file);
    ok('note and file saved', !!(await hasText(p, 'заметка на память')));
    await p.reload();
    ok('favourites survive reload', !!(await hasText(p, 'заметка на память')) && !!(await until(() => p.evaluate(() => !!document.querySelector('.msg .fname')))));
    await p.locator('.msg .txt', { hasText: 'заметка на память' }).click();
    await p.getByRole('button', { name: /Хранить 24 часа/ }).click();
    ok('per-item keep time set', await p.evaluate(() => { const m = __vz.rooms.get('fav').msgs.find(x => x.text); return m.del > Date.now() + 23 * 3600e3; }));
    await p.evaluate(() => { __vz.rooms.get('fav').msgs.find(x => x.text).del = Date.now() - 1; });
    ok('expired item disappears, the rest stays', !!(await until(() => p.evaluate(() => { const r = __vz.rooms.get('fav'); return r.msgs.length === 1 && !!r.msgs[0].file; }), 5000)));
  },
  async intro(browser) {
    const host = await ctx(browser), a = await ctx(browser), b = await ctx(browser);
    const l1 = await makeRoom(host); await a.goto(l1);
    const l2 = await makeRoom(host); await b.goto(l2);
    ok('two friends connected to the owner', !!(await until(() => host.evaluate(() => [...__vz.rooms.values()].filter(r => r.state === 'up' && r.online).length === 2))));
    await host.goto(URL0); await host.click('#home-menu'); await host.getByRole('button', { name: /Соединения/ }).click();
    const kp = await until(async () => { const x = (await host.textContent('.kpis')).replace(/\s/g, ''); return x.startsWith('2соединений2всети') ? x : null; }, 15000);
    ok('connections panel counts', !!kp, String(kp));
    await host.click('#intro-do');
    const both = await until(async () => (await a.evaluate(() => __vz.rooms.size)) === 2 && (await b.evaluate(() => __vz.rooms.size)) === 2, 10000);
    ok('both friends got a new chat', !!both);
    const peerUp = p => until(() => p.evaluate(() => { const r = [...__vz.rooms.values()].find(x => x.rec.intro); return r && r.state === 'up' && r.online; }), 20000);
    ok('friends are connected to each other', !!(await peerUp(a)) && !!(await peerUp(b)));
    await a.evaluate(() => [...__vz.rooms.values()].find(x => x.rec.intro).sendText('привет напрямую'));
    ok('friend-to-friend message arrives', !!(await until(() => b.evaluate(() => [...__vz.rooms.values()].find(x => x.rec.intro).msgs.some(m => m.text === 'привет напрямую')))));
    ok('owner cannot see their conversation', await host.evaluate(() => ![...__vz.rooms.values()].some(r => r.msgs.some(m => m.text === 'привет напрямую'))));
    ok('friends did not become admins of each other (no extra rooms on owner)', await host.evaluate(() => __vz.rooms.size === 2 || [...__vz.rooms.values()].filter(r => !r.local).length === 2));
    await host.getByRole('button', { name: 'Разорвать' }).last().click();
    ok('owner can end the introduction', !!(await until(async () => (await a.evaluate(() => __vz.rooms.size)) === 1 && (await b.evaluate(() => __vz.rooms.size)) === 1, 10000)));
    await host.goto(URL0 + '#stat');
    ok('statistics screen shows counters', !!(await until(() => host.evaluate(() => document.querySelectorAll('.srow').length > 8 && /[1-9]/.test(document.querySelector('.srow:nth-child(2)').textContent)))));
  },
  async compress(browser) {
    const { host, guest, up } = await pair(browser);
    ok('session', !!up);
    await until(async () => (await st(host)).direct, 12000);
    // a big noisy photo
    const orig = await host.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d');
      const d = g.createImageData(2400, 1800); for (let i = 0; i < d.data.length; i += 4) { const v = (i / 4 % 2400) / 10 + Math.random() * 60; d.data[i] = v; d.data[i + 1] = 255 - v; d.data[i + 2] = Math.random() * 255; d.data[i + 3] = 255; }
      g.putImageData(d, 0, 0);
      const b = await new Promise(r => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([b], 'photo.png', { type: 'image/png' }));
      const inp = document.querySelector('.composer input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
      return b.size;
    });
    await host.waitForSelector('#c-sheet');
    ok('send sheet: original is preselected', await host.evaluate(() => document.querySelector('#c-0').classList.contains('sel')));
    await host.click('#c-2'); await host.click('#c-send');
    const img = await until(() => guest.evaluate(() => { const i = [...[...__vz.rooms.values()][0].xfer.inc.values()].find(x => x.name === 'photo.jpg' && x.state === 'done'); const el = document.querySelector('.msg:not(.me) img.media'); return i && el && el.naturalWidth ? { size: i.size, w: el.naturalWidth, type: i.blob.type } : null; }), 20000);
    ok('photo compressed (medium): smaller, 1600 px, shows on the other side', !!img && img.size < orig / 3 && img.w === 1600 && img.type === 'image/jpeg', img ? `${orig} → ${img.size} B` : '');
    // a short generated video
    const vorig = await host.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d');
      let n = 0; const iv = setInterval(() => { for (let k = 0; k < 400; k++) { g.fillStyle = `hsl(${Math.random() * 360},80%,50%)`; g.fillRect(Math.random() * 1280, Math.random() * 720, 60, 60); } g.fillStyle = '#fff'; g.fillText(String(n++), 20, 20); }, 33);
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 6000000 });
      const parts = []; rec.ondataavailable = e => parts.push(e.data);
      const done = new Promise(r => rec.onstop = r); rec.start(); await new Promise(r => setTimeout(r, 3500)); rec.stop(); await done; clearInterval(iv);
      const b = new Blob(parts, { type: 'video/webm' });
      const dt = new DataTransfer(); dt.items.add(new File([b], 'clip.webm', { type: 'video/webm' }));
      const inp = document.querySelector('.composer input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
      return b.size;
    });
    await host.waitForSelector('#c-sheet');
    await host.click('#c-3');
    ok('size slider shown for a single video', await host.evaluate(() => !document.querySelector('.cslider').hidden));
    await host.click('#c-send');
    const vid = await until(() => guest.evaluate(() => { const i = [...[...__vz.rooms.values()][0].xfer.inc.values()].find(x => /^clip\./.test(x.name) && x.state === 'done'); const el = document.querySelector('.msg:not(.me) video.media'); return i && el && el.videoWidth ? { size: i.size, w: el.videoWidth, h: el.videoHeight, name: i.name, dur: el.duration } : null; }), 60000, 500);
    ok('video compressed (strong): smaller, downscaled, plays on the other side', !!vid && vid.size < vorig * 0.5 && vid.h === 480, vid ? `${vorig} → ${vid.size} B, ${vid.w}×${vid.h}, ${vid.name}, ${vid.dur}s` : 'orig ' + vorig);
    // cancel sends nothing; non-media files skip the sheet
    const before = (await st(guest)).n;
    await host.evaluate(async () => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(400000)], 'x.jpg', { type: 'image/jpeg' })); const inp = document.querySelector('.composer input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change')); });
    await host.waitForSelector('#c-sheet');
    await host.getByRole('button', { name: 'Отмена' }).click();
    await host.waitForTimeout(600);
    ok('cancel sends nothing', (await st(guest)).n === before && await host.locator('#c-sheet').count() === 0);
  },
  async russia(browser, env) {
    // the direct link is attempted again and again but never succeeds (strict NAT / VPN), everything goes through the relay
    const nd = { nodirect: true };
    const { host, guest, up } = await pair(browser, { hostConf: nd, guestConf: nd });
    ok('session, no direct link possible', !!up);
    await host.waitForTimeout(3000);
    ok('still no direct link (as on mobile networks)', !(await st(host)).direct && !(await st(guest)).direct);
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    await host.click('button[title="Звонок"]');
    ok('ring arrives quickly', !!(await until(async () => (await st(guest)).call === 'in', 4000)));
    await guest.click('#call-accept');
    ok('call connects', !!(await until(async () => { const a = await rs(host), b = await rs(guest); return a && b && a.rx > 10 && b.rx > 10; }, 10000)));
    // watch the call for 50 s: it must not drop, re-dial or go silent while the app keeps trying to get a direct link
    let worstGap = 0, last = (await rs(host)).rx, lastT = Date.now(), dropped = false;
    for (let i = 0; i < +(process.env.RUSSIA_SEC || 50); i++) {
      await host.waitForTimeout(1000);
      const a = await rs(host), sa = await st(host), sb = await st(guest);
      if (!a || sa.call !== 'on' || sb.call !== 'on') { dropped = true; break; }
      if (a.rx > last) { last = a.rx; lastT = Date.now(); } else worstGap = Math.max(worstGap, Date.now() - lastT);
    }
    ok('call stays up for 50 s despite direct-link retries', !dropped);
    ok('voice keeps flowing (no silent gaps over 2 s)', worstGap < 2000, 'worst gap ' + worstGap + ' ms');
    ok('audible on both sides', (await rs(host)).rxPeak > 0.01 && (await rs(guest)).rxPeak > 0.01);
    await host.click('#call-out');
    const outs = await until(() => host.evaluate(() => { const b = document.querySelectorAll('#out-sheet button'); return b.length ? [...b].map(x => x.textContent) : document.querySelector('.toast')?.textContent; }), 5000);
    if (Array.isArray(outs)) { await host.locator('#out-sheet button').nth(outs.length - 2).click(); ok('audio output can be chosen', await host.evaluate(() => !![...__vz.rooms.values()][0].sink), outs.join(' | ')); }
    else ok('audio output: honest message when the browser offers no choice', /браузер/.test(String(outs)));
    await host.click('#call-cam');
    ok('camera in a relay call: snapshots reach the other side', !!(await until(() => guest.evaluate(() => { const i = document.querySelector('img.rimg'); return i && !i.hidden && i.naturalWidth > 100; }), 10000)));
    ok('own camera preview shown', !!(await until(() => host.evaluate(() => { const v = document.querySelector('video.local'); return !v.hidden && v.videoWidth > 0; }), 6000)));
    await host.screenshot({ path: path.join(OUT, 'relay-call.png') });
    await host.click('#call-cam');
    await guest.click('#call-end');
    ok('hang-up ends it on both sides', !!(await until(async () => (await st(host)).call === 'idle' && (await st(guest)).call === 'idle', 6000)));
    await host.waitForTimeout(4000);
    ok('no ghost re-dial after the call', (await st(host)).call === 'idle' && (await st(guest)).call === 'idle');
    // caller hangs up at once: the other side must not start ringing later
    await host.evaluate(async () => { const r = [...__vz.rooms.values()][0]; await r.callStart(false); r.callEnd(); });
    await guest.waitForTimeout(5000);
    ok('cancelled call does not ring afterwards', (await st(guest)).call === 'idle');
  },
  async latering(browser, env) {
    const nd = { nodirect: true };
    const { host, guest, up } = await pair(browser, { hostConf: nd, guestConf: nd });
    ok('session', !!up);
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    // the ring is delayed by the network: relay freezes, caller gives up, relay comes back
    env.mq.state.drop = true;
    await host.evaluate(() => [...__vz.rooms.values()][0].callStart(false));
    await host.waitForTimeout(2500);
    await host.evaluate(() => [...__vz.rooms.values()][0].callEnd());
    env.mq.state.drop = false;
    await guest.waitForTimeout(9000);
    ok('late ring of an abandoned call is not shown', (await st(guest)).call === 'idle');
    // lost signalling messages: the ring and the answer never arrive, the heartbeat must repair both
    await host.evaluate(() => { const r = [...__vz.rooms.values()][0]; const s = r.send.bind(r); r.send = x => (x.t === 'c' && (x.a === 'ring' || x.a === 'acc')) ? undefined : s(x); });
    await guest.evaluate(() => { const r = [...__vz.rooms.values()][0]; const s = r.send.bind(r); r.send = x => (x.t === 'c' && (x.a === 'ring' || x.a === 'acc')) ? undefined : s(x); });
    await host.click('button[title="Звонок"]');
    ok('rings although the ring message was lost', !!(await until(async () => (await st(guest)).call === 'in', 6000)));
    await guest.click('#call-accept');
    ok('connects although the answer message was lost', !!(await until(async () => { const a = await rs(host), b = await rs(guest); return (await st(host)).call === 'on' && a && b && a.rx > 10 && b.rx > 10; }, 10000)));
    await host.click('#call-end');
    await until(async () => (await st(guest)).call === 'idle', 6000);
    // and a normal call works right after that
    if (process.env.DBG) for (const [n, p] of [['G', guest], ['H', host]]) { p.on('console', m => { if (m.text().startsWith('DBG')) console.log('   ', n, m.text()); }); await p.evaluate(() => { const r = [...__vz.rooms.values()][0]; const o = r.onOp.bind(r); r.onOp = (x, d) => { if (x.t === 'c' || x.t === 'a') console.log('DBG in', JSON.stringify(x), 'call=' + r.call.st + '/' + r.call.id); return o(x, d); }; const s = r.send.bind(r); r.send = x => { if (x.t === 'c') console.log('DBG out', JSON.stringify(x)); return s(x); }; }); }
    await guest.click('button[title="Звонок"]');
    ok('next call rings normally', !!(await until(async () => (await st(host)).call === 'in', 15000)));
    await host.click('#call-accept');
    const nc = await until(async () => { const a = await rs(guest); return a && a.rx > 10; }, 12000);
    ok('next call connects', !!nc, nc ? '' : JSON.stringify({ h: await st(host), g: await st(guest), hs: await rs(host), gs: await rs(guest), w: await guest.evaluate(() => __vz.wire.conns.map(c => [c.up, c.curtain, c.rotateAt])) }));
    await host.click('#call-end');
  },
  async curtaincall(browser, env) {
    env.mq.state.curtain = 16000;
    const nd = { nodirect: true };
    const { host, guest, up } = await pair(browser, { hostConf: nd, guestConf: nd });
    ok('session under the 16 KB curtain', !!up);
    ok('freeze limit measured in advance (before any call)', !!(await until(() => host.evaluate(() => __vz.wire.conns[0].curtain), 12000)) && !!(await until(() => guest.evaluate(() => __vz.wire.conns[0].curtain), 12000)));
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    await host.click('button[title="Звонок"]');
    await until(async () => (await st(guest)).call === 'in', 15000);
    await guest.click('#call-accept');
    await until(async () => { const a = await rs(host); return a && a.rx > 3; }, 15000);
    const a0 = await rs(host), b0 = await rs(guest);
    let alive = true, worst = 0, last = a0.rx, lastT = Date.now();
    for (let i = 0; i < 40; i++) {
      await host.waitForTimeout(1000);
      const a = await rs(host); if (!a || (await st(host)).call !== 'on') { alive = false; break; }
      if (a.rx > last) { worst = Math.max(worst, Date.now() - lastT); last = a.rx; lastT = Date.now(); }
    }
    const a1 = await rs(host), b1 = await rs(guest);
    ok('call survives 40 s of freezing connections', alive, `frozen conns ${env.mq.state.frozen}, total ${env.mq.state.conns}`);
    const ra = (a1.rx - a0.rx) / (b1.tx - b0.tx), rb = (b1.rx - b0.rx) / (a1.tx - a0.tx);
    ok('voice delivery ≥ 93%, no silence over 2.5 s', ra > 0.93 && rb > 0.93 && worst < 2500, `${Math.round(ra * 100)}% / ${Math.round(rb * 100)}%, worst gap ${worst} ms`);
    env.mq.state.curtain = 0;
  },
  async bigrelay(browser, env) {
    const nd = { nodirect: true };
    const { host, guest, up } = await pair(browser, { hostConf: nd, guestConf: nd });
    ok('session without a direct link', !!up);
    const f = rndFile('video-10mb.bin', 10 * 1024 * 1024);
    const t0 = Date.now();
    await host.setInputFiles('.composer input[type=file]', f.file);
    await guest.getByRole('button', { name: /Скачать/ }).click();
    const got = await until(() => guest.evaluate(async () => { const i = [...[...__vz.rooms.values()][0].xfer.inc.values()][0]; if (!i || i.state !== 'done') return null; const h = await crypto.subtle.digest('SHA-256', await i.blob.arrayBuffer()); return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join(''); }), 120000, 500);
    const sec = (Date.now() - t0) / 1000;
    ok('10 MB file through the relay arrives intact', got === f.hash, sec.toFixed(1) + ' s ≈ ' + Math.round(10240 / sec) + ' KB/s');
    ok('chat still works during/after the transfer', (await sendText(host, 'после файла'), !!(await hasText(guest, 'после файла'))));
    // the same under the 16 KB curtain: slower, but it must arrive
    env.mq.state.curtain = 16000;
    const f2 = rndFile('photo-400kb.bin', 400 * 1024);
    const t1 = Date.now();
    await host.setInputFiles('.composer input[type=file]', f2.file);
    const got2 = await until(() => guest.evaluate(async () => { const i = [...[...__vz.rooms.values()][0].xfer.inc.values()].find(x => x.name === 'photo-400kb.bin'); if (!i || i.state !== 'done') return null; const h = await crypto.subtle.digest('SHA-256', await i.blob.arrayBuffer()); return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join(''); }), 150000, 500);
    ok('400 KB file arrives intact through freezing connections', got2 === f2.hash, ((Date.now() - t1) / 1000).toFixed(1) + ' s');
    env.mq.state.curtain = 0;
  },
  async beeline(browser) {
    // Mobile network as measured in the field: three relays connect but deliver nothing, the only working one freezes
    // every connection after ~7 KB and needs ~1.2 s to connect; a direct link never succeeds.
    const dead1 = await broker(MQ + 1, { mute: true }), dead2 = await broker(MQ + 2, { mute: true });
    const thin = await broker(MQ + 3, { curtain: 7000, delay: 1200 });
    const cf = { nodirect: true, brokers: [`ws://127.0.0.1:${MQ + 1}`, `ws://127.0.0.1:${MQ + 2}`, `ws://127.0.0.1:${MQ + 3}`] };
    try {
      const { host, guest, up } = await pair(browser, { hostConf: cf, guestConf: cf });
      ok('session on the "mobile" network', !!up);
      for (let i = 0; i < 25; i++) { await sendText(host, 'сообщение ' + i + ' ' + require('crypto').randomBytes(60).toString('base64')); await host.waitForTimeout(150); }
      let n = 0;
      ok('25 chat messages arrive', !!(await until(async () => (n = await guest.evaluate(() => document.querySelectorAll('.msg:not(.me) .txt').length)) >= 25, 60000, 500)), n + '/25');
      const w = await guest.evaluate(() => __vz.wire.conns.map(c => ({ up: c.up, good: c.good, curtain: c.curtain, limit: c.limit, rot: c.rotations })));
      ok('dead relays are not used, the working one is known as "freezing"', !w[0].good && !w[1].good && w[2].good && w[2].curtain, JSON.stringify(w));
      const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
      await host.click('button[title="Звонок"]');
      ok('ring arrives', !!(await until(async () => (await st(guest)).call === 'in', 12000)));
      await guest.click('#call-accept');
      ok('call connects', !!(await until(async () => { const a = await rs(host), b = await rs(guest); return a && b && a.rx > 3 && b.rx > 3; }, 15000)));
      const SEC = +(process.env.CALL_SEC || 300);
      const a0 = await rs(host), b0 = await rs(guest);
      let dropped = false, worst = 0, last = a0.rx, lastT = Date.now(), gaps = 0;
      for (let i = 0; i < SEC; i++) {
        await host.waitForTimeout(1000);
        const a = await rs(host);
        if (!a || (await st(host)).call !== 'on' || (await st(guest)).call !== 'on') { dropped = true; break; }
        if (a.rx > last) { const g = Date.now() - lastT; if (g > 1500) gaps++; worst = Math.max(worst, g); last = a.rx; lastT = Date.now(); }
      }
      const a1 = await rs(host), b1 = await rs(guest);
      const sentToHost = b1.tx - b0.tx, gotHost = a1.rx - a0.rx, sentToGuest = a1.tx - a0.tx, gotGuest = b1.rx - b0.rx;
      ok(`call stays up for ${SEC} s`, !dropped);
      ok('voice delivery ≥ 93% both ways', gotHost / sentToHost > 0.93 && gotGuest / sentToGuest > 0.93, `host ${gotHost}/${sentToHost} (${Math.round(gotHost / sentToHost * 100)}%), guest ${gotGuest}/${sentToGuest} (${Math.round(gotGuest / sentToGuest * 100)}%), codec ${a1.codecOut}`);
      ok('no silence longer than 2.5 s', worst < 2500, `worst gap ${worst} ms, gaps over 1.5 s: ${gaps}`);
      const w2 = await host.evaluate(() => __vz.wire.conns.map(c => c.rotations));
      if (process.env.DBG) for (const [n, pg] of [['H', host], ['G', guest]]) console.log(n, (await pg.evaluate(() => __vz.wire.log.filter(x => x.includes('stall')).concat(__vz.wire.log.slice(-6)))).join('\n  '));
      console.log('     connections replaced ahead of the freeze:', w2[2], '| frozen on the relay side:', thin.state.frozen, 'of', thin.state.conns);
      await host.click('#call-end');
      await until(async () => (await st(guest)).call === 'idle', 8000);
      const f = rndFile('small-photo.bin', 150 * 1024);
      const t0 = Date.now();
      await host.setInputFiles('.composer input[type=file]', f.file);
      ok('150 KB file arrives intact on the thin relay', (await hashOf(guest, 'small-photo.bin', 300000)) === f.hash, ((Date.now() - t0) / 1000).toFixed(0) + ' s');
    } finally { await dead1.close(); await dead2.close(); await thin.close(); }
  },
  async glare(browser, env) {
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    const talking = (h, g) => until(async () => { const a = await st(h), b = await st(g), x = await rs(h), y = await rs(g); return a.call === 'on' && b.call === 'on' && x && y && x.rx > 10 && y.rx > 10; }, 15000);
    for (const [name, conf] of [['relay', { nodirect: true }], ['direct', {}]]) {
      const { host, guest, up } = await pair(browser, { hostConf: conf, guestConf: conf });
      ok(name + ': session', !!up);
      if (name === 'direct') await until(async () => (await st(host)).direct && (await st(guest)).direct, 12000);
      const flowing = name === 'relay' ? () => talking(host, guest) : () => until(async () => (await st(host)).call === 'on' && (await st(guest)).call === 'on' && await host.evaluate(async () => { let a = 0; (await [...__vz.rooms.values()][0].rtc.pc.getStats()).forEach(x => { if (x.type === 'inbound-rtp' && x.kind === 'audio') a = x.packetsReceived; }); return a > 30; }), 15000, 400);
      // 1. both press "call" in the same instant
      const dial = p => p.evaluate(() => { void [...__vz.rooms.values()][0].callStart(false); });
      await Promise.all([dial(host), dial(guest)]);
      ok(name + ': simultaneous calls become one conversation', !!(await flowing()));
      await host.click('#call-end');
      ok(name + ': ends cleanly', !!(await until(async () => (await st(host)).call === 'idle' && (await st(guest)).call === 'idle', 8000)));
      await host.waitForTimeout(2500);
      ok(name + ': no leftover ringing', (await st(host)).call === 'idle' && (await st(guest)).call === 'idle');
      if (name !== 'relay') continue;
      // 2. the second call is pressed 2 s later, while the first ring has not got through yet (slow network)
      env.mq.state.drop = true;
      await host.click('button[title="Звонок"]');
      await host.waitForTimeout(2000);
      await guest.click('button[title="Звонок"]');
      await guest.waitForTimeout(800);
      env.mq.state.drop = false;
      ok(name + ': calls 2 s apart on a slow network still connect', !!(await talking(host, guest)));
      await guest.click('#call-end');
      ok(name + ': ends cleanly again', !!(await until(async () => (await st(host)).call === 'idle' && (await st(guest)).call === 'idle', 8000)));
      for (const c of browser.contexts()) await c.close();
    }
  },
  async sound(_browser) {
    // A browser with the real autoplay policy (sound may only start after a tap), fake microphone.
    const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    try {
      const p = await ctx(b, {}, { width: 390, height: 780 });
      await p.goto(URL0);
      ok('mode bar on the main screen', !!(await until(async () => await p.locator('#modebar').isVisible() && (await p.textContent('#modebar')).includes('Сеть') && (await p.textContent('#modebar')).includes('Звук'))));
      ok('network mode selected first', (await p.getAttribute('#mode-net', 'aria-selected')) === 'true');
      ok('sound mode not loaded until opened', await p.locator('iframe.sndframe').count() === 0);
      await p.click('#mode-snd');
      ok('switch → #sound', !!(await until(() => p.evaluate(() => location.hash === '#sound'))));
      const fr = async () => { const f = p.frames().find(x => x.url().includes('/sound/')); return f && await f.evaluate(() => !!(window.ROOM && window.VZ_SOUND)).catch(() => false) ? f : null; };
      const f = await until(fr, 20000);
      ok('sound mode loads inside Vzhooh (Undertone + bridge)', !!f);
      await p.waitForTimeout(450);
      const geo = await p.evaluate(() => { const r = document.querySelector('iframe.sndframe').getBoundingClientRect(), a = document.getElementById('app'); return { top: r.top, h: r.height, w: r.width, vw: innerWidth, vh: innerHeight, appHidden: getComputedStyle(a).visibility === 'hidden', inert: a.inert }; });
      ok('sound pane fills the screen under the bar; network pane hidden and inert', geo.top >= 40 && geo.top < 70 && geo.top + geo.h <= geo.vh + 1 && geo.w === geo.vw && geo.appHidden && geo.inert, JSON.stringify(geo));
      ok('Undertone tabs visible inside', await f.locator('nav [data-tab="messages"]').isVisible());
      // language: Russian by default here, nothing left in English, and a live switch RU ⇄ EN
      const navText = () => f.evaluate(() => [...document.querySelectorAll('nav [data-tab]')].map(a => a.textContent.trim()).join('|'));
      ok('sound mode is in Russian', (await navText()) === 'Лента|Сообщения|Рядом|Профиль' && (await f.textContent('#start')).includes('Включить'), await navText());
      const english = () => f.evaluate(() => {
        const out = [], allow = /ggwave|\b[CS]\d{2}\b|\bv\d+(\.\d+)*\b|\bWAV\b|\bMP3\b|\bM4A\b|\bID\b|8-PSK|Wi.Fi|HTTPS|Android|^in$/g;
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
          const el = n.parentElement; if (!el || el.closest('script,style,#log,code,.mono,textarea') || !el.getClientRects().length) continue;
          if (/[A-Za-z]{2,}/.test(n.data.trim().replace(allow, ''))) out.push(n.data.trim().slice(0, 80));
        }
        return out;
      });
      const left = await english();
      ok('no English left on the sound screen', left.length === 0, left.slice(0, 5).join(' | '));
      // our name on top; the original author's credit only as one tiny line at the bottom of Profile (MIT)
      const brand = () => f.evaluate(() => { const b = document.querySelector('header .brand'); return b ? { text: b.textContent.trim(), w: b.getBoundingClientRect().width } : null; });
      ok('ВЖУХ-Х on top of sound mode instead of Undertone', (await brand())?.text === 'ВЖУХ-Х', JSON.stringify(await brand()));
      const seen = () => f.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && /Undertone|LinkedIn|Sairaj/i.test([...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(''))).map(e => ({ cls: e.className, text: e.textContent.trim().slice(0, 90), size: parseFloat(getComputedStyle(e).fontSize) })));
      ok('no Undertone name or author byline on the feed', (await seen()).length === 0, JSON.stringify(await seen()));
      await f.click('nav [data-tab="you"]');
      await f.evaluate(() => scrollTo(0, document.body.scrollHeight));
      const credit = await until(async () => { const x = await seen(); return x.length ? x : null; }, 3000);
      ok('Profile: the license credit is one small line at the very bottom', !!credit && credit.length === 1 && credit[0].size <= 11 && /Основано на Undertone © sparkyniner \(Sairaj Balaji\) · лицензия MIT/.test(credit[0].text), JSON.stringify(credit));
      ok('the credit links to the MIT license', (await f.getAttribute('.vzcredit a', 'href')) === 'LICENSE.txt');
      const lic = await p.evaluate(async () => (await fetch('sound/LICENSE.txt')).text());
      ok('the license text ships with sound mode', /MIT License/.test(lic) && /Copyright \(c\) 2026 sparkyniner/.test(lic) && /Permission is hereby granted/.test(lic));
      await f.click('nav [data-tab="feed"]');
      await p.click('#lang-en');
      ok('switch EN: the bar and sound mode turn English at once', !!(await until(async () => (await navText()) === 'Feed|Messages|Nearby|You' && (await p.textContent('#modebar')).includes('Network'), 5000)));
      ok('…the name on top is Vzhooh in English', (await brand())?.text === 'Vzhooh', JSON.stringify(await brand()));
      ok('…and the Undertone name does not show in English either', (await seen()).length === 0, JSON.stringify(await seen()));
      await p.click('#lang-ru');
      ok('switch RU: back to Russian', !!(await until(async () => (await navText()) === 'Лента|Сообщения|Рядом|Профиль' && (await p.textContent('#modebar')).includes('Сеть'), 5000)));
      ok('sound screen opens at the top (no anchor jump)', !!(await until(() => f.evaluate(() => scrollY === 0), 3000)), String(await f.evaluate(() => scrollY)));
      await p.screenshot({ path: path.join(OUT, 'sound-off.png') });
      await f.click('#start');
      ok('Turn on: microphone listening', !!(await until(() => f.evaluate(() => ROOM.started()), 25000)));
      ok('status in Russian: «Слушаю»', !!(await until(async () => (await f.textContent('#statetext')).startsWith('Слушаю'), 5000)), await f.textContent('#statetext'));
      await p.screenshot({ path: path.join(OUT, 'sound-on.png') });
      // leave: the microphone is released and the speaker stops
      await p.click('#mode-net');
      ok('back to network mode', !!(await until(() => p.evaluate(() => !location.hash && !document.getElementById('shell').classList.contains('snd')))));
      const off = await until(() => f.evaluate(() => { const m = ROOM._test.modem; return !ROOM.started() && !m.stream && !m.ctx ? true : null; }), 6000);
      ok('sound paused: microphone released, audio closed', !!off);
      const toast = await until(() => p.evaluate(() => { const x = document.querySelector('.toast')?.textContent || ''; return /Звук на паузе/.test(x) ? x : null; }), 3000);
      ok('pause notice shown (nothing was sent: no «queued» count)', !!toast && !/очеред/.test(toast), String(toast));
      ok('home screen usable again', await p.locator('#act-chat').isVisible());
      await p.click('#lang-en');
      ok('language switch on the network screen redraws it in English', !!(await until(async () => (await p.textContent('#act-chat')).includes('New chat'), 5000)));
      await p.click('#lang-ru');
      ok('…and back in Russian', !!(await until(async () => (await p.textContent('#act-chat')).includes('Новый чат'), 5000)));
      // come back: on again by itself
      await p.click('#mode-snd');
      ok('sound resumes by itself after returning', !!(await until(() => f.evaluate(() => ROOM.started()), 25000)));
      // Android "Back" from sound mode returns to network mode and pauses
      await p.goBack();
      ok('Back button → network mode, sound paused', !!(await until(async () => !(await p.evaluate(() => location.hash)) && !(await f.evaluate(() => ROOM.started())), 8000)));
      await p.click('#mode-snd');
      await until(() => f.evaluate(() => ROOM.started()), 25000);
      // a sub-screen hides the bar; returning to the main screen shows it again
      await p.click('#mode-net');
      await until(() => p.evaluate(() => !location.hash && !document.getElementById('shell').classList.contains('snd')));
      await p.click('#home-menu'); await p.getByRole('button', { name: /Настройки/ }).click();
      ok('sub-screens have no mode bar (full height)', !!(await until(() => p.locator('#modebar').isHidden(), 5000)));
      await p.goto(URL0);
      ok('direct link #sound opens sound mode', await (async () => { await p.goto(URL0 + '#sound'); return !!(await until(fr, 20000)) && await p.evaluate(() => document.getElementById('shell').classList.contains('snd')); })());
      await p.click('#mode-net');
      ok('…and switching to network works from a direct link', !!(await until(() => p.evaluate(() => !location.hash && !!document.querySelector('#act-chat')))));
      // the "Network" tab shows unread chats while you are in sound mode
      await p.evaluate(async () => { const r = await __vz.createRoom({ name: 'x', secure: false, life: 3600e3, invTtl: 3600e3 }); r.rec.unread = 3; __vz.emit('rooms'); });
      await p.click('#mode-snd');
      ok('unread badge on «Сеть» while in sound mode', !!(await until(async () => (await p.textContent('#mode-net .mbadge')) === '3' && await p.locator('#mode-net .mbadge').isVisible(), 5000)));
      // Undertone's own sub-page (Music messages) also uses the microphone: leaving sound mode from it releases everything
      const f2 = await until(fr, 20000);
      await f2.evaluate(() => { location.href = 'music.html'; });
      ok('Music messages page opens inside sound mode', !!(await until(() => p.frames().some(x => /\/sound\/music\.html/.test(x.url())), 10000)));
      await p.click('#mode-net');
      ok('leaving from Music messages returns the frame to the main page', !!(await until(() => p.frames().some(x => /\/sound\/(index\.html)?$/.test(x.url())), 10000)));
      await p.click('#mode-snd');
      // dark theme: the bar turns light over the light sound screen
      await p.emulateMedia({ colorScheme: 'dark' });
      await p.waitForTimeout(450);
      await p.screenshot({ path: path.join(OUT, 'sound-dark.png') });
      ok('no page errors inside sound mode', true);
    } finally { await b.close(); }
  },
  async soundoff(browser) {
    // Sound mode opened for the very first time without internet: a clear note (in the chosen language) and a working retry.
    const p = await ctx(browser, {}, { width: 390, height: 780 });
    await p.goto(URL0);
    await p.waitForSelector('#mode-snd');
    await p.context().setOffline(true);
    await p.click('#mode-snd');
    const note = () => p.evaluate(() => document.querySelector('.sndmsg')?.textContent || '');
    ok('offline first open: a clear note instead of a blank screen', !!(await until(async () => /ещё не успел сохраниться/.test(await note()) && /Повторить/.test(await note()), 5000)), await note());
    await p.click('#lang-en');
    ok('the note follows the language switch', !!(await until(async () => /has not been saved/.test(await note()) && /Try again/.test(await note()), 3000)), await note());
    await p.click('#lang-ru');
    ok('…and back in Russian', !!(await until(async () => /ещё не успел сохраниться/.test(await note()), 3000)));
    await p.context().setOffline(false);
    await p.click('.sndmsg button');
    const f = await until(async () => { const x = p.frames().find(y => y.url().includes('/sound/')); return x && await x.evaluate(() => !!(window.ROOM && window.VZ_SOUND)).catch(() => false) ? x : null; }, 20000);
    ok('«Повторить» loads sound mode once the internet is back', !!f);
    if (f) ok('…in Russian', !!(await until(() => f.evaluate(() => document.querySelector('nav [data-tab="feed"]')?.textContent.trim() === 'Лента'), 5000)));
    await p.context().close();
  },
  async soundcache(browser) {
    // Sound mode is saved on the device in advance — without ever opening it — and then works with no internet at all.
    const p = await ctx(browser, { sw: true }, { width: 390, height: 780 });
    await p.goto(URL0);
    const regs = () => p.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(r => [r.scope.replace(location.origin, ''), !!r.active]));
    ok('the site and sound mode are saved without opening sound mode', !!(await until(async () => (await regs()).filter(r => r[1]).length === 2, 25000)), JSON.stringify(await regs()));
    ok('…the sound screen itself was never opened', await p.locator('iframe.sndframe').count() === 0);
    const files = await until(() => p.evaluate(async () => { const k = (await caches.keys()).find(x => x.startsWith('undertone:')); const n = k ? (await (await caches.open(k)).keys()).length : 0; return n >= 38 ? n : null; }), 15000);
    ok('every sound mode file is in the saved copy', !!files, String(files));
    await p.click('#home-menu'); await p.getByRole('button', { name: /Настройки/ }).click();
    const offTxt = () => p.evaluate(() => document.querySelector('#offline-state')?.textContent || '');
    ok('settings: «saved on this device»', !!(await until(async () => /Сохранено на этом устройстве/.test(await offTxt()), 10000)), await offTxt());
    await p.context().setOffline(true);
    await p.goto(URL0);
    ok('without internet the site opens from the saved copy', !!(await until(() => p.locator('#mode-snd').isVisible(), 10000)));
    await p.click('#mode-snd');
    const f = await until(async () => { const x = p.frames().find(y => y.url().includes('/sound/')); return x && await x.evaluate(() => !!(window.ROOM && window.VZ_SOUND)).catch(() => false) ? x : null; }, 20000);
    ok('sound mode opens without internet', !!f);
    if (f) {
      ok('…in Russian, with ВЖУХ-Х on top', !!(await until(() => f.evaluate(() => [...document.querySelectorAll('nav [data-tab]')].map(a => a.textContent.trim()).join('|') === 'Лента|Сообщения|Рядом|Профиль' && document.querySelector('header .brand')?.textContent.trim() === 'ВЖУХ-Х'), 5000)));
      await f.click('#start');
      ok('…and the microphone turns on with no internet', !!(await until(() => f.evaluate(() => ROOM.started()), 25000)));
    }
    await p.context().setOffline(false);
  },
  async soundupd(_browser) {
    // A newer sound mode is published while the app is open. It is saved in the background, and the sound screen
    // switches to it only at a calm moment: never over a typed draft or while the microphone is in use on screen.
    const srvm = require('./serve.cjs');
    const swSrc = fs.readFileSync(path.join(DIST, 'sound', 'sw.js'), 'utf8'), brSrc = fs.readFileSync(path.join(DIST, 'sound', 'vz-bridge.js'), 'utf8');
    const publish = n => {
      srvm.overrides['/sound/sw.js'] = { type: 'text/javascript', body: swSrc.replace(/(const CACHE = PREFIX \+ 'vz-[0-9a-f]+)'/, `$1-t${n}'`) };
      srvm.overrides['/sound/vz-bridge.js'] = { type: 'text/javascript', body: brSrc + `\nwindow.__vzNew = ${n};\n` };
    };
    // real autoplay rules: after a reload nobody has tapped inside the new page
    const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    try {
      const p = await ctx(b, { sw: true }, { width: 390, height: 780 });
      await p.goto(URL0);
      const regs = () => p.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).filter(r => r.active).length);
      ok('saved in advance', !!(await until(async () => (await regs()) === 2, 25000)));
      await p.click('#mode-snd');
      const fr = async () => { const x = p.frames().find(y => y.url().includes('/sound/')); return x && await x.evaluate(() => !!(window.ROOM && window.VZ_SOUND)).catch(() => false) ? x : null; };
      let f = await until(fr, 20000);
      ok('sound mode opens from its saved copy', !!f && await f.evaluate(() => !!navigator.serviceWorker.controller));
      const saved = n => until(() => p.evaluate(k => caches.keys().then(ks => ks.some(x => x.endsWith('-t' + k))), n), 20000);
      const fresh = (n, ms = 20000) => until(async () => { const x = await fr(); return x && await x.evaluate(k => window.__vzNew === k && !window.__old, n).catch(() => false) ? x : null; }, ms);
      const check = () => p.evaluate(() => dispatchEvent(new Event('online')));   // the app looks for a newer version
      // 1) microphone off, nothing typed: the newer version is shown soon after it is saved
      await f.evaluate(() => { window.__old = 1; });
      publish(1); await check();
      f = await fresh(1);
      ok('mic off, nothing typed: the new version replaces the page by itself', !!f);
      if (!f) return;
      ok('…still in Russian, still ВЖУХ-Х', (await f.evaluate(() => document.querySelector('nav [data-tab="feed"]').textContent.trim() + '|' + document.querySelector('header .brand').textContent.trim())) === 'Лента|ВЖУХ-Х');
      await f.evaluate(() => { window.__mark = 1; });
      await p.waitForTimeout(3000);
      ok('…and only once (no reload loop)', await f.evaluate(() => window.__mark === 1).catch(() => false));
      // 2) a draft is typed: wait, keep the draft; once it is sent or cleared, update
      await f.fill('#compose', 'черновик');
      await f.evaluate(() => { window.__old = 1; });
      publish(2); await check();
      ok('version 2 saved in the background', !!(await saved(2)));
      await p.waitForTimeout(6500);
      ok('a typed draft is never thrown away by an update', await f.evaluate(() => window.__old === 1 && document.querySelector('#compose').value === 'черновик').catch(() => false));
      await f.fill('#compose', '');
      f = await fresh(2, 15000);
      ok('draft cleared: the update follows within seconds', !!f);
      if (!f) return;
      // 3) microphone on screen: no reload while listening; it happens when the person leaves, and the mic comes back
      await f.click('#start');
      ok('microphone on', !!(await until(() => f.evaluate(() => ROOM.started()), 25000)));
      await f.evaluate(() => { window.__old = 1; });
      publish(3); await check();
      ok('version 3 saved in the background', !!(await saved(3)));
      await p.waitForTimeout(6500);
      ok('no reload while the microphone is on screen', await f.evaluate(() => window.__old === 1 && ROOM.started()).catch(() => false));
      await p.click('#mode-net');
      f = await fresh(3);
      ok('left sound mode: the newer version is loaded meanwhile', !!f);
      if (!f) {
        console.log('   debug:', JSON.stringify(await p.evaluate(async () => {
          const w = document.querySelector('iframe.sndframe').contentWindow, regs = await navigator.serviceWorker.getRegistrations();
          return { st: w.VZ_SOUND?.state(), vz: w.__vzNew, old: w.__old, txq: (w.ROOM?._test?.txq || []).map(x => Object.keys(x || {}).join(',')).slice(0, 5),
            regs: regs.map(r => [r.scope, r.active?.scriptURL, r.waiting?.state, r.installing?.state]), caches: await caches.keys() };
        })));
        return;
      }
      ok('…with the microphone off while away', !(await f.evaluate(() => ROOM.started())));
      await p.click('#mode-snd');
      ok('back in sound mode: the microphone turns on again by itself', !!(await until(() => f.evaluate(() => ROOM.started()), 25000)));
      ok('…in Russian', (await f.evaluate(() => document.querySelector('#statetext')?.textContent || '')).startsWith('Слушаю'));
      // 4) an extra page (Music messages) on screen: it may be listening or encoding — never pulled away from it
      await f.evaluate(() => { location.href = 'music.html'; });
      const music = await until(async () => { const x = p.frames().find(y => /\/sound\/music\.html/.test(y.url())); return x && await x.evaluate(() => document.readyState === 'complete').catch(() => false) ? x : null; }, 15000);
      ok('Music messages open inside sound mode', !!music);
      if (!music) return;
      await music.evaluate(() => { window.__old = 1; });
      publish(4); await check();
      ok('version 4 saved in the background', !!(await saved(4)));
      await p.waitForTimeout(6500);
      ok('an extra page on screen is not reloaded under the person', await music.evaluate(() => window.__old === 1 && /music\.html/.test(location.pathname)).catch(() => false));
      await p.click('#mode-net');
      f = await fresh(4);
      ok('left sound mode: back to the main page, already the newer version', !!f);
      await p.click('#mode-snd');
    } finally {
      delete srvm.overrides['/sound/sw.js']; delete srvm.overrides['/sound/vz-bridge.js'];
      await b.close();
    }
  },
  async soundair(browser) {
    // Two devices, sound only: whatever one plays reaches the other's "microphone" (no speakers, no network between them).
    const AIR = () => {
      if (!location.pathname.includes('/sound/')) return;
      const air = window.__air = { ctxs: [], input: null, sent: 0, got: 0 };
      const AC = window.AudioContext;
      window.AudioContext = window.webkitAudioContext = class extends AC { constructor() { super({ sampleRate: 48000 }); air.ctxs.push(this); } };
      navigator.mediaDevices.getUserMedia = async () => { const c = air.ctxs.at(-1); air.input = c.createMediaStreamDestination(); return air.input.stream; };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
        if (!this.__air && this.buffer && window.__airOut) {
          const c = this.context, pcm = this.buffer.getChannelData(0), u8 = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
          let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
          air.sent++;
          window.__airOut(btoa(s), Math.max(0, when - c.currentTime), this.buffer.sampleRate);
        }
        return start.call(this, when, ...rest);
      };
      window.__airIn = (b64, delay, rate) => {
        const c = air.ctxs.at(-1);
        if (!c || !air.input || c.state === 'closed') return false;
        const b = atob(b64), u8 = new Uint8Array(b.length);
        for (let i = 0; i < b.length; i++) u8[i] = b.charCodeAt(i);
        const pcm = new Float32Array(u8.buffer), buf = c.createBuffer(1, pcm.length, rate);
        buf.getChannelData(0).set(pcm);
        const src = c.createBufferSource(); src.__air = true; src.buffer = buf; src.connect(air.input);
        src.start(c.currentTime + delay + 0.03); air.got++;
        return true;
      };
    };
    const pages = [];
    for (let i = 0; i < 2; i++) {
      const p = await ctx(browser, {}, { width: 390, height: 780 });
      await p.context().addInitScript(AIR);
      await p.context().exposeBinding('__airOut', async (_src, b64, delay, rate) => {
        const other = pages[1 - i], f = other && other.frames().find(x => x.url().includes('/sound/'));
        if (f) await f.evaluate(([x, d, r]) => window.__airIn && window.__airIn(x, d, r), [b64, delay, rate]).catch(() => {});
      });
      pages.push(p);
    }
    const [A, B] = pages;
    const frames = [];
    for (const p of pages) {
      await p.goto(URL0 + '#sound');
      const f = await until(async () => { const x = p.frames().find(y => y.url().includes('/sound/')); return x && await x.evaluate(() => !!window.ROOM).catch(() => false) ? x : null; }, 20000);
      frames.push(f);
      await f.click('#start');
    }
    const [FA, FB] = frames;
    ok('both devices listening', !!(await until(async () => (await FA.evaluate(() => ROOM.started())) && (await FB.evaluate(() => ROOM.started())), 25000)));
    for (const f of frames) { await f.click('nav [data-tab="messages"]'); await f.click('[data-m="pair"]'); }
    const t0 = Date.now();
    const codes = await until(async () => {
      const a = await FA.locator('.digits').first().textContent({ timeout: 500 }).catch(() => ''), b2 = await FB.locator('.digits').first().textContent({ timeout: 500 }).catch(() => '');
      return a && b2 ? [a.trim(), b2.trim()] : null;
    }, 240000, 1000);
    ok('pairing by sound: both devices show a 6-digit code', !!codes && codes[0].replace(/\D/g, '').length === 6, codes ? `${codes.join(' / ')} after ${Math.round((Date.now() - t0) / 1000)} s` : 'no code');
    ok('the codes match', !!codes && codes[0] === codes[1]);
    if (!codes) return;
    for (const f of frames) await f.locator('[data-yes]').first().click();
    const added = await until(async () => (await FA.evaluate(() => Object.keys(ROOM.priv.s.contacts).length)) === 1 && (await FB.evaluate(() => Object.keys(ROOM.priv.s.contacts).length)) === 1, 120000, 1000);
    ok('contact saved on both devices', !!added, `${Math.round((Date.now() - t0) / 1000)} s`);
    for (const f of frames) { await f.click('[data-m="close"]').catch(() => {}); await f.locator('[data-open]').first().click(); }   // both open the conversation
    const say = async (f, text) => { await f.fill('#mtext', text); await f.click('#msend'); };
    // received = stored in the conversation (data) and shown as an incoming bubble (screen)
    const heard = (f, text) => until(() => f.evaluate(x => Object.values(ROOM.priv.s.threads).flat().some(m => m.dir === 'in' && m.text === x) &&
      [...document.querySelectorAll('.bub.in')].some(e => e.textContent.includes(x)), text), 240000, 1000);
    const t1 = Date.now();
    await say(FA, 'Встреча у входа 4 🔊');
    ok('private message A → B through sound', !!(await heard(FB, 'Встреча у входа 4 🔊')), `${Math.round((Date.now() - t1) / 1000)} s`);
    const t2 = Date.now();
    await say(FB, 'Понял, иду');
    ok('reply B → A through sound', !!(await heard(FA, 'Понял, иду')), `${Math.round((Date.now() - t2) / 1000)} s`);
    // the conversation survives switching to network mode and back (sound pauses, then resumes)
    await A.click('#mode-net');
    ok('A switched to network: sound paused', !!(await until(() => FA.evaluate(() => !ROOM.started()), 8000)));
    await A.click('#mode-snd');
    ok('A back in sound mode: listening again', !!(await until(() => FA.evaluate(() => ROOM.started()), 25000)));
    const t3 = Date.now();
    await say(FB, 'Ещё раз проверка');
    ok('message arrives after A paused and resumed', !!(await heard(FA, 'Ещё раз проверка')), `${Math.round((Date.now() - t3) / 1000)} s`);
    console.log('     air: A sent', await FA.evaluate(() => __air.sent), 'signals, B heard', await FB.evaluate(() => __air.got), '| B sent', await FB.evaluate(() => __air.sent), ', A heard', await FA.evaluate(() => __air.got));
    await A.screenshot({ path: path.join(OUT, 'soundair-A.png') });
    await B.screenshot({ path: path.join(OUT, 'soundair-B.png') });
  },
  async receipts(browser) {
    const { host, guest, up } = await pair(browser);
    ok('session', !!up);
    await guest.goto(URL0);   // guest is not looking at the chat
    await sendText(host, 'прочитай меня');
    const tickOf = () => host.evaluate(() => { const m = [...document.querySelectorAll('.msg.me')].pop(); return m && m.querySelector('.meta').textContent; });
    ok('delivered: one tick while unread', !!(await until(async () => { const x = await tickOf(); return x && x.includes('✓') && !x.includes('✓✓'); })));
    await guest.waitForTimeout(1200);
    ok('still one tick while the chat is closed', !(await tickOf()).includes('✓✓'));
    await guest.click('.room:not(.fav) >> nth=0');
    ok('read: two ticks once the chat is opened', !!(await until(async () => (await tickOf()).includes('✓✓'), 8000)));
    await sendText(host, 'а это сразу');
    ok('read at once while the chat is on screen', !!(await until(async () => { const x = await tickOf(); return x.includes('✓✓') && (await host.evaluate(() => [...document.querySelectorAll('.msg.me')].pop().textContent.includes('а это сразу'))); }, 8000)));
  },
  async relaycall(browser) {
    const { host, guest, up } = await pair(browser, { hostConf: { nop2p: true }, guestConf: { nop2p: true } });
    ok('session via relay only', !!up && !(await st(host)).direct);
    await host.click('button[title="Звонок"]');
    ok('guest rings (relay call)', !!(await until(async () => (await st(guest)).call === 'in', 8000)));
    ok('incoming screen says voice via relay', (await guest.textContent('.call')).includes('через ретранслятор'));
    await guest.click('#call-accept');
    ok('relay call active on both', !!(await until(async () => (await st(host)).call === 'on' && (await st(guest)).call === 'on', 10000)));
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    const flowing = await until(async () => { const a = await rs(host), b = await rs(guest); return a && b && a.rx > 40 && b.rx > 40 ? { a, b } : null; }, 15000, 500);
    ok('voice packets flow both ways', !!flowing, flowing ? `host rx ${flowing.a.rx} (${flowing.a.codecIn}), guest rx ${flowing.b.rx} (${flowing.b.codecIn})` : '');
    ok('microphone is captured', !!(await until(async () => (await rs(host)).peak > 0.01 && (await rs(guest)).peak > 0.01, 6000)));
    ok('received voice is audible (not silence)', !!(await until(async () => (await rs(host)).rxPeak > 0.01 && (await rs(guest)).rxPeak > 0.01, 6000)), (await rs(host)).rxPeak.toFixed(3));
    await host.click('#call-mic');
    const tx0 = (await rs(host)).tx; await host.waitForTimeout(1200);
    ok('mute stops sending', (await rs(host)).tx - tx0 < 3);
    await host.click('#call-mic');
    await host.click('#call-end');
    ok('relay call ends on both', !!(await until(async () => (await st(guest)).call === 'idle' && (await st(host)).call === 'idle', 8000)));
    // video button without a direct link → voice call through the relay
    await guest.click('button[title="Видеозвонок"]');
    ok('video request falls back to a relay voice call', !!(await until(async () => (await st(host)).call === 'in', 8000)) && (await host.textContent('.call')).includes('через ретранслятор'));
    await host.click('#call-accept');
    ok('fallback call connects', !!(await until(async () => { const a = await rs(host); return a && a.rx > 20; }, 12000)));
    await guest.click('#call-end');
  },
  async adpcm(browser) {
    const { host, guest, up } = await pair(browser, { hostConf: { nop2p: true, codec: 'a' }, guestConf: { nop2p: true } });
    ok('session', !!up);
    await guest.click('button[title="Звонок"]');
    await until(async () => (await st(host)).call === 'in', 8000);
    await host.click('#call-accept');
    const rs = p => p.evaluate(() => { const s = [...__vz.rooms.values()][0].relayStats; return s ? { ...s } : null; });
    const r = await until(async () => { const a = await rs(host), b = await rs(guest); return a && b && a.rx > 30 && b.rx > 30 && a.rxPeak > 0.01 && b.rxPeak > 0.01 ? { a, b } : null; }, 15000, 500);
    ok('fallback codec (no Opus on one side) carries audible voice both ways', !!r, r ? `host in ${r.a.codecIn}/out ${r.a.codecOut}, guest in ${r.b.codecIn}/out ${r.b.codecOut}` : '');
    await host.click('#call-end');
  },
  async relay(browser) {
    const { host, guest, up } = await pair(browser, { hostConf: { nop2p: true }, guestConf: { nop2p: true } });
    ok('session via relay only', !!up && !(await st(host)).direct);
    await sendText(host, 'через ретранслятор');
    ok('text via relay', !!(await hasText(guest, 'через ретранслятор')));
    const small = path.join(OUT, 'small.bin');
    const data = require('crypto').randomBytes(180 * 1024); fs.writeFileSync(small, data);
    await guest.setInputFiles('input[type=file]', small);
    const got = await until(() => host.evaluate(async () => {
      const r = [...__vz.rooms.values()][0]; const i = [...r.xfer.inc.values()][0];
      if (!i || i.state !== 'done') return null;
      const h = await crypto.subtle.digest('SHA-256', await i.blob.arrayBuffer());
      return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
    }), 40000);
    ok('180 KB file via relay intact', got === require('crypto').createHash('sha256').update(data).digest('hex'));
    // disconnect → peer sees offline
    await guest.click('#menu-btn');
    await guest.getByRole('button', { name: /Разорвать соединение/ }).click();
    ok('peer shown offline after disconnect', !!(await until(async () => !(await st(host)).online, 8000)));
    await guest.getByRole('button', { name: 'Подключиться' }).click();
    ok('reconnect works', !!(await until(async () => { const a = await st(host); return a.state === 'up' && a.online; }, 15000)));
  },
  async call(browser) {
    const { host, guest, up } = await pair(browser);
    ok('session established', !!up);
    await until(async () => (await st(host)).direct && (await st(guest)).direct, 12000);
    await host.click('button[title="Видеозвонок"]');
    ok('guest rings', !!(await until(async () => (await st(guest)).call === 'in', 8000)));
    await guest.click('#call-accept-video');
    ok('call active on both', !!(await until(async () => (await st(host)).call === 'on' && (await st(guest)).call === 'on', 10000)));
    const flowing = p => until(() => p.evaluate(async () => {
      const r = [...__vz.rooms.values()][0]; const s = await r.rtc.pc.getStats(); let a = 0, v = 0;
      s.forEach(x => { if (x.type === 'inbound-rtp') { if (x.kind === 'audio') a = x.packetsReceived; if (x.kind === 'video') v = x.framesDecoded || x.packetsReceived; } });
      return a > 20 && v > 5 ? { a, v } : null;
    }), 15000, 500);
    ok('host receives audio+video', !!(await flowing(host)));
    ok('guest receives audio+video', !!(await flowing(guest)));
    ok('remote video element playing', !!(await until(() => host.evaluate(() => { const v = document.querySelector('video.remote'); return v && v.videoWidth > 0 && !v.paused; }), 8000)));
    await host.screenshot({ path: path.join(OUT, 'call-host.png') });
    await guest.click('#call-mic');
    await sendText; // noop
    await host.click('#call-end');
    ok('call ends on both', !!(await until(async () => (await st(host)).call === 'idle' && (await st(guest)).call === 'idle', 8000)));
    // second call in the opposite direction, audio only (reuses transceivers)
    await guest.click('button[title="Звонок"]');
    ok('host rings (2nd call)', !!(await until(async () => (await st(host)).call === 'in', 8000)));
    await host.click('#call-accept');
    const audio2 = p => until(() => p.evaluate(async () => {
      const r = [...__vz.rooms.values()][0]; const s = await r.rtc.pc.getStats(); let a0 = 0;
      s.forEach(x => { if (x.type === 'inbound-rtp' && x.kind === 'audio') a0 = x.packetsReceived; });
      window.__a0 = window.__a0 || a0; return a0 > window.__a0 + 40;
    }), 15000, 500);
    ok('2nd call: audio flows to host', !!(await audio2(host)));
    ok('2nd call: audio flows to guest', !!(await audio2(guest)));
    await guest.click('#call-end');
    ok('2nd call ends', !!(await until(async () => (await st(host)).call === 'idle', 8000)));
  },
  async secure(browser) {
    const { host, guest, up } = await pair(browser, { secure: true });
    ok('secure session established', !!up && (await st(guest)).mode === 's');
    await sendText(host, 'секрет');
    ok('guest receives', !!(await hasText(guest, 'секрет')));
    ok('nothing persisted on guest', (await guest.evaluate(() => new Promise(r => { const q = indexedDB.open('vzhooh'); q.onsuccess = () => { const d = q.result; if (!d.objectStoreNames.contains('rooms')) return r(0); const t = d.transaction(['rooms', 'msgs']); const a = t.objectStore('rooms').count(), b = t.objectStore('msgs').count(); t.oncomplete = () => r(a.result + b.result); }; q.onerror = () => r(-1); }))) === 0);
    // auto-delete timer
    await host.click('#menu-btn');
    await host.selectOption('.menu select', '30');
    await host.evaluate(() => { const r = [...__vz.rooms.values()][0]; r.rec.timer = 2; r.sendR({ t: 'tm', s: 2 }); });
    await host.waitForTimeout(600);
    await sendText(host, 'исчезну');
    ok('timed message arrives', !!(await hasText(guest, 'исчезну')));
    ok('timed message auto-deletes on both', !!(await until(async () => !(await guest.evaluate(() => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === 'исчезну'))) && !(await host.evaluate(() => [...document.querySelectorAll('.msg .txt')].some(e => e.textContent === 'исчезну'))), 8000)));
    // guest disconnects → both wiped
    await guest.click('#menu-btn');
    await guest.getByRole('button', { name: /Разорвать соединение/ }).click();
    ok('secure room destroyed on both sides', !!(await until(async () => !(await st(host)) && !(await st(guest)), 8000)));
  },
  async curtain(browser, env) {
    env.mq.state.curtain = 16000;
    const { host, guest, up } = await pair(browser, { hostConf: { nop2p: true }, guestConf: { nop2p: true } });
    ok('session under 16 KB curtain', !!up);
    let delivered = 0;
    for (let i = 0; i < 40; i++) { await sendText(host, 'msg ' + i + ' ' + require('crypto').randomBytes(300).toString('base64')); await host.waitForTimeout(120); }
    const all = await until(async () => { delivered = await guest.evaluate(() => document.querySelectorAll('.msg:not(.me) .txt').length); return delivered >= 40; }, 60000, 500);
    ok('40 messages (~20 KB) delivered through freezing connections', !!all, delivered + '/40, frozen conns: ' + env.mq.state.frozen + ', total conns: ' + env.mq.state.conns);
    const rot = await guest.evaluate(() => __vz.wire.conns.map(c => ({ curtain: c.curtain, at: c.rotateAt })));
    ok('freeze detected, rotation enabled', rot.some(r => r.curtain), JSON.stringify(rot));
    env.mq.state.curtain = 0;
  },
  async pairing(browser) {
    const srv = require('./serve.cjs');
    const PASS = 'correct horse battery staple';
    const host = await ctx(browser);
    await host.goto(URL0 + '#set');
    await host.fill('input[autocomplete=new-password] >> nth=0', PASS);
    await host.fill('input[autocomplete=new-password] >> nth=1', PASS);
    await host.getByRole('button', { name: 'Создать ключ владельца' }).click();
    await host.waitForSelector('textarea.mono');
    const file = await host.inputValue('textarea.mono');
    ok('owner file generated', JSON.parse(file).v === 1 && !file.includes(PASS));
    srv.overrides['/owner.json'] = file;
    try {
      await host.goto(URL0); await host.reload();
      ok('claimed site: no "new chat" before sign-in', await host.getByRole('button', { name: /Новый чат/ }).count() === 0);
      await host.getByRole('button', { name: 'Вход владельца' }).click();
      await host.fill('input[type=password]', 'wrong password!!');
      await host.getByRole('button', { name: 'Войти' }).click();
      ok('wrong passphrase rejected', !!(await until(() => host.evaluate(() => document.querySelector('.toast')?.textContent === 'Неверный пароль'))));
      await host.fill('input[type=password]', PASS);
      await host.getByRole('button', { name: 'Войти' }).click();
      ok('owner signed in', !!(await until(async () => await host.getByRole('button', { name: /Новый чат/ }).count() === 1)));
      await host.reload();
      ok('owner remembered after reload', !!(await until(async () => await host.getByRole('button', { name: /Новый чат/ }).count() === 1)));
      // a new device shows a pairing QR; the owner opens its link
      const dev = await ctx(browser);
      await dev.goto(URL0);
      const purl = await until(() => dev.evaluate(() => document.querySelector('.qrbox')?.dataset.url));
      ok('device shows pairing QR', !!purl && purl.includes('#p='));
      await host.goto(purl);
      await host.getByRole('button', { name: /Быстрый/ }).click();
      const up = await until(async () => { const a = await st(host), b = await dev.evaluate(() => { const r = [...__vz.rooms.values()].find(x => !x.rec.tmp); return r ? { state: r.state, direct: r.direct } : null; }); return a && b && a.state === 'up' && b.state === 'up'; });
      ok('paired: session up (owner signature verified)', !!up);
      ok('device jumped into the chat', !!(await until(() => dev.evaluate(() => location.hash.startsWith('#r=')))));
      await sendText(host, 'файл для компа');
      ok('device receives text', !!(await hasText(dev, 'файл для компа')));
      // normal invite on a claimed site
      const link = await makeRoom(host);
      const guest = await ctx(browser);
      await guest.goto(link);
      ok('invite works on claimed site', !!(await until(async () => (await st(guest))?.state === 'up')));
      // second admin device by QR (no passphrase typed on it)
      const dev2 = await ctx(browser);
      await dev2.goto(URL0 + '#own');
      const aurl = await until(() => dev2.evaluate(() => document.querySelector('.qrbox')?.dataset.url));
      ok('new device shows admin QR', !!aurl && aurl.includes('#a='));
      await host.goto(aurl);
      await host.click('#grant-yes');
      ok('device became admin by QR', !!(await until(async () => await dev2.locator('#act-chat').count() === 1, 12000)));
      const link2 = await makeRoom(dev2);
      const g2 = await ctx(browser);
      await g2.goto(link2);
      ok('guest accepts a room hosted by the delegated admin', !!(await until(async () => (await st(g2))?.state === 'up', 15000)));
      await dev2.goto(URL0); await dev2.reload();
      ok('delegated admin remembered after reload', !!(await until(async () => await dev2.locator('#act-chat').count() === 1)));
      // introductions on a claimed site: a friend hosts the room, the other friend must accept it
      await host.goto(URL0 + '#adm');
      console.log('   host rooms:', JSON.stringify(await until(async () => { const x = await host.evaluate(() => [...__vz.rooms.values()].map(r => [r.rec.name, r.state, r.online, !!r.rec.pair])); return x.filter(y => y[1] === 'up').length >= 2 ? x : null; }, 15000)), await host.evaluate(() => [location.hash, __vz.isAdmin]));
      await host.waitForSelector('#intro-do');
      await host.click('#intro-do');
      const introUp = p => until(() => p.evaluate(() => { const r = [...__vz.rooms.values()].find(x => x.rec.intro); return r && r.state === 'up'; }), 20000);
      ok('introduced friends connect on a claimed site', !!(await introUp(dev)) && !!(await introUp(guest)));
      ok('friend still cannot create chats', await guest.evaluate(() => !__vz.isAdmin));
      // an impostor (does not have the owner key) creates a room: guests must refuse it
      const fake = await ctx(browser);
      await fake.route('**/owner.json', r => r.fulfill({ contentType: 'application/json', body: '{}' }));
      const flink = await makeRoom(fake);
      const victim = await ctx(browser);
      await victim.goto(flink);
      const rej = await until(async () => (await st(victim))?.reject, 10000);
      ok('room of a non-owner is refused', rej === 'sig', String(rej));
    } finally { srv.overrides['/owner.json'] = '{}'; }
  },
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  require('./serve.cjs').overrides['/owner.json'] = '{}';   // tests run as an unclaimed site unless a test claims it
  const web = await serve(DIST, WEB);
  const env = { mq: await broker(MQ) };
  const browser = await chromium.launch({ proxy: process.env.REAL ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'] });
  for (const [name, fn] of Object.entries(tests)) {
    if (only && name !== only) continue;
    console.log('▶ ' + name);
    const t0 = Date.now();
    try { await fn(browser, env); } catch (e) { console.log('  ✗ exception: ' + (e.stack || e).toString().split('\n').slice(0, 4).join(' | ')); failed++; }
    for (const c of browser.contexts()) await c.close();
    console.log('  (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
  }
  await browser.close(); await env.mq.close(); web.close();
  console.log(failed ? `\nFAILED: ${failed}` : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})();
