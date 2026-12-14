import * as C from './config.js';
import * as K from './crypto.js';

// ====================================================================
//  Setup
// ====================================================================
const sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});
const BUCKET = 'hz-media';
const LS_KEY = 'hz_shared_key';
const PAGE = 60;
const REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
const isTouch = matchMedia('(pointer: coarse)').matches;

const $ = (s) => document.querySelector(s);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const emailOf = (u) => `${u.trim().toLowerCase()}@howzapp.local`;

const S = {
  status: null, me: null, peer: null, config: null,
  secret: null, chatKey: null,
  msgs: new Map(), order: [], nodes: new Map(),
  hasMore: false, replyTo: null,
  peerOnline: false, typingTimer: null, lastTypingSent: 0,
  dbChannel: null, room: null, heartbeat: null,
  unread: 0, installPrompt: null, started: false,
};

// ====================================================================
//  Small UI helpers
// ====================================================================
function show(screen) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== screen);
}

let toastTimer;
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function modal({ title, text, node, input, actions }) {
  return new Promise((resolve) => {
    const wrap = $('#modal');
    const card = $('#modal-card');
    card.replaceChildren();
    if (title) card.append(h('h2', null, title));
    if (text) for (const p of [].concat(text)) card.append(h('p', null, p));
    if (node) card.append(node);
    let inp = null;
    if (input) {
      inp = h('input');
      Object.assign(inp, { autocapitalize: 'none', autocomplete: 'off' }, input);
      card.append(inp);
    }
    const row = h('div', 'modal-actions');
    const done = (value) => { wrap.classList.add('hidden'); wrap.onclick = null; resolve(value); };
    for (const a of actions || [{ label: 'OK', value: true }]) {
      const b = h('button', a.danger ? 'danger' : '', a.label);
      b.onclick = () => done(a.value === 'input' ? (inp?.value ?? '') : a.value);
      row.append(b);
    }
    card.append(row);
    wrap.onclick = (e) => { if (e.target === wrap) done(null); };
    wrap.classList.remove('hidden');
    if (inp) setTimeout(() => inp.focus(), 50);
  });
}

function openSheet(nodes) {
  const wrap = $('#sheet');
  $('#sheet-card').replaceChildren(...nodes);
  wrap.classList.remove('hidden');
  wrap.onclick = (e) => { if (e.target === wrap) closeSheet(); };
}
function closeSheet() { $('#sheet').classList.add('hidden'); }
function sheetItem(icon, label, fn, danger) {
  const b = h('button', 'item' + (danger ? ' danger' : ''));
  b.append(h('span', null, icon), h('span', null, label));
  b.onclick = () => { closeSheet(); fn(); };
  return b;
}

function openViewer(url, kind) {
  const body = $('#viewer-body');
  let el;
  if (kind === 'video') {
    el = h('video');
    Object.assign(el, { src: url, controls: true, autoplay: true, playsInline: true });
  } else {
    el = h('img');
    el.src = url;
  }
  body.replaceChildren(el);
  $('#viewer').classList.remove('hidden');
  history.pushState({ viewer: 1 }, '');
}
function closeViewer() {
  if ($('#viewer').classList.contains('hidden')) return;
  $('#viewer-body').replaceChildren();
  $('#viewer').classList.add('hidden');
}
$('#viewer-close').onclick = () => history.back();
window.addEventListener('popstate', closeViewer);

const ERRORS = {
  already_setup: 'HowzApp is already set up. Log in, or join with the shared key.',
  bad_username: 'Username must be 3–20 letters, numbers or _.',
  short_password: 'Password must be at least 6 characters.',
  wrong_key: "That shared key isn't right.",
  locked: 'Too many wrong key attempts. Locked for 15 minutes.',
  full: 'This HowzApp already has its two people.',
  not_setup: 'Nobody has set up HowzApp yet.',
  username_taken: 'That username is already taken.',
  no_user: 'No one with that username.',
  other_must_confirm: 'Your person has to confirm the reset.',
  no_request: 'There is no reset request any more.',
  bad_request: 'Something was missing. Please try again.',
};
const errText = (code) => ERRORS[code] || code || 'Something went wrong.';

function fmtTime(t) { return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(t) {
  const d = new Date(t);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  if (today - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtDur(s) { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function fmtBytes(b) {
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

// ====================================================================
//  Login / setup / join
// ====================================================================
const forms = ['setup', 'join', 'login', 'forgot', 'key'];

function showForm(name, error = '') {
  show('screen-auth');
  for (const f of forms) $(`#form-${f}`).classList.toggle('hidden', f !== name);
  const users = S.status?.users ?? 0;
  $('#auth-tabs').classList.toggle('hidden', !(users === 1 && (name === 'login' || name === 'join')));
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  $('#login-key-label').classList.toggle('hidden', !!localStorage.getItem(LS_KEY));
  $('#auth-error').textContent = error;
  $('#auth-sub').textContent = name === 'setup' ? 'Set up your private chat for two.' : 'A private chat for two.';
}
const authError = (msg) => { $('#auth-error').textContent = msg; };

async function busy(form, fn) {
  const btn = form.querySelector('.btn');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Please wait…';
  authError('');
  try { await fn(); } catch (e) {
    console.error(e);
    authError(e?.message?.includes('fetch') ? "Can't connect. Check your internet." : (e?.message || 'Something went wrong.'));
  } finally { btn.disabled = false; btn.textContent = label; }
}

async function loadStatus() {
  const { data, error } = await sb.rpc('hz_status');
  if (error) {
    if (/hz_status|function|schema cache/i.test(error.message)) {
      throw new Error('The database is not set up yet. Run supabase/setup.sql in the Supabase SQL Editor.');
    }
    throw error;
  }
  S.status = data;
  return data;
}

async function showAuth(preferred, error) {
  show('screen-loading');
  try {
    const st = await loadStatus();
    if (st.users === 0) return showForm('setup', error);
    if (st.users === 1) return showForm(preferred === 'join' ? 'join' : preferred || 'login', error);
    return showForm(preferred === 'forgot' ? 'forgot' : 'login', error);
  } catch (e) {
    showForm('login');
    for (const f of forms) $(`#form-${f}`).classList.add('hidden');
    authError(e.message?.includes('fetch') ? "Can't connect. Check your internet and refresh." : e.message);
  }
}

async function signIn(username, password) {
  const { error } = await sb.auth.signInWithPassword({ email: emailOf(username), password });
  if (error) throw new Error(/invalid/i.test(error.message) ? 'Wrong username or password.' : error.message);
}

function readForm(form) { return Object.fromEntries(new FormData(form).entries()); }

function keyStrength(k) {
  k = k.trim();
  if (!k) return '';
  if (k.length < 6) return '⚠️ Too short (min 6).';
  if (k.length < 12) return '🟠 OK, but a longer key protects your chat better. Tap 🎲 for a strong one.';
  return '🟢 Strong key.';
}

$('#gen-key').onclick = () => {
  const inp = $('#form-setup [name=key]');
  inp.value = K.generateKey();
  $('#key-strength').textContent = keyStrength(inp.value);
};
$('#form-setup [name=key]').oninput = (e) => { $('#key-strength').textContent = keyStrength(e.target.value); };

$('#form-setup').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  busy(form, async () => {
    const f = readForm(form);
    if (f.password !== f.password2) return authError("Passwords don't match.");
    const key = f.key.trim();
    if (key.length < 6) return authError('Shared key must be at least 6 characters.');
    const salt = K.randomSalt();
    const [verifier, chatKey] = await Promise.all([K.deriveVerifier(key, salt), K.deriveChatKey(key, salt)]);
    const keyCheck = await K.makeKeyCheck(chatKey);
    const { data, error } = await sb.rpc('hz_setup', {
      p_username: f.username.trim(), p_password: f.password, p_salt: salt, p_verifier: verifier, p_key_check: keyCheck,
    });
    if (error) throw error;
    if (!data.ok) return authError(errText(data.error));
    await signIn(f.username, f.password);
    localStorage.setItem(LS_KEY, key);
    form.reset();
    showShare(key);
  });
};

$('#form-join').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  busy(form, async () => {
    const f = readForm(form);
    if (f.password !== f.password2) return authError("Passwords don't match.");
    const st = await loadStatus();
    if (!st.salt) return authError(errText('not_setup'));
    const key = f.key.trim();
    const verifier = await K.deriveVerifier(key, st.salt);
    const { data, error } = await sb.rpc('hz_join', { p_username: f.username.trim(), p_password: f.password, p_verifier: verifier });
    if (error) throw error;
    if (!data.ok) return authError(errText(data.error));
    await signIn(f.username, f.password);
    localStorage.setItem(LS_KEY, key);
    form.reset();
    afterLogin();
  });
};

$('#form-login').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  busy(form, async () => {
    const f = readForm(form);
    await signIn(f.username, f.password);
    if (f.key && f.key.trim()) localStorage.setItem(LS_KEY, f.key.trim());
    form.reset();
    afterLogin();
  });
};

$('#form-forgot').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  busy(form, async () => {
    const f = readForm(form);
    const st = await loadStatus();
    if (!st.salt) return authError(errText('not_setup'));
    const verifier = await K.deriveVerifier(f.key, st.salt);
    const { data, error } = await sb.rpc('hz_reset_password', { p_username: f.username.trim(), p_password: f.password, p_verifier: verifier });
    if (error) throw error;
    if (!data.ok) return authError(errText(data.error));
    form.reset();
    showForm('login');
    toast('Password changed ✅ Log in with your new password.');
  });
};

$('#form-key').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  busy(form, async () => {
    const key = readForm(form).key.trim();
    const chatKey = await K.deriveChatKey(key, S.config.salt);
    if (!(await K.testKeyCheck(chatKey, S.config.key_check))) return authError("That key doesn't unlock this chat.");
    localStorage.setItem(LS_KEY, key);
    form.reset();
    afterLogin();
  });
};

for (const t of document.querySelectorAll('.tab')) t.onclick = () => showForm(t.dataset.tab);
$('#go-forgot').onclick = () => showForm('forgot');
$('#back-login').onclick = () => showForm('login');
$('#key-logout').onclick = () => logout();

function appLink() { return location.href.split('#')[0].split('?')[0]; }

function shareText(key) {
  return `Join me on HowzApp 💬\n\n1. Open: ${appLink()}\n2. Tap "Join with key"\n3. Shared key: ${key}`;
}

function showShare(key) {
  $('#share-link').textContent = appLink();
  $('#share-key').textContent = key;
  $('#share-copy').onclick = () => copy(shareText(key));
  $('#share-native').classList.toggle('hidden', !navigator.share);
  $('#share-native').onclick = () => navigator.share({ title: 'HowzApp', text: shareText(key) }).catch(() => {});
  $('#share-done').onclick = () => afterLogin();
  show('screen-share');
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied 📋'); } catch { toast("Couldn't copy"); }
}

// After a successful login (or on app start with a saved session).
async function afterLogin() {
  show('screen-loading');
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showAuth();
    const uid = session.user.id;
    const [{ data: profiles, error: pe }, { data: cfg, error: ce }] = await Promise.all([
      sb.from('hz_profiles').select('*'),
      sb.from('hz_config').select('*').maybeSingle(),
    ]);
    if (pe || ce) throw pe || ce;
    const me = profiles.find((p) => p.id === uid);
    if (!me || !cfg) { // account no longer exists (e.g. someone used "Start over")
      await sb.auth.signOut();
      return showAuth('login');
    }
    S.me = me;
    S.peer = profiles.find((p) => p.id !== uid) || null;
    S.config = cfg;
    const secret = localStorage.getItem(LS_KEY);
    if (!secret) return showForm('key');
    const chatKey = await K.deriveChatKey(secret, cfg.salt);
    if (!(await K.testKeyCheck(chatKey, cfg.key_check))) {
      localStorage.removeItem(LS_KEY);
      return showForm('key', "That key doesn't unlock this chat.");
    }
    S.secret = secret;
    S.chatKey = chatKey;
    startChat();
  } catch (e) {
    console.error(e);
    show('screen-auth');
    for (const f of forms) $(`#form-${f}`).classList.add('hidden');
    $('#auth-tabs').classList.add('hidden');
    authError("Can't connect right now. Check your internet.");
    const retry = h('button', 'btn', 'Try again');
    retry.onclick = () => { retry.remove(); afterLogin(); };
    $('#auth-error').after(retry);
  }
}

async function logout() {
  stopRealtime();
  localStorage.removeItem(LS_KEY);
  await sb.auth.signOut().catch(() => {});
  location.reload();
}

// ====================================================================
//  Chat
// ====================================================================
async function startChat() {
  show('screen-chat');
  S.started = true;
  renderHeader();
  renderBanner();
  S.msgs.clear(); S.nodes.clear();
  await fetchPage();
  renderAll();
  scrollToBottom();
  startRealtime();
  markRead();
  clearInterval(S.heartbeat);
  S.heartbeat = setInterval(() => { if (!document.hidden) touch(false); }, 60000);
  renderStatus();
}

async function decryptRow(row) {
  const m = { ...row, t: Date.parse(row.created_at), _v: 0 };
  try { m.data = await K.decryptJSON(S.chatKey, row.body); } catch { m.bad = true; m.data = {}; }
  return m;
}

async function fetchPage(before) {
  let q = sb.from('hz_messages').select('*').order('created_at', { ascending: false }).limit(PAGE);
  if (before) q = q.lt('created_at', before);
  const { data, error } = await q;
  if (error) { toast("Couldn't load messages"); return; }
  const rows = await Promise.all(data.map(decryptRow));
  for (const m of rows) {
    const old = S.msgs.get(m.id);
    if (old && JSON.stringify(old.reactions) === JSON.stringify(m.reactions)) continue;
    if (old) m._v = old._v + 1;
    S.msgs.set(m.id, m);
  }
  S.hasMore = data.length === PAGE;
  sortOrder();
}

function sortOrder() {
  S.order = [...S.msgs.values()].sort((a, b) => a.t - b.t).map((m) => m.id);
}

function oldest() { return S.order.length ? S.msgs.get(S.order.find((id) => !id.startsWith('tmp-')))?.created_at : null; }

$('#load-more').onclick = async () => {
  const box = $('#messages');
  const before = box.scrollHeight;
  const o = oldest();
  if (!o) return;
  await fetchPage(o);
  renderAll();
  box.scrollTop += box.scrollHeight - before;
};

// ---------- Header / status ----------
function renderHeader() {
  const p = S.peer;
  $('#peer-name').textContent = p ? p.username : 'Waiting for your person…';
  $('#peer-avatar').textContent = p ? p.username[0] : '👤';
}

function renderStatus() {
  const el = $('#peer-status');
  el.classList.remove('typing');
  if (!S.peer) { el.textContent = 'Tap ⋮ → Share key to invite them'; return; }
  if (S.typingTimer) { el.textContent = 'typing…'; el.classList.add('typing'); return; }
  if (S.peerOnline) { el.textContent = 'online'; return; }
  const t = S.peer.last_seen ? Date.parse(S.peer.last_seen) : 0;
  if (!t) { el.textContent = ''; return; }
  const day = dayLabel(t);
  el.textContent = `last seen ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day} at ${fmtTime(t)}`;
}

function showTyping() {
  clearTimeout(S.typingTimer);
  S.typingTimer = setTimeout(() => { S.typingTimer = null; renderStatus(); }, 3500);
  renderStatus();
}

function renderBanner() {
  const b = $('#reset-banner');
  const req = S.config?.reset_requested_by;
  if (!req) { b.classList.add('hidden'); return; }
  b.replaceChildren();
  if (req === S.me.id) {
    b.append(h('span', null, `🧹 Waiting for ${S.peer?.username || 'your person'} to agree to reset the chat.`));
    const c = h('button', 'secondary', 'Cancel');
    c.onclick = () => sb.rpc('hz_cancel_reset');
    b.append(c);
  } else {
    b.append(h('span', null, `🧹 ${S.peer?.username || 'Your person'} wants to delete the whole chat.`));
    const yes = h('button', null, 'Agree');
    yes.onclick = confirmReset;
    const no = h('button', 'secondary', 'Decline');
    no.onclick = () => sb.rpc('hz_cancel_reset');
    b.append(yes, no);
  }
  b.classList.remove('hidden');
}

// ---------- Messages ----------
function renderAll() {
  const list = $('#msg-list');
  const frag = document.createDocumentFragment();
  let lastDay = null;
  let prev = null;
  for (const id of S.order) {
    const m = S.msgs.get(id);
    const dk = dayKey(m.t);
    if (dk !== lastDay) {
      const d = h('div', 'day');
      d.append(h('span', null, dayLabel(m.t)));
      frag.append(d);
      lastDay = dk;
      prev = null;
    }
    const node = getNode(m);
    node.classList.toggle('grouped-start', !prev || prev.sender !== m.sender);
    frag.append(node);
    prev = m;
  }
  list.replaceChildren(frag);
  $('#empty-state').classList.toggle('hidden', S.order.length > 0);
  $('#load-more').classList.toggle('hidden', !S.hasMore);
}

function getNode(m) {
  const n = S.nodes.get(m.id);
  if (n && n._v === m._v) return n;
  const fresh = buildNode(m);
  fresh._v = m._v;
  S.nodes.set(m.id, fresh);
  return fresh;
}

function isRead(m) {
  return !!(S.peer && Date.parse(S.peer.last_read_at) >= m.t);
}

function refreshTicks() {
  for (const el of document.querySelectorAll('.msg.mine .ticks')) {
    const m = S.msgs.get(el.closest('.msg').dataset.id);
    if (m && !m.pending) el.classList.toggle('read', isRead(m));
  }
}

const URL_RE = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/gi;
function isJumbo(t) {
  t = t.trim();
  if (!t || t.length > 24 || !/\p{Extended_Pictographic}/u.test(t)) return false;
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(t)) return false;
  if (!window.Intl?.Segmenter) return t.length <= 6;
  return [...new Intl.Segmenter().segment(t.replace(/\s/g, ''))].length <= 3;
}
function textEl(t) {
  const d = h('div', 'text');
  if (isJumbo(t)) d.classList.add('jumbo');
  let last = 0;
  for (const mt of t.matchAll(URL_RE)) {
    d.append(t.slice(last, mt.index));
    const a = h('a', null, mt[0]);
    a.href = mt[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    d.append(a);
    last = mt.index + mt[0].length;
  }
  d.append(t.slice(last));
  return d;
}

function preview(m) {
  if (!m) return 'Original message';
  if (m.bad) return '🔒 Message';
  switch (m.kind) {
    case 'text': return m.data.t;
    case 'image': return '📷 Photo';
    case 'gif': return '👾 GIF';
    case 'video': return `🎥 Video${m.data.d ? ` (${fmtDur(m.data.d)})` : ''}`;
    case 'audio': return `🎤 Voice message (${fmtDur(m.data.d)})`;
    default: return 'Message';
  }
}

function quoteEl(id, onclick) {
  const q = h('div', 'quote');
  const m = S.msgs.get(id);
  const who = !m ? '' : m.sender === S.me.id ? 'You' : (S.peer?.username || '');
  q.append(h('b', null, who), h('span', null, preview(m).slice(0, 120)));
  if (onclick) q.onclick = onclick;
  return q;
}

function boxSize(w, hgt, maxW = 280, maxH = 340) {
  w = w || 300; hgt = hgt || 300;
  let W = Math.min(maxW, w);
  if ((hgt / w) * W > maxH) W = Math.max(140, (maxH * w) / hgt);
  return { width: `${Math.round(W)}px`, aspectRatio: `${w} / ${hgt}` };
}

const mediaCache = new Map(); // media_path -> Promise<objectURL>
function getMediaURL(m) {
  if (m.localUrl) return Promise.resolve(m.localUrl);
  if (!m.media_path) return Promise.reject(new Error('no media'));
  if (!mediaCache.has(m.media_path)) {
    const p = (async () => {
      const { data, error } = await sb.storage.from(BUCKET).download(m.media_path);
      if (error) throw error;
      const plain = await K.decryptBytes(S.chatKey, new Uint8Array(await data.arrayBuffer()));
      return URL.createObjectURL(new Blob([plain], { type: m.data.m || 'application/octet-stream' }));
    })();
    p.catch(() => mediaCache.delete(m.media_path));
    mediaCache.set(m.media_path, p);
  }
  return mediaCache.get(m.media_path);
}

const lazy = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    lazy.unobserve(e.target);
    e.target._load?.();
  }
}, { root: document.getElementById('messages'), rootMargin: '400px' });

function imageEl(m) {
  const box = h('div', 'media loading');
  Object.assign(box.style, boxSize(m.data.w, m.data.h));
  box.append(h('div', 'ph'));
  if (m.kind === 'gif') box.append(h('span', 'gif-badge', 'GIF'));
  box._load = async () => {
    try {
      const url = await getMediaURL(m);
      const img = h('img');
      img.alt = '';
      img.src = url;
      box.prepend(img);
      box.classList.remove('loading');
      box.querySelector('.ph')?.remove();
      box.onclick = () => openViewer(url, 'image');
    } catch {
      box.classList.remove('loading');
      box.querySelector('.ph').textContent = '⚠️ Tap to retry';
      box.onclick = () => { box.onclick = null; box.classList.add('loading'); box.querySelector('.ph').textContent = ''; box._load(); };
    }
  };
  lazy.observe(box);
  return box;
}

function videoEl(m) {
  const box = h('div', 'media');
  Object.assign(box.style, boxSize(m.data.w, m.data.h));
  if (m.data.th) { const img = h('img'); img.src = m.data.th; img.alt = ''; box.append(img); }
  const ph = h('div', 'ph');
  ph.append(h('div', 'play', '▶'));
  box.append(ph, h('span', 'badge', `🎥 ${m.data.d ? fmtDur(m.data.d) : ''}  ${m.data.s ? fmtBytes(m.data.s) : ''}`));
  box.onclick = async () => {
    if (box.classList.contains('loading')) return;
    box.classList.add('loading');
    ph.replaceChildren();
    try {
      openViewer(await getMediaURL(m), 'video');
    } catch { toast("Couldn't load video"); }
    box.classList.remove('loading');
    ph.replaceChildren(h('div', 'play', '▶'));
  };
  return box;
}

function voiceEl(m) {
  const wrap = h('div', 'voice');
  const btn = h('button', 'vplay', '▶');
  btn.setAttribute('aria-label', 'Play voice message');
  wrap.append(btn, h('span', 'vlen', `🎤 ${fmtDur(m.data.d)}`));
  btn.onclick = async (e) => {
    e.stopPropagation();
    btn.textContent = '…';
    try {
      const url = await getMediaURL(m);
      const a = h('audio');
      Object.assign(a, { src: url, controls: true, autoplay: true });
      wrap.replaceChildren(a);
    } catch { btn.textContent = '▶'; toast("Couldn't load voice message"); }
  };
  return wrap;
}

function buildNode(m) {
  const mine = m.sender === S.me.id;
  const el = h('div', 'msg' + (mine ? ' mine' : '') + (m.pending ? ' pending' : ''));
  el.dataset.id = m.id;
  const b = h('div', 'bubble');
  if (m.reply_to) b.append(quoteEl(m.reply_to, (e) => { e.stopPropagation(); jumpTo(m.reply_to); }));

  if (m.bad) b.append(textEl("🔒 Can't unlock this message (different key?)"));
  else if (m.kind === 'text') b.append(textEl(m.data.t || ''));
  else if (m.kind === 'image' || m.kind === 'gif') b.append(imageEl(m));
  else if (m.kind === 'video') b.append(videoEl(m));
  else if (m.kind === 'audio') b.append(voiceEl(m));

  const meta = h('span', 'meta');
  if (m.failed) meta.append(h('span', null, '⚠️ Not sent · tap to retry'));
  else meta.append(h('span', null, fmtTime(m.t)));
  if (mine && !m.pending && !m.failed) {
    const t = h('span', 'ticks' + (isRead(m) ? ' read' : ''), '✓✓');
    meta.append(t);
  }
  b.append(meta);
  el.append(b);

  const r = Object.values(m.reactions || {});
  if (r.length) {
    el.classList.add('has-react');
    const rc = h('div', 'reactions', [...new Set(r)].join('') + (r.length > 1 && new Set(r).size === 1 ? ' 2' : ''));
    rc.onclick = (e) => { e.stopPropagation(); openMsgSheet(m); };
    b.append(rc);
  }
  if (m.failed) el.onclick = () => m.retry?.();
  else if (!m.pending) attachGestures(el, b, m);
  return el;
}

function jumpTo(id) {
  const n = S.nodes.get(id);
  if (!n || !n.isConnected) return toast('Message is further up — load earlier messages');
  n.scrollIntoView({ behavior: 'smooth', block: 'center' });
  n.classList.remove('flash');
  void n.offsetWidth;
  n.classList.add('flash');
}

// Long-press / right-click = menu, swipe right = reply, double-tap = ❤️
function attachGestures(el, bubble, m) {
  let sx = 0, sy = 0, dx = 0, timer = null, swiping = false, moved = false;
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); openMsgSheet(m); });
  el.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; dx = 0; swiping = false; moved = false;
    timer = setTimeout(() => { timer = null; if (!moved) { navigator.vibrate?.(15); openMsgSheet(m); } }, 480);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    const mx = t.clientX - sx, my = t.clientY - sy;
    if (Math.abs(mx) > 8 || Math.abs(my) > 8) { moved = true; clearTimeout(timer); }
    if (!swiping && Math.abs(my) > Math.abs(mx)) return;
    if (mx > 10) { swiping = true; dx = Math.min(mx, 90); el.style.transform = `translateX(${dx}px)`; }
  }, { passive: true });
  el.addEventListener('touchend', () => {
    clearTimeout(timer);
    if (swiping) { el.style.transform = ''; if (dx > 60) { navigator.vibrate?.(10); setReply(m); } }
  });
  el.addEventListener('dblclick', (e) => {
    if (e.target.closest('.media, .voice, a')) return;
    react(m, m.reactions?.[S.me.id] === '❤️' ? '' : '❤️');
    window.getSelection()?.removeAllRanges();
  });
}

function openMsgSheet(m) {
  if (m.pending || m.failed || String(m.id).startsWith('tmp-')) return;
  const row = h('div', 'react-row');
  const mineR = m.reactions?.[S.me.id];
  for (const em of REACTIONS) {
    const b = h('button', em === mineR ? 'chosen' : '', em);
    b.onclick = () => { closeSheet(); react(m, em === mineR ? '' : em); };
    row.append(b);
  }
  const items = [row, sheetItem('↩️', 'Reply', () => setReply(m))];
  if (m.kind === 'text' && !m.bad) items.push(sheetItem('📋', 'Copy', () => copy(m.data.t)));
  if (m.media_path && !m.bad) items.push(sheetItem('💾', 'Save to device', () => saveMedia(m)));
  openSheet(items);
}

async function react(m, emoji) {
  m.reactions = { ...(m.reactions || {}) };
  if (emoji) m.reactions[S.me.id] = emoji; else delete m.reactions[S.me.id];
  m._v++;
  renderAll();
  const { error } = await sb.rpc('hz_react', { p_message: m.id, p_emoji: emoji });
  if (error) toast("Couldn't react");
}

async function saveMedia(m) {
  try {
    const url = await getMediaURL(m);
    const ext = (m.data.m || '').split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') || 'bin';
    const a = h('a');
    a.href = url;
    a.download = `howzapp-${new Date(m.t).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
    document.body.append(a);
    a.click();
    a.remove();
  } catch { toast("Couldn't save"); }
}

// ---------- Reply ----------
function setReply(m) {
  if (String(m.id).startsWith('tmp-')) return;
  S.replyTo = m;
  $('#reply-preview').replaceChildren(quoteEl(m.id));
  $('#reply-bar').classList.remove('hidden');
  $('#text-input').focus();
}
function clearReply() {
  S.replyTo = null;
  $('#reply-bar').classList.add('hidden');
}
$('#reply-cancel').onclick = clearReply;

// ---------- Scrolling ----------
const box = $('#messages');
const atBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight < 140;
function scrollToBottom(smooth) {
  requestAnimationFrame(() => box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }));
}
box.addEventListener('scroll', () => {
  const bottom = atBottom();
  $('#jump-btn').classList.toggle('hidden', bottom);
  if (bottom && S.unread) { S.unread = 0; updateTitle(); }
}, { passive: true });
$('#jump-btn').onclick = () => scrollToBottom(true);

// ====================================================================
//  Sending
// ====================================================================
async function sendMessage(kind, data, file, localUrl) {
  const tmp = {
    id: `tmp-${crypto.randomUUID()}`, sender: S.me.id, kind, data, reply_to: S.replyTo?.id || null,
    reactions: {}, created_at: new Date().toISOString(), pending: true, localUrl, _v: 0,
  };
  tmp.t = Date.now();
  clearReply();
  S.msgs.set(tmp.id, tmp);
  sortOrder();
  renderAll();
  scrollToBottom(true);

  const attempt = async () => {
    try {
      let media_path = null;
      if (file) {
        const enc = await K.encryptBytes(S.chatKey, new Uint8Array(await file.arrayBuffer()));
        media_path = `${crypto.randomUUID()}.bin`;
        const { error: ue } = await sb.storage.from(BUCKET)
          .upload(media_path, new Blob([enc], { type: 'application/octet-stream' }), { contentType: 'application/octet-stream' });
        if (ue) throw ue;
      }
      const body = await K.encryptJSON(S.chatKey, data);
      const { data: row, error } = await sb.from('hz_messages')
        .insert({ sender: S.me.id, kind, body, media_path, reply_to: tmp.reply_to }).select().single();
      if (error) throw error;
      if (media_path && localUrl) mediaCache.set(media_path, Promise.resolve(localUrl));
      S.msgs.delete(tmp.id);
      S.nodes.delete(tmp.id);
      if (!S.msgs.has(row.id)) S.msgs.set(row.id, await decryptRow(row));
      sortOrder();
      renderAll();
      if (atBottom()) scrollToBottom();
    } catch (e) {
      console.error(e);
      tmp.pending = false;
      tmp.failed = true;
      tmp._v++;
      tmp.retry = () => { tmp.failed = false; tmp.pending = true; tmp._v++; renderAll(); attempt(); };
      renderAll();
      toast(/size|exceed|large/i.test(e?.message || '') ? 'File too big to send' : "Couldn't send. Tap the message to retry.");
    }
  };
  attempt();
}

const input = $('#text-input');
const sendBtn = $('#send-btn');
function updateSendBtn() { sendBtn.textContent = input.value.trim() ? '➤' : '🎤'; }
function autoGrow() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; }

input.addEventListener('input', () => {
  autoGrow();
  updateSendBtn();
  const now = Date.now();
  if (S.room?.state === 'joined' && input.value && now - S.lastTypingSent > 2500) {
    S.lastTypingSent = now;
    S.room.send({ type: 'broadcast', event: 'typing', payload: { id: S.me.id } });
  }
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !isTouch) { e.preventDefault(); sendText(); }
});
sendBtn.onclick = () => (input.value.trim() ? sendText() : startRecording());

function sendText() {
  const t = input.value.trim();
  if (!t) return;
  input.value = '';
  autoGrow();
  updateSendBtn();
  sendMessage('text', { t });
  if (isTouch) input.focus();
}

// ---------- Photos / videos / GIFs ----------
$('#attach-btn').onclick = () => $('#file-input').click();
$('#file-input').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) {
    try { await sendFile(f); } catch (err) { console.error(err); toast(`Couldn't send ${f.name || 'file'}`); }
  }
};

function loadImage(url) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
}

async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth, hgt = img.naturalHeight;
    const scale = Math.min(1, 1600 / Math.max(w, hgt));
    if (scale === 1 && file.size < 350 * 1024 && /jpe?g|webp/.test(file.type)) return { blob: file, w, h: hgt };
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * scale);
    cv.height = Math.round(hgt * scale);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.8));
    return { blob, w: cv.width, h: cv.height };
  } finally { URL.revokeObjectURL(url); }
}

function videoMeta(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    let done = false;
    const finish = (th) => {
      if (done) return;
      done = true;
      resolve({ w: v.videoWidth || 320, h: v.videoHeight || 240, d: Math.round(v.duration || 0) || 0, th });
      v.removeAttribute('src');
      v.load();
    };
    Object.assign(v, { muted: true, playsInline: true, preload: 'auto', src: url });
    v.onloadeddata = () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); };
    v.onseeked = () => {
      let th = null;
      try {
        const cv = document.createElement('canvas');
        const s = 320 / Math.max(v.videoWidth, v.videoHeight, 1);
        cv.width = Math.round(v.videoWidth * s);
        cv.height = Math.round(v.videoHeight * s);
        cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
        th = cv.toDataURL('image/jpeg', 0.6);
      } catch { /* no thumbnail */ }
      finish(th);
    };
    v.onerror = () => finish(null);
    setTimeout(() => finish(null), 5000);
  });
}

async function sendFile(f) {
  const type = f.type || '';
  if (type === 'image/gif') {
    if (f.size > C.MAX_GIF_BYTES) return toast(`GIF too big (max ${fmtBytes(C.MAX_GIF_BYTES)})`);
    const url = URL.createObjectURL(f);
    const img = await loadImage(url).catch(() => null);
    return sendMessage('gif', { m: 'image/gif', w: img?.naturalWidth, h: img?.naturalHeight, s: f.size }, f, url);
  }
  if (type.startsWith('image/')) {
    if (f.size > C.MAX_FILE_IMAGE_BYTES) return toast('Photo too big');
    const { blob, w, h: hh } = await compressImage(f);
    return sendMessage('image', { m: blob.type || 'image/jpeg', w, h: hh, s: blob.size }, blob, URL.createObjectURL(blob));
  }
  if (type.startsWith('video/')) {
    if (f.size > C.MAX_VIDEO_BYTES) {
      return modal({
        title: 'Video too big',
        text: [`Videos can be up to ${fmtBytes(C.MAX_VIDEO_BYTES)} (this one is ${fmtBytes(f.size)}).`,
          'Tip: trim it in your Gallery app first, or record at a lower quality.'],
      });
    }
    const url = URL.createObjectURL(f);
    const meta = await videoMeta(url);
    return sendMessage('video', { m: type, w: meta.w, h: meta.h, d: meta.d, th: meta.th, s: f.size }, f, url);
  }
  toast('Only photos, videos and GIFs can be sent');
}

// ---------- Voice notes ----------
let rec = null;
async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Voice notes are not supported on this browser');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('Please allow the microphone to record'); }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
  const chunks = [];
  mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  mr.start(500);
  rec = { mr, stream, chunks, start: Date.now() };
  $('#composer').classList.add('hidden');
  $('#recorder').classList.remove('hidden');
  $('#rec-time').textContent = '0:00';
  rec.timer = setInterval(() => {
    const s = (Date.now() - rec.start) / 1000;
    $('#rec-time').textContent = fmtDur(s);
    if (s >= C.MAX_VOICE_SECONDS) stopRecording(true);
  }, 250);
  navigator.vibrate?.(20);
}

async function stopRecording(send) {
  if (!rec) return;
  const r = rec;
  rec = null;
  clearInterval(r.timer);
  const dur = (Date.now() - r.start) / 1000;
  await new Promise((res) => { r.mr.onstop = res; r.mr.stop(); });
  r.stream.getTracks().forEach((t) => t.stop());
  $('#recorder').classList.add('hidden');
  $('#composer').classList.remove('hidden');
  if (!send) return;
  if (dur < 1) return toast('Too short — tap 🎤, talk, then tap ➤');
  const type = r.mr.mimeType || 'audio/webm';
  const blob = new Blob(r.chunks, { type });
  sendMessage('audio', { m: type, d: Math.round(dur), s: blob.size }, blob, URL.createObjectURL(blob));
}
$('#rec-send').onclick = () => stopRecording(true);
$('#rec-cancel').onclick = () => stopRecording(false);

// ====================================================================
//  Live updates (Supabase Realtime)
// ====================================================================
async function startRealtime() {
  stopRealtime();
  const { data: { session } } = await sb.auth.getSession();
  if (session) sb.realtime.setAuth(session.access_token);

  S.dbChannel = sb.channel('hz-db')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'hz_messages' }, onMessageChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'hz_profiles' }, onProfileChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'hz_config' }, onConfigChange)
    .subscribe((status) => { if (status === 'SUBSCRIBED') resync(); });

  const room = sb.channel('hz-room', { config: { presence: { key: S.me.id }, broadcast: { self: false } } });
  S.room = room;
  room
    .on('presence', { event: 'sync' }, () => {
      S.peerOnline = !!(S.peer && room.presenceState()[S.peer.id]);
      renderStatus();
    })
    .on('broadcast', { event: 'typing' }, ({ payload }) => { if (payload?.id && payload.id !== S.me.id) showTyping(); })
    .subscribe((status) => { if (status === 'SUBSCRIBED' && !document.hidden) room.track({ at: Date.now() }); });
}

function stopRealtime() {
  if (S.dbChannel) sb.removeChannel(S.dbChannel);
  if (S.room) sb.removeChannel(S.room);
  S.dbChannel = S.room = null;
}

async function onMessageChange(p) {
  if (p.eventType === 'INSERT') {
    if (S.msgs.has(p.new.id)) return;
    const m = await decryptRow(p.new);
    if (S.msgs.has(m.id)) return;
    const wasBottom = atBottom();
    S.msgs.set(m.id, m);
    sortOrder();
    renderAll();
    if (m.sender !== S.me.id) {
      clearTimeout(S.typingTimer); S.typingTimer = null; renderStatus();
      if (wasBottom) scrollToBottom(true);
      if (document.hidden || !wasBottom) { S.unread++; updateTitle(); }
      if (document.hidden) notify(m); else markRead();
    } else if (wasBottom) scrollToBottom(true);
  } else if (p.eventType === 'UPDATE') {
    const m = S.msgs.get(p.new.id);
    if (!m) return;
    m.reactions = p.new.reactions || {};
    m._v++;
    renderAll();
  } else if (p.eventType === 'DELETE') {
    if (S.msgs.delete(p.old.id)) { S.nodes.delete(p.old.id); sortOrder(); renderAll(); }
  }
}

function onProfileChange(p) {
  if (p.eventType === 'INSERT' && p.new.id !== S.me.id) {
    S.peer = p.new;
    renderHeader();
    renderStatus();
    toast(`🎉 ${p.new.username} joined HowzApp!`, 4000);
    return;
  }
  if (p.eventType !== 'UPDATE') return;
  if (S.peer && p.new.id === S.peer.id) { S.peer = p.new; refreshTicks(); renderStatus(); }
  else if (p.new.id === S.me.id) S.me = p.new;
}

function onConfigChange(p) {
  if (p.eventType === 'DELETE') {
    stopRealtime();
    modal({ title: 'HowzApp was reset', text: 'Everything was deleted with "Start over". You can set it up again.' })
      .then(() => logout());
    return;
  }
  if (p.eventType !== 'UPDATE') return;
  const old = S.config;
  S.config = { ...S.config, ...p.new };
  if (old && p.new.chat_epoch !== old.chat_epoch) {
    S.msgs.clear(); S.nodes.clear(); mediaCache.clear(); S.hasMore = false;
    sortOrder(); renderAll();
    toast('🧹 Chat was reset');
  }
  renderBanner();
}

async function resync() {
  const [{ data: profiles }, { data: cfg }] = await Promise.all([
    sb.from('hz_profiles').select('*'),
    sb.from('hz_config').select('*').maybeSingle(),
  ]);
  if (cfg === null && profiles) { onConfigChange({ eventType: 'DELETE' }); return; }
  if (profiles) {
    const peer = profiles.find((x) => x.id !== S.me.id) || null;
    const joined = !S.peer && peer;
    S.peer = peer;
    if (joined) renderHeader();
  }
  if (cfg) onConfigChange({ eventType: 'UPDATE', new: cfg });
  const wasBottom = atBottom();
  await fetchPage();
  renderAll();
  refreshTicks();
  renderStatus();
  if (wasBottom) scrollToBottom();
  markRead();
}

// ---------- Read receipts / online ----------
function touch(read) { if (S.me) sb.rpc('hz_touch', { p_read: read }).then(() => {}, () => {}); }
let readTimer;
function markRead() {
  if (document.hidden) return;
  clearTimeout(readTimer);
  readTimer = setTimeout(() => touch(true), 400);
}

function updateTitle() { document.title = S.unread ? `(${S.unread}) HowzApp` : 'HowzApp'; }

async function notify(m) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const body = m.kind === 'text' ? '💬 New message' : preview(m).replace(/\s*\(.*\)$/, '');
    reg?.showNotification(S.peer?.username || 'HowzApp', {
      body, tag: 'hz-msg', renotify: true, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
    });
  } catch { /* ignore */ }
}

document.addEventListener('visibilitychange', () => {
  if (!S.started || !S.me) return;
  if (document.hidden) {
    touch(false);
    S.room?.untrack();
  } else {
    S.unread = 0;
    updateTitle();
    S.room?.track({ at: Date.now() });
    resync();
  }
});

// ====================================================================
//  Menu
// ====================================================================
$('#menu-btn').onclick = () => {
  const items = [];
  if (S.installPrompt) items.push(sheetItem('📲', 'Install app', async () => { S.installPrompt.prompt(); S.installPrompt = null; }));
  if ('Notification' in window && Notification.permission === 'default') {
    items.push(sheetItem('🔔', 'Turn on notifications', async () => {
      const r = await Notification.requestPermission();
      toast(r === 'granted' ? 'Notifications on 🔔' : 'Notifications are off');
    }));
  }
  items.push(
    sheetItem('🔑', S.peer ? 'Show shared key' : 'Share key to invite', showKey),
    sheetItem('💾', 'Storage used', showStorage),
    sheetItem('🧹', 'Reset chat (both must agree)', requestReset),
    sheetItem('🚪', 'Log out', async () => {
      const ok = await modal({
        title: 'Log out?', text: "You'll need your password and the shared key to log in again on this device.",
        actions: [{ label: 'Cancel', value: false }, { label: 'Log out', value: true }],
      });
      if (ok) logout();
    }),
    sheetItem('⚠️', 'Start over (delete everything)', startOver, true),
  );
  openSheet(items);
};

function showKey() {
  const node = h('div');
  const kb = h('div', 'keybox');
  kb.append(h('span', 'muted small', 'Shared key'), h('code', null, S.secret));
  const lb = h('div', 'keybox');
  lb.append(h('span', 'muted small', 'App link'), h('code', null, appLink()));
  node.append(lb, kb);
  const actions = [{ label: 'Copy', value: 'copy' }];
  if (navigator.share) actions.push({ label: 'Share', value: 'share' });
  actions.push({ label: 'Close', value: null });
  modal({ title: '🔑 Shared key', text: 'Keep this safe. It unlocks your chat and resets passwords.', node, actions })
    .then((v) => {
      if (v === 'copy') copy(shareText(S.secret));
      if (v === 'share') navigator.share({ title: 'HowzApp', text: shareText(S.secret) }).catch(() => {});
    });
}

async function showStorage() {
  const { data, error } = await sb.rpc('hz_storage_used');
  if (error) return toast("Couldn't check storage");
  const used = Number(data) || 0;
  const pct = Math.min(100, (used / C.STORAGE_LIMIT_BYTES) * 100);
  const node = h('div');
  const bar = h('div', 'storage-bar');
  const fill = h('div');
  fill.style.width = `${Math.max(pct, 1)}%`;
  bar.append(fill);
  node.append(bar, h('p', null, `${fmtBytes(used)} of 1 GB used (${pct.toFixed(1)}%)`));
  modal({ title: '💾 Storage', text: 'Photos, videos and voice notes use the free 1 GB. "Reset chat" frees it up.', node });
}

async function requestReset() {
  if (!S.peer) return toast('Your person has not joined yet');
  const ok = await modal({
    title: 'Reset chat?',
    text: [`This deletes ALL messages, photos and videos for both of you.`,
      `${S.peer.username} will be asked to agree first.`],
    actions: [{ label: 'Cancel', value: false }, { label: 'Ask to reset', value: true, danger: true }],
  });
  if (!ok) return;
  const { error } = await sb.rpc('hz_request_reset');
  if (error) toast('Something went wrong');
}

async function deleteAllMedia() {
  for (let i = 0; i < 100; i++) {
    const { data, error } = await sb.storage.from(BUCKET).list('', { limit: 100 });
    if (error || !data?.length) return;
    const names = data.map((f) => f.name).filter((n) => n && !n.startsWith('.'));
    if (!names.length) return;
    const { error: re } = await sb.storage.from(BUCKET).remove(names);
    if (re) return;
  }
}

async function confirmReset() {
  const ok = await modal({
    title: 'Delete the whole chat?',
    text: 'All messages, photos, videos and voice notes will be deleted for both of you. This cannot be undone.',
    actions: [{ label: 'Cancel', value: false }, { label: 'Delete chat', value: true, danger: true }],
  });
  if (!ok) return;
  toast('Deleting…', 8000);
  await deleteAllMedia();
  const { data, error } = await sb.rpc('hz_confirm_reset');
  if (error || !data?.ok) return toast(errText(data?.error) || 'Something went wrong');
}

async function startOver() {
  const key = await modal({
    title: '⚠️ Start over',
    text: ['This permanently deletes BOTH accounts, the whole chat, all media and the shared key.',
      'Type the shared key to confirm.'],
    input: { placeholder: 'Shared key' },
    actions: [{ label: 'Cancel', value: null }, { label: 'Delete everything', value: 'input', danger: true }],
  });
  if (!key) return;
  const chatKey = await K.deriveChatKey(key, S.config.salt);
  if (!(await K.testKeyCheck(chatKey, S.config.key_check))) return toast("That key isn't right");
  toast('Deleting everything…', 10000);
  await deleteAllMedia();
  const verifier = await K.deriveVerifier(key, S.config.salt);
  const { data, error } = await sb.rpc('hz_start_over', { p_verifier: verifier });
  if (error || !data?.ok) return toast(errText(data?.error) || 'Something went wrong');
  logout();
}

// ====================================================================
//  Boot
// ====================================================================
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

sb.auth.onAuthStateChange((event, session) => {
  if (session) sb.realtime.setAuth(session.access_token);
});

(async () => {
  const { data: { session } } = await sb.auth.getSession();
  if (session) afterLogin(); else showAuth();
})();
