// msg-ui.js — the Messages tab: private conversations, adding a contact, groups, passcode. The exchange itself is
// in app.js (ROOM.sendPrivate, ROOM.pair …), the encryption in seal.js.
(() => {
  const $ = id => document.getElementById(id);
  const { priv, esc, avatar, icon, illustration, toast } = ROOM;
  const root = $('tab-messages'), scrim = $('scrim'), sheet = $('sheet');
  const { hex, unhex, enc } = RN;
  let tid = null, shown = '', sheetKind = null, expH = 168, lastList = '';

  const nameOfCid = cid => { const c = priv.ready && priv.contact(cid); return (c && c.name) || ROOM.store.nameOf(unhex(cid)) || 'Phone ' + cid.slice(0, 4); };
  const threadName = t => { if (t.startsWith('c:')) return nameOfCid(t.slice(2)); const g = priv.s.groups[t.slice(2)]; return g ? g.name || 'Group' : 'Group'; };
  const when = ts => { const d = new Date(ts * 1000), n = new Date(); return d.toDateString() === n.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  // ---------- views ----------
  function render() {
    if (ROOM.tab !== 'messages') { if (sheetKind) renderSheet(); return; }
    const key = priv.locked ? 'lock' : tid ? 't:' + tid : 'list';
    if (key !== shown) { lastList = ''; shown = key; root.innerHTML = priv.locked ? lockHtml() : tid ? threadHtml() : '<div id="mlist"></div>'; if (tid && !priv.locked) wireComposer(); }
    if (!priv.locked) { if (tid) renderThread(); else renderList(); }
    if (sheetKind) renderSheet();
  }
  ROOM.privListeners.push(render);

  function lockHtml() {
    return '<div class="card lockbox">' + icon('lock') + '<div style="font-weight:700;font-size:20px">Private messages are locked</div>' +
      '<div class="dim small">Enter this phone\'s passcode. While locked, this phone still carries sealed messages for others, and keeps the ones for you until you unlock.</div>' +
      '<div class="row"><input type="password" id="mpass" inputmode="numeric" placeholder="Passcode" autocomplete="current-password"><button class="violet" id="munlock">Unlock</button></div><div id="mpasserr" class="small bad"></div></div>';
  }
  async function unlock() {
    const p = $('mpass').value; if (!p) return; $('munlock').disabled = true; $('munlock').textContent = 'Checking…';
    const ok = await ROOM.unlock(p);
    if (!ok) { $('munlock').disabled = false; $('munlock').textContent = 'Unlock'; $('mpasserr').textContent = 'That passcode is not right.'; $('mpass').select(); }
  }

  function renderList() {
    const list = priv.list(), pairNote = ROOM.pair.noticeAt && Date.now() - ROOM.pair.noticeAt < 60000 && !ROOM.pair.on;
    const rows = list.map(x => {
      const k = x.tid.slice(2), last = x.last, who = x.group && last && last.dir === 'in' ? nameOfCid(last.author) + ': ' : last && last.dir === 'out' ? 'You: ' : '';
      return '<div class="convo" role="button" tabindex="0" data-open="' + x.tid + '">' + avatar(k, x.name, x.group ? 'grp' : '') + '<div class="main"><div class="between"><div class="nm">' + esc(x.name) + (x.group ? ' <span class="tiny faint">' + x.n + ' members</span>' : '') + '</div><span class="tiny faint">' + (last ? when(last.ts) : '') + '</span></div>' +
        '<div class="between"><div class="pv">' + (last ? esc(who + last.text) : x.group ? 'New group' : 'Added in person · say hello') + '</div>' + (x.unread ? '<span class="count">' + x.unread + '</span>' : '') + '</div></div></div>';
    }).join('');
    const S = priv.s, made = priv.receive.made, days = Math.floor((Date.now() / 1000 - made) / 86400);
    const expanded = $('securityInfo')?.open || false;
    const age = days < 1 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago';
    const html =
      '<div class="messageHeader"><div><h1>Messages</h1><span class="lockHint">' + icon('lock', 'sm') + 'End-to-end encrypted</span></div>' +
        '<div class="messageActions"><button data-m="pair">' + icon('plus','sm') + 'Add contact</button>' +
          '<button class="ghost" data-m="group"' + (Object.keys(S.contacts).length ? '' : ' disabled title="Add a contact first"') + '>' + icon('users','sm') + 'New group</button></div></div>' +
      (pairNote ? '<div class="alert">' + icon('users','sm') + '<div>A nearby phone is adding a contact. If you’re together, tap <b>Add contact</b>.</div></div>' : '') +
      (list.length ? '<div class="card flat">' + rows + '</div>' :
        '<div class="card empty">' + illustration('messages') + '<strong>No conversations yet</strong>' +
          '<div class="small">Meet in person and tap <b>Add contact</b> on both phones to start a private conversation.</div></div>') +
      '<a class="card musicLink" href="music.html"><span class="musicIcon">' + icon('music') + '</span><div class="grow"><strong>Music messages</strong><div class="small dim">Send or receive a message in a song</div></div>' + icon('chev','sm') + '</a>' +
      '<section class="card security"><h2>' + icon('shield') + 'Security</h2>' +
        '<div class="between pass"><div><strong>Passcode</strong><div class="small dim">' + (priv.hasPass ? 'Your contacts, keys and messages are encrypted on this device.' : 'Anyone with access to this device can read your messages.') + '</div></div>' +
        (priv.hasPass ? '<div class="row"><button class="ghost sm" data-m="lock">Lock now</button><button class="quiet sm" data-m="pass">Change</button></div>' : '<button class="ghost sm" data-m="pass">Set passcode</button>') + '</div>' +
        '<details id="securityInfo"' + (expanded ? ' open' : '') + '><summary>Privacy and data</summary><div class="securityBody small dim">' +
          '<p><b>In transit.</b> Messages are encrypted here. Other phones can relay them without reading the contents or seeing who they’re for. Message lengths are padded.</p>' +
          '<p><b>Nearby listeners</b> can still detect when phones transmit and roughly how much data they exchange.</p>' +
          '<p><b>Contacts.</b> Compare the codes on both screens before adding someone. If they differ, cancel the exchange. Group members sign their messages.</p>' +
          '<p><b>Receive keys</b> change weekly. Your current key was created ' + age + '. Once an old key is deleted, this device can no longer decrypt transmissions made to it.</p>' +
          '<div><button class="danger sm" data-m="erase">Erase private data</button></div></div></details></section>';
    if (lastList !== html) {
      $('mlist').innerHTML = html;
      lastList = html;
    }
  }

  function threadHtml() {
    return '<div class="thread-head"><button class="quiet back" aria-label="All conversations" data-m="back">' + icon('back') + '</button><div id="mhead" style="display:flex;gap:10px;align-items:center;flex:1;min-width:0"></div><button class="quiet sm" data-m="details">Details</button></div>' +
      '<div id="mdetails" class="card" style="display:none"></div>' +
      '<div class="bubbles" id="mbub"></div>' +
      '<div class="composer"><div class="r"><textarea id="mtext" rows="1" placeholder="Private message"></textarea><button class="send" id="msend" aria-label="Send message" disabled>' + icon('send') + '</button></div>' +
      '<div class="between" style="padding:0 8px 2px 0"><span id="mcost" class="tiny faint">End-to-end encrypted</span><select id="mexp" aria-label="Message lifetime" class="chip"><option value="24">Expires in 1 day</option><option value="168">Expires in 1 week</option><option value="720">Expires in 30 days</option></select></div></div>';
  }
  function renderThread() {
    const isG = tid.startsWith('g:'), k = tid.slice(2), t = priv.s.threads[tid] || [], nm = threadName(tid);
    if (isG && !priv.s.groups[k] || !isG && !priv.contact(k)) { tid = null; return render(); }
    const sub = isG ? priv.s.groups[k].members.length + ' members · every message signed' : 'Check code ' + (priv.contact(k).code || '—');
    $('mhead').innerHTML = avatar(k, nm, isG ? 'grp' : '') + '<div style="min-width:0"><div style="font-weight:700">' + esc(nm) + '</div><div class="tiny faint">' + esc(sub) + '</div></div>';
    let day = '', h = '';
    for (const m of t) {
      const d = new Date(m.ts * 1000).toDateString(); if (d !== day) { day = d; h += '<div class="day">' + new Date(m.ts * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + '</div>'; }
      h += '<div class="bub ' + m.dir + '">' + (isG && m.dir === 'in' ? '<div class="from">' + esc(nameOfCid(m.author)) + (m.ok ? '' : ' · <span class="bad">signature does not match a member</span>') + '</div>' : '') + esc(m.text) +
        '<div class="meta">' + when(m.ts) + (m.song ? (m.dir === 'out' ? ' · encoded in a song' : ' · received in a song') : m.dir === 'out' ? ' · encrypted' : '') + '</div>' +
        (m.dir === 'out' && !m.song ? '<div class="transfer" id="tx-' + esc(m.id) + '#' + RN.SEAL + '" hidden></div>' : '') + '</div>';
    }
    const box = $('mbub'), atEnd = box.innerHTML === '' || window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    if (box.dataset.sig !== String(t.length) + nm) {
      box.innerHTML = h || '<div class="empty">' + icon('lock') + '<div>No messages yet</div><div class="small faint">Messages stay encrypted as other phones pass them along. Delivery can take a minute or more. Keep both screens awake.</div></div>';
      ROOM.progress.refresh();
      box.dataset.sig = String(t.length) + nm; if (atEnd) window.scrollTo(0, document.body.scrollHeight);
    }
    if (priv.s.unread[tid] && document.visibilityState === 'visible') { priv.markRead(tid); ROOM.renderTabs && ROOM.renderTabs(); }
    const det = $('mdetails');
    if (det.style.display !== 'none') det.innerHTML = isG ?
      '<div class="small" style="display:grid;gap:6px"><b>Members</b>' + priv.s.groups[k].members.map(p => { const c = hex(RN.shortOf(RN.unb64(p))); return '<div class="row">' + avatar(c, nameOfCid(c), 'sm') + esc(c === hex(RN.shortOf(ROOM.id.pub)) ? 'You' : nameOfCid(c)) + '</div>'; }).join('') +
      '<div class="row" style="margin-top:6px"><button class="ghost sm" data-m="rename">Rename</button><button class="danger sm" data-m="leave">Leave group</button></div></div>' :
      '<div class="small" style="display:grid;gap:6px"><div>Check code when you met: <b class="mono" style="color:var(--text)">' + esc(priv.contact(k).code || '—') + '</b></div><div class="tiny faint">Id <code>' + k + '</code></div>' +
      '<div class="row" style="margin-top:6px"><button class="ghost sm" data-m="rename">Rename</button><button class="danger sm" data-m="remove">Remove contact</button></div></div>';
  }
  function wireComposer() {
    const ta = $('mtext'), btn = $('msend'), sel = $('mexp'); sel.value = String(expH);
    const upd = () => {
      const text = ta.value.trim(), n = enc.encode(text).length, g = tid.startsWith('g:'), max = g ? Seal.MAX_GTEXT : Seal.MAX_TEXT;
      const size = Seal.sizeForText(text, g, $('compress').checked), saved = Seal.sizeFor(n, g) - size;
      btn.disabled = !n || n > max;
      $('mcost').textContent = !n ? 'End-to-end encrypted' : n > max ? 'Too long: ' + n + ' of ' + max + ' bytes' : size + ' B sealed' + (saved ? ' · saved ' + saved + ' B' : '') + ' · ~' + ROOM.airtimeFor(size) + ' s of data audio';
      ta.style.height = 'auto'; ta.style.height = Math.min(140, ta.scrollHeight) + 'px';
    };
    ta.oninput = upd; sel.onchange = () => { expH = +sel.value; };
    ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } };
    btn.onclick = send; upd();
    function send() {
      const text = ta.value.trim(); if (!text) return;
      try { ROOM.sendPrivate(tid, text, expH); } catch (e) { toast(e.message); return; }
      ta.value = ''; upd(); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      if (!ROOM.started()) toast('Saved. Turn on Undertone to send.');
    }
  }

  // ---------- sheets ----------
  let opener;
  function openSheet(kind) {
    $('toast').classList.remove('show');
    opener = document.activeElement;
    sheetKind = kind; scrim.classList.add('open');
    sheet.dataset.kind = ''; sheet.dataset.html = '';
    renderSheet();
    sheet.setAttribute('aria-label', sheet.querySelector('h2')?.textContent || 'Messages');
    for (const el of document.querySelectorAll('header,main')) el.inert = true;
    (sheet.querySelector('input') || sheet).focus();
  }
  function closeSheet() { if (sheetKind === 'pair') ROOM.pair.stop(); sheetKind = null; scrim.classList.remove('open'); sheet.innerHTML = ''; render();
    for (const el of document.querySelectorAll('header,main')) el.inert = false;
    opener?.focus();
  }
  scrim.addEventListener('click', e => { if (e.target === scrim) closeSheet(); });
  function renderSheet() {
    if (!sheetKind) return;
    if (sheetKind === 'pair') return renderPair();
    if (sheet.dataset.kind === sheetKind) return;            // forms: drawn once, so typing is not interrupted
    sheet.dataset.kind = sheetKind;
    if (sheetKind === 'group') {
      const cs = Object.entries(priv.s.contacts);
      sheet.innerHTML = '<div class="grab"></div><h2>New group</h2><input type="text" id="gname" placeholder="Group name" maxlength="40">' +
        '<div>' + cs.map(([cid]) => '<label class="pick"><input type="checkbox" value="' + cid + '" style="accent-color:var(--violet)">' + avatar(cid, nameOfCid(cid), 'sm') + esc(nameOfCid(cid)) + '</label>').join('') + '</div>' +
        '<div class="tiny faint">Each member gets an invitation, sealed to them. Group messages are sealed with a key only members hold, and signed by whoever wrote them.</div>' +
        '<div class="row"><button class="violet grow" id="gmake">Create group</button><button class="ghost" data-m="close">Cancel</button></div>';
      $('gmake').onclick = () => {
        const name = $('gname').value.trim(), picked = [...sheet.querySelectorAll('input[type=checkbox]:checked')].map(x => x.value);
        if (!name || !picked.length) { toast('Give it a name and pick at least one contact'); return; }
        const gid = ROOM.createGroup(name, picked); tid = 'g:' + gid; closeSheet(); toast('Group made. Invitations are on their way.');
      };
    }
    if (sheetKind === 'pass') {
      sheet.innerHTML = '<div class="grab"></div><h2>' + (priv.hasPass ? 'Change passcode' : 'Set a passcode') + '</h2>' +
        '<div class="small dim">Your contacts, keys and private messages are then stored encrypted, and need the passcode each time Undertone opens. <b>If you forget it, they cannot be recovered.</b></div>' +
        '<input type="password" id="p1" inputmode="numeric" placeholder="New passcode (4+ characters)" autocomplete="new-password"><input type="password" id="p2" inputmode="numeric" placeholder="Confirm passcode" autocomplete="new-password">' +
        '<div id="perr" class="small bad"></div>' +
        '<div class="row"><button class="violet grow" id="psave">Save passcode</button>' + (priv.hasPass ? '<button class="danger" id="poff">Turn off</button>' : '') + '<button class="ghost" data-m="close">Cancel</button></div>';
      $('psave').onclick = async () => {
        const a = $('p1').value, b = $('p2').value;
        if (a.length < 4) { $('perr').textContent = 'Use at least 4 characters. Longer is much harder to guess.'; return; }
        if (a !== b) { $('perr').textContent = 'The two do not match.'; return; }
        $('psave').disabled = true; $('psave').textContent = 'Saving…';
        try { await priv.setPass(a); closeSheet(); toast(priv.fullErr || 'Passcode set'); }
        catch (e) { closeSheet(); toast(e.message); }
      };
      if ($('poff')) $('poff').onclick = () => { if (confirm('Turn off the passcode? Private messages will be stored unencrypted on this phone.')) { priv.removePass(); closeSheet(); } };
    }
  }
  function renderPair() {
    const pair = ROOM.pair, found = pair.found(), saved = found.some(f => f.added);
    let h = '<div class="grab"></div><div class="between"><h2>' +
      (saved ? 'Contact added' : found.length ? 'Compare codes' : 'Add a contact') +
      '</h2><span class="badge lock">' + esc(pair.mode) + '</span></div>';
    if (pair.on) h += '<div id="pairProgress" class="pairProgress"></div>';
    if (pair.error) h += '<div role="alert" class="alert red">' + icon('warn','sm') + '<div>' + esc(pair.error) + '</div></div>';
    if (!pair.on) {
      if (priv.ready) h += '<button class="wide" data-m="pairRetry">Try again</button>';
      else h += '<div class="small dim">Close this window and unlock Messages to continue.</div>';
    } else if (pair.listening()) {
      h += '<div class="pairSearch"><div class="radar" aria-hidden="true"><span></span><span></span><span></span><b></b></div>' +
        '<strong id="pairState" role="status"></strong><span id="pairHint" class="small dim"></span></div>' +
        '<ol class="steps"><li><span>Open <b>Messages → Add contact</b> on the other device.</span></li>' +
        '<li><span>Pairing can take a minute or more. Keep both screens awake and the devices close together.</span></li>' +
        '<li><span>Compare the six digits on both screens.</span></li></ol>';
    }
    for (const f of found) {
      const nm = f.known || 'Device ' + f.cid.slice(0,4);
      h += '<div class="found"><div class="row">' + avatar(f.cid,nm) +
        '<div class="grow"><strong>' + esc(f.added ? nameOfCid(f.cid) : nm) + '</strong><div class="tiny faint">' +
        (f.added ? 'Saved on this device' : 'Nearby device') + '</div></div>' + icon('lock','sm') + '</div>' +
        '<div class="digits">' + esc(f.code) + '</div>' +
        (f.added ? '<div class="ok small">Confirm the same code on the other device too.</div><div class="row"><input type="text" class="grow" aria-label="Contact name" maxlength="40" id="cname-' + f.k + '" value="' + esc(nameOfCid(f.cid)) + '" placeholder="Their name"><button class="ghost sm" data-cname="' + f.k + '" data-cid="' + f.cid + '">Save name</button></div>'
          : '<div class="small dim" style="text-align:center">Wait until both screens show this exact code, then confirm on both devices.</div><div class="row"><button class="violet grow" data-yes="' + f.k + '">Yes, same code</button><button class="ghost" data-no="' + f.k + '">No</button></div>') + '</div>';
    }
    h += '<button class="ghost wide" data-m="close">' + (saved ? 'Done' : pair.on ? 'Cancel' : 'Close') + '</button>';
    const focus = document.activeElement && document.activeElement.id;
    if (sheet.dataset.html !== h) {
      sheet.innerHTML = h;
      sheet.dataset.html = h;
      sheet.setAttribute('aria-label',sheet.querySelector('h2').textContent);
      if (focus && $(focus)) $(focus).focus();
    }
    if (pair.on) ROOM.progress.pair($('pairProgress'), pair.step, pair.elapsed);
    if ($('pairState')) {
      const hint = !ROOM.started() ? 'Allow microphone access when prompted.' : pair.elapsed >= 15 ?
        'Retrying automatically. Check media volume and use ' + pair.mode + ' on both devices.' :
        'The code appears after the devices exchange keys.';
      if ($('pairState').textContent !== pair.state) $('pairState').textContent = pair.state;
      if ($('pairHint').textContent !== hint) $('pairHint').textContent = hint;
    }
  }

  // ---------- actions ----------
  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-m],[data-open],[data-yes],[data-no],[data-cname],#munlock'); if (!t) return;
    const d = t.dataset;
    if (t.id === 'munlock') return unlock();
    if (d.open) { tid = d.open; shown = ''; render(); window.scrollTo(0, document.body.scrollHeight); return; }
    if (d.yes) { const cid = ROOM.pair.confirm(d.yes); if (cid) toast('Contact added'); return renderPair(); }
    if (d.no) { ROOM.pair.reject(d.no); return renderPair(); }
    if (d.cname) { const v = $('cname-' + d.cname).value.trim(); if (v) { priv.rename('c:' + d.cid, v); toast(priv.fullErr || 'Saved'); } return; }
    switch (d.m) {
      case 'pairRetry': return ROOM.pair.start();
      case 'pair': if (!priv.ready) return; ROOM.pair.start(); return openSheet('pair');
      case 'group': return openSheet('group');
      case 'pass': return openSheet('pass');
      case 'close': return closeSheet();
      case 'lock': priv.lock(); tid = null; shown = ''; return render();
      case 'back': tid = null; shown = ''; return render();
      case 'details': { const el = $('mdetails'); el.style.display = el.style.display === 'none' ? '' : 'none'; return renderThread(); }
      case 'rename': { const v = prompt('Name', threadName(tid)); if (v && v.trim()) priv.rename(tid, v.trim()); shown = ''; return render(); }
      case 'remove': if (confirm('Remove this contact and your conversation with them? To write to them again you would need to meet and add them again.')) { priv.removeContact(tid.slice(2)); delete priv.s.threads[tid]; priv.changed(); tid = null; shown = ''; render(); } return;
      case 'leave': if (confirm('Leave this group? You will stop reading its messages on this phone.')) { priv.leaveGroup(tid.slice(2)); delete priv.s.threads[tid]; priv.changed(); tid = null; shown = ''; render(); } return;
      case 'erase': return ROOM.erasePrivate();
    }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'mpass') unlock(); if (e.key === 'Escape' && sheetKind) closeSheet(); });
  setInterval(() => { if (sheetKind === 'pair' && ROOM.pair.listening()) renderPair(); }, 350);
  render();
})();
