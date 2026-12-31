// Krafto – webová aplikace (bez build kroku). Data drží server, tady je jen zobrazení a úpravy.
'use strict';

// ---------- Pomůcky ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const moneyInt = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 });
const moneyDec = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kc = (n) => { const v = Math.round((Number(n) || 0) * 100) / 100; return (Number.isInteger(v) ? moneyInt : moneyDec).format(v); };
const nf = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });
const toNum = (v) => { const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Slova k hledání bez koncovky, aby „branka“ našla i „branky“ a „panel“ i „panelů“.
const searchWords = (q) => fold(q).split(/\s+/).filter(Boolean).map((w) => (w.length >= 5 ? w.slice(0, -1) : w));
const dateCz = (v) => { if (!v) return ''; const d = new Date(typeof v === 'number' ? v : v + 'T12:00:00Z'); return d.toLocaleDateString('cs-CZ', { timeZone: 'Europe/Prague' }); };

const STATUS = { koncept: 'Koncept', odeslana: 'Odeslaná', prijata: 'Přijatá', zamitnuta: 'Zamítnutá', fakturovana: 'Fakturovaná' };
const KIND = { prace: 'Práce', material: 'Materiál', doprava: 'Doprava', beton: 'Beton' };
// Výchozí přirážka podle druhu (stejně jako kindMarkup v src/worker.js): doprava a beton bez vlastní přebírají práci a materiál.
function kindMarkup(kind, st) {
  if (kind === 'material') return toNum(st.markupMaterial);
  if (kind === 'beton') return st.markupConcrete == null ? toNum(st.markupMaterial) : toNum(st.markupConcrete);
  if (kind === 'doprava') return st.markupTransport == null ? toNum(st.markupWork) : toNum(st.markupTransport);
  return toNum(st.markupWork);
}

const S = {
  nav: 0, itemsV: '',
  me: null, items: [], companies: [], quotes: [], quote: null,
  intake: { text: '', images: [], result: null, busy: false },
  imp: { result: null, files: [] },
  kits: [], kitTips: [],
  itemFilter: '',
  save: { timer: null, running: false, again: false },
  invEdits: {}, // rozepsané údaje faktury podle nabídky, ať nezmizí při přepnutí záložky nebo doplnění firmy
};

// Co smí přihlášený člověk (majitel všechno, kolega část). Jen kvůli přehlednosti obrazovek, oprávnění hlídá server.
const may = (k) => !!S.me && (!S.me.can || !!S.me.can[k]);
const inTeam = () => !!(S.me && S.me.team && S.me.team.members > 1);
const showTeam = () => may('team') && !!S.me.team && (S.me.team.seats > 1 || S.me.team.members > 1);

class ApiError extends Error { constructor(status, msg, code) { super(msg); this.status = status; this.code = code; } }

async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opt); } catch { throw new ApiError(0, 'Nejste připojeni k internetu.'); }
  const data = await res.json().catch(() => ({}));
  // Odhlášení uprostřed práce vrátí na přihlášení. Když už přihlašovací obrazovka svítí, znovu ji nevykreslujeme
  // (jinak by se formulář při každém dotazu bez přihlášení překreslil a nešlo by do něj psát).
  if (res.status === 401 && !path.startsWith('/api/auth/')) { forget(); if (!S.authShown) showAuth(); throw new ApiError(401, data.error || 'Přihlaste se.'); }
  // Majiteli skončil tarif Tým, nebo kolegu pozastavil: na obrazovce nesmí nic zůstat.
  if (data.code === 'team_off' && !path.startsWith('/api/auth/')) { forget(); if (!S.authShown) showTeamOff(data.error); throw new ApiError(401, data.error); }
  if (!res.ok) throw new ApiError(res.status, data.error || `Chyba ${res.status}`, data.code);
  return data;
}

// Když uživatel mezitím přejde jinam, výsledek staré obrazovky se zahodí a nepřepíše tu novou.
class Stale extends Error {}
async function fresh(promise) {
  const n = S.nav;
  let r;
  try { r = await promise; } catch (e) { throw n === S.nav ? e : new Stale(); }
  if (n !== S.nav) throw new Stale();
  return r;
}
window.addEventListener('unhandledrejection', (e) => { if (e.reason instanceof Stale) e.preventDefault(); });

// Proužek nahoře ukáže, že se načítá. Při rychlé odpovědi se vůbec neobjeví.
const loadbar = (on) => {
  clearTimeout(loadbar.timer);
  if (on) loadbar.timer = setTimeout(() => $('#loadbar').classList.add('on'), 120);
  else $('#loadbar').classList.remove('on');
};

// Ceník se drží v paměti a znovu se stáhne, jen když se na serveru změnil.
async function loadItems() {
  const r = await api('GET', `/api/items${S.itemsV ? `?v=${encodeURIComponent(S.itemsV)}` : ''}`);
  if (!r.same) { S.items = r.items; S.sources = r.sources || []; S.itemsV = r.v; }
}

// Fajfka z grafiky Krafta: ukazuje se, když se něco povedlo nebo potvrdilo.
const FAJFKA = '<svg class="fajfka" viewBox="0 0 400 400" aria-hidden="true"><circle cx="200" cy="200" r="200"/><path d="M104 208l66 66 128-138"/></svg>';
const toastOk = (msg) => toast(msg, true);
function toast(msg, ok) {
  const t = $('#toast');
  t.classList.toggle('ok', !!ok);
  t.innerHTML = `${ok ? FAJFKA : ''}<span>${esc(msg)}</span>`;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
}

const render = (html) => { $('#app').innerHTML = html; };

function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(label || 'Pracuji…')}`; }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}

const settings = () => (S.me && S.me.tenant.settings) || {};
function sellPrice(item) {
  const st = settings();
  const mk = item.markup != null && item.markup !== '' ? toNum(item.markup) : kindMarkup(item.kind, st);
  return r2(toNum(item.price) * (1 + toNum(mk) / 100));
}

// ---------- Navigace ----------
function setTab(view) {
  const active = ['nabidka', 'faktury', 'vydaje'].includes(view) ? 'nabidky' : view || 'nabidky';
  $$('#tabs a').forEach((a) => (a.dataset.tab === active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}

const IS_DEV = location.hostname.startsWith('dev.');

async function router() {
  const nav = ++S.nav;
  loadbar(true);
  try { await route(); } catch (e) { if (!(e instanceof Stale)) throw e; } finally { if (nav === S.nav) loadbar(false); }
}

async function route() {
  const [, v0, t0] = (location.hash.slice(1) || '').split('/');
  if (v0 === 'overit' && t0) return verifyEmail(t0);
  if (v0 === 'heslo' && t0) return showReset(t0);
  if (v0 === 'pozvanka' && t0) return showInvite(t0);
  if (v0 === 'qr' && t0) return deviceLogin(t0, (location.hash.slice(1) || '').split('/')[3]);
  if (!S.me) {
    try { S.me = await fresh(api('GET', '/api/me')); }
    catch (e) { if (e instanceof Stale || e.status === 401) return; return renderError(e); }
  }
  S.authShown = false;
  document.body.classList.add('authed');
  $('#bar').hidden = false;
  // Vývojové prostředí dev.krafto.cz: výrazný štítek, ať je jasné, že jde o testovací data.
  if (IS_DEV && !$('#devBadge')) {
    const b = document.createElement('span'); b.id = 'devBadge'; b.className = 'dev-badge'; b.textContent = 'DEV';
    b.title = 'Vývojové prostředí dev.krafto.cz, samostatná testovací databáze';
    $('#bar .wordmark').after(b);
  }
  loadNotice();
  helpCount();
  const isAdmin = !!S.me.user.isAdmin;
  $('#adminTab').hidden = !isAdmin;
  $('#teamTab').hidden = !showTeam();
  $('#tabs [data-tab=firmy]').hidden = !may('company');
  $('#tabs [data-tab=predplatne]').hidden = !may('billing');
  document.body.classList.toggle('team', showTeam());
  const lo = $('.bar .logout');
  if (lo) lo.title = `Odhlásit se (${S.me.user.email})`;
  document.body.classList.toggle('admin', isAdmin);
  const [, view, id, sub] = (location.hash.slice(1) || '/nabidky').split('/');
  if (view !== 'firmy') S.backTo = null;
  if (view !== 'podpora') S.lastPage = location.hash || '#/nabidky';
  if (S.me.tenant.status !== 'active' && !isAdmin && view !== 'podpora') return viewInactive();
  if (view === 'registrace' || view === 'prihlaseni') { hideSetupBar(); return viewSignedIn(view); }
  if ((view === 'firmy' && !may('company')) || (view === 'predplatne' && !may('billing')) || (view === 'tym' && !may('team'))) { location.replace('#/nabidky'); return; }
  setTab(view);
  // Nabídky a Ceník si průvodce načtou samy spolu s obsahem.
  if (view && view !== 'nabidky' && view !== 'cenik') refreshSetup(view, id); else hideSetupBar();
  window.scrollTo(0, 0);
  try {
    if (view === 'nabidka' && id) return await viewQuote(id);
    if (view === 'faktury') return await viewInvoices();
    if (view === 'vydaje') return await viewExpenses(false);
    if (view === 'cenik') return await viewItems();
    if (view === 'firmy') return await viewCompanies(id);
    if (view === 'nastaveni') {
      const [me, tr] = await fresh(Promise.all([api('GET', '/api/me'), S.trades ? null : api('GET', '/api/trades').catch(() => null)]));
      S.me = me; if (tr) S.trades = tr.trades;
      return may('settings') ? viewSettings() : viewMyAccess();
    }
    if (view === 'predplatne') return await viewBilling();
    if (view === 'tym') return await viewTeam();
    if (view === 'admin' && isAdmin) return await viewAdmin(id, sub);
    if (view === 'podpora') return await viewSupport(id);
    if (view === 'postup') return await viewGuide(id);
    return await viewQuotes();
  } catch (e) {
    if (!(e instanceof Stale) && e.status !== 401) renderError(e);
  }
}

// Po odhlášení nesmí v paměti zůstat data předchozího účtu.
function forget() {
  Object.assign(S, { invEdits: {}, backTo: null, openInvite: false, quoteCo: '', inv: null, me: null, items: [], sources: [], itemsV: '', companies: [], quotes: [], quote: null, kits: [], setup: null, billing: null, team: null, guide: null });
  $('#tabs').hidden = false;
}

function renderError(e) {
  render(`<div class="section"><h2>Stránku se nepodařilo načíst</h2><p>${esc(e.message)}</p><button data-act="reload">Načíst znovu</button></div>`);
}

window.addEventListener('hashchange', async () => { loadbar(true); await flushSave(); stopDictation(); router(); });

// ---------- Přihlášení ----------
function authShell(inner) {
  S.authShown = true;
  hideSetupBar();
  document.body.classList.remove('authed');
  $('#bar').hidden = true;
  render(`<section class="auth">
    <a class="back small" href="/">← Zpět na krafto.cz</a>
    <h1 class="brand"><img class="logo-on-light" src="/img/logo.svg" alt="Krafto" width="320" height="84"><img class="logo-on-dark" src="/img/logo-light.svg" alt="Krafto" width="320" height="84"></h1>
    ${inner}</section>`);
}

function showForgot() {
  authShell(`<h2>Zapomenuté heslo</h2>
    <p>Zadejte e-mail, se kterým se přihlašujete. Pošleme vám odkaz na nastavení nového hesla.</p>
    <form data-form="forgot" novalidate>
      <label>E-mail<input name="email" type="email" autocomplete="email" required></label>
      <p class="err" id="authErr" role="alert"></p>
      <button class="primary" type="submit">Poslat odkaz</button>
    </form>
    <p class="switch"><a href="#" data-act="authMode" data-mode="login">Zpět na přihlášení</a></p>`);
  $('input', $('#app')).focus();
}

function showReset(token) {
  authShell(`<h2>Nové heslo</h2>
    <form data-form="reset" novalidate>
      <input type="hidden" name="token" value="${esc(token)}">
      <label>Nové heslo<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
      <p class="muted small">Aspoň 10 znaků. Po uložení se odhlásíte ze všech zařízení a přihlásíte se novým heslem.</p>
      <p class="err" id="authErr" role="alert"></p>
      <button class="primary" type="submit">Uložit nové heslo</button>
    </form>`);
  $('input[name=password]', $('#app')).focus();
}

async function verifyEmail(token) {
  authShell('<p class="muted">Ověřuji e-mail…</p>');
  try {
    await api('POST', '/api/auth/verify', { token });
    if (S.me) S.me.user.verified = true;
    if (VERIFY_TAB) VERIFY_TAB.postMessage('ok');
    authShell(`<h2 class="ok-head">${FAJFKA}E-mail je potvrzený</h2><p>Teď můžete z Krafta posílat nabídky a faktury.</p><a class="btn primary" href="#/nabidky">Pokračovat do Krafta</a>`);
  } catch (e) {
    // Neúspěch musí být vidět, jinak to vypadá, že je hotovo. Nový odkaz si nechá poslat přihlášený uživatel.
    if (!S.me) { try { const r = await fetch('/api/me'); if (r.ok) S.me = await r.json(); } catch { /* bez připojení nebo nepřihlášený */ } }
    authShell(`<h2>E-mail se nepodařilo potvrdit</h2><p>${esc(e.message)}</p>
      ${S.me ? `<div class="verify-box" data-in="page">${verifyBox('page')}</div><p><a href="#/nabidky">Zpět do Krafta</a></p>` : '<p>Přihlaste se a nový odkaz si pošlete v Nastavení.</p><a class="btn primary" href="#/prihlaseni">Přihlásit se</a>'}`);
  }
}

// Stav ověření e-mailu s možností poslat odkaz znovu. Je v okně odesílání, v Nastavení a po neplatném odkazu,
// takže nezávisí na průvodci (jde skrýt) ani na zbývajících nabídkách.
const VERIFY_TAB = typeof BroadcastChannel === 'function' ? new BroadcastChannel('krafto-verify') : null;
if (VERIFY_TAB) VERIFY_TAB.onmessage = () => refreshMe();
function verifyBox(where) {
  const u = S.me.user;
  if (u.verified !== false) return where === 'dlg' ? '' : `<p><b>E-mail ${esc(u.email)} je potvrzený.</b> Z Krafta můžete posílat nabídky i faktury.</p>`;
  const wait = Date.now() - (S.verifySent || 0) < 60000;
  return `<div class="zero-note"><p><b>E-mail ${esc(u.email)} zatím není potvrzený.</b> ${S.verifySent
    ? 'Odkaz jsme vám teď poslali. Otevřete ho a vraťte se sem, platí 7 dní. Když do pár minut nedorazí, podívejte se do spamu.'
    : 'Než z Krafta něco pošlete, klikněte na odkaz, který jsme vám poslali při registraci. Platí to u všech tarifů.'}</p>
    <div class="row"><button type="button" data-act="resendVerify"${wait ? ' disabled' : ''}>${wait ? 'Odkaz odeslaný' : 'Poslat ověřovací e-mail znovu'}</button>
      <button type="button" class="quiet" data-act="checkVerify">Už mám potvrzeno</button></div></div>`;
}
function renderVerify() { if (S.me) $$('.verify-box').forEach((el) => { el.innerHTML = verifyBox(el.dataset.in); }); }

// Podmínky a zpracování údajů: u registrace a u objednávky předplatného.
const LEGAL_LINK = '<a href="/podminky" target="_blank" rel="noopener">obchodními podmínkami</a>';
const LEGAL_NOTE = `<label class="check terms"><input type="checkbox" name="terms" required><span>Krafto používám k podnikání a souhlasím s ${LEGAL_LINK} včetně <a href="/soukromi#zpracovani" target="_blank" rel="noopener">zpracování údajů mých zákazníků</a>.</span></label>
  <p class="muted small">Jak zacházíme s vašimi údaji, popisuje <a href="/soukromi" target="_blank" rel="noopener">ochrana osobních údajů</a>.</p>`;

// Turnstile (ochrana registrace před boty) se načte, jen když je na serveru zapnutý.
async function mountTurnstile() {
  try {
    if (!S.config) S.config = await api('GET', '/api/config');
    const key = S.config.turnstileSiteKey;
    const box = $('#ts');
    if (!key || !box) return;
    if (!window.turnstile) {
      await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); });
    }
    box.hidden = false;
    window.turnstile.render(box, { sitekey: key, language: 'cs' });
  } catch { /* bez Turnstile registrace pokračuje a server rozhodne */ }
}

function showAuth(mode) {
  mode = mode || (location.hash.startsWith('#/registrace') ? 'register' : 'login');
  if (mode === 'forgot') return showForgot();
  S.authShown = true;
  hideSetupBar();
  document.body.classList.remove('authed');
  $('#bar').hidden = true;
  const reg = mode === 'register';
  render(`
  <section class="auth">
    <a class="back small" href="/">← Zpět na krafto.cz</a>
    <h1 class="brand"><img class="logo-on-light" src="/img/logo.svg" alt="Krafto" width="320" height="84"><img class="logo-on-dark" src="/img/logo-light.svg" alt="Krafto" width="320" height="84"></h1>
    <p class="lead">Cenové nabídky za pár minut. Popíšete, nadiktujete nebo vyfotíte zakázku a Krafto ji nacení podle vašeho ceníku.</p>
    <form data-form="${reg ? 'register' : 'login'}" novalidate>
      ${reg ? `
        <label>Vaše jméno<input name="name" autocomplete="name" required></label>
        <label>Název firmy nebo živnosti<input name="companyName" autocomplete="organization"></label>
        <label>Obor<select name="tradeKey" id="regTrade"><option value="">Vyberte obor…</option></select></label>
        <label id="regTradeOther" hidden>Jiný obor<input name="trade" placeholder="např. kominík, klempíř"></label>` : ''}
      <label>E-mail<input name="email" type="email" autocomplete="email" required></label>
      <label>Heslo<input name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" minlength="${reg ? 10 : 1}" required></label>
      ${reg ? '<p class="muted small">Heslo aspoň 10 znaků. Zkušební verze je zdarma na 14 dní: 3 nabídky, 15 dotazů na AI a 3 e-maily odeslané z Krafta, bez platební karty. Po jejím konci vám nic nenaúčtujeme. Na e-mail vám pošleme odkaz k potvrzení adresy, bez něj Krafto e-maily neodešle.</p><div id="ts" class="ts" hidden></div>' + LEGAL_NOTE : ''}
      ${reg ? '' : '<p class="small"><a href="#" data-act="authMode" data-mode="forgot">Zapomenuté heslo?</a></p>'}
      <p class="err" id="authErr" role="alert"></p>
      <button class="primary" type="submit">${reg ? 'Založit účet' : 'Přihlásit se'}</button>
    </form>
    <p class="switch">${reg
      ? 'Už účet máte? <a href="#" data-act="authMode" data-mode="login">Přihlaste se</a>'
      : 'Ještě nemáte účet? <a href="#" data-act="authMode" data-mode="register">Založte si ho zdarma</a>'}</p>
  </section>`);
  $('input', $('#app')).focus();
  if (reg) {
    mountTurnstile();
    api('GET', '/api/trades').then((r) => {
      const sel = $('#regTrade');
      if (sel) sel.insertAdjacentHTML('beforeend', r.trades.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('') + '<option value="jine">Jiný obor</option>');
    }).catch(() => {});
  }
}

async function submitAuth(form, kind) {
  const data = Object.fromEntries(new FormData(form));
  const btn = $('button[type=submit]', form);
  busy(btn, true, kind === 'register' ? 'Zakládám účet…' : 'Přihlašuji…');
  try {
    const r = await api('POST', `/api/auth/${kind}`, data);
    if (r && r.twofa) {
      // Heslo sedí, ještě kód z aplikace. Pole s kódem přidáme do stejného formuláře.
      if (!$('input[name=code]', form)) {
        $('#authErr').insertAdjacentHTML('beforebegin', '<label>Kód z ověřovací aplikace<input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456"></label><p class="muted small">Pokud nemáte telefon po ruce, zadejte jeden ze záložních kódů.</p>');
      }
      $('#authErr').textContent = '';
      busy(btn, false);
      $('input[name=code]', form).focus();
      return;
    }
    S.me = await api('GET', '/api/me');
    const target = '#/nabidky';
    if (location.hash === target) router(); else location.hash = target;
  } catch (e) {
    $('#authErr').textContent = e.message;
    if (window.turnstile && $('#ts') && !$('#ts').hidden) { try { window.turnstile.reset($('#ts')); } catch { /* nic */ } }
    busy(btn, false);
  }
}

// ---------- Nabídky: seznam ----------
// Konec všeho zaplaceného a co přijde po současném tarifu.
const planEnd = (p) => (p.next && p.next.length ? p.next[p.next.length - 1].to : p.until);
const planThen = (p) => (p.next || []).map((s) => `potom ${s.name || PLAN_NAME(s.plan)} do ${dateCz(s.to)}`).join(', ');

// Upozornění na zkušební verzi nebo končící předplatné.
function planNote() {
  const p = S.me && S.me.plan;
  if (!p || !may('billing')) return '';
  if (p.expired) return `<div class="plan-note"><p>Předplatné ${esc(p.expiredPlan || '')} skončilo ${dateCz(p.until)}. <a href="#/predplatne">Prodloužit předplatné</a></p></div>`;
  if (p.id === 'free') {
    if (p.trialOver) return `<div class="plan-note"><p>Zkušební verze ${p.trialUntil ? `skončila ${dateCz(p.trialUntil)}` : 'skončila'}. Hotové nabídky zůstaly, nové vytvoříte s tarifem. <a href="#/predplatne">Vybrat tarif</a></p></div>`;
    const left = aiLeft();
    const q = Math.max(0, p.quotes - p.usage.quotesCreated);
    return `<div class="plan-note"><p>Zkušební verze${p.trialUntil ? ` do ${dateCz(p.trialUntil)}` : ''}: ${q > 1 && q < 5 ? 'zbývají' : 'zbývá'} ${q} ${q === 1 ? 'nabídka' : q > 1 && q < 5 ? 'nabídky' : 'nabídek'} a ${left} ${left === 1 ? 'dotaz' : left > 1 && left < 5 ? 'dotazy' : 'dotazů'} na AI. <a href="#/predplatne">Vybrat tarif</a></p></div>`;
  }
  if (p.until) {
    const end = planEnd(p), days = Math.round((new Date(`${end}T12:00:00`) - Date.now()) / 86400000);
    if (days <= 14) return `<div class="plan-note"><p>Předplatné končí ${dateCz(end)}. <a href="#/predplatne">Prodloužit</a></p></div>`;
  }
  return '';
}

// Kolik zbývá dotazů na AI a nabídek. Počítá server, aplikace si stav po každé změně načte znovu,
// i když se mezitím čerpalo v jiné kartě nebo na jiném zařízení.
async function refreshMe() {
  if (!S.me) return;
  S.meAt = Date.now();
  try { S.me = await api('GET', '/api/me'); } catch { return; }
  const n = $('#planNote'); if (n) n.innerHTML = planNote();
  $$('.ai-left').forEach((el) => { el.textContent = aiLeftText(); });
  $$('.mails-left').forEach((el) => { el.innerHTML = mailsLeft(); });
  renderVerify();
}
// Kdo se vrací z potvrzovacího e-mailu, má vidět nový stav hned.
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me && (S.me.user.verified === false || Date.now() - (S.meAt || 0) > 15000)) refreshMe(); });
// Bez tarifu je počet e-mailů z Krafta omezený. S potvrzením adresy to nesouvisí.
function mailsLeft() {
  const m = S.me && S.me.plan.mails;
  if (!m) return '';
  const n = Math.max(0, m.limit - m.used);
  return n ? `Bez placeného tarifu jde z Krafta odeslat ${m.limit} e-maily, ${n === 1 ? 'zbývá 1' : `zbývají ${n}`}. Počítají se i ty, které pošlete sobě. Ze svého e-mailu posíláte bez omezení.`
    : `<b>E-maily z Krafta máte vyčerpané</b> (${m.limit} bez placeného tarifu). Pošlete doklad ze svého e-mailu tlačítkem níže, nebo si <a href="#/predplatne">vyberte tarif</a>.`;
}
function aiLeft() {
  const p = S.me && S.me.plan;
  return p ? Math.max(0, p.aiLimit - (p.aiPeriod === 'month' ? p.usage.aiMonth : p.usage.aiTotal)) + (p.aiExtra || 0) : 0;
}
const aiLeftText = () => { const n = aiLeft(); return `Použije 1 dotaz na AI, ${n > 1 && n < 5 ? 'zbývají' : 'zbývá'} ${pocet(n, 'dotaz', 'dotazy', 'dotazů')}.`; };

async function viewQuotes() {
  const [q, su, c] = await fresh(Promise.all([api('GET', '/api/quotes'), may('settings') ? api('GET', '/api/setup').catch(() => null) : null, api('GET', '/api/companies'), refreshMe()]));
  S.quotes = q.quotes; S.companies = c.companies;
  if (!S.companies.some((x) => x.id === S.quoteCo)) S.quoteCo = '';
  if (su) S.setup = su;
  render(`
    ${S.quotes.length ? docTabs('nabidky') : ''}
    <div class="head">
      <div><h1>Nabídky</h1>${S.quotes.length ? '<p class="muted" id="quoteCount"></p>' : ''}</div>
      <button class="primary" data-act="newQuote">Nová nabídka</button>
    </div>
    <div id="planNote">${planNote()}</div>
    <div id="installSlot">${installHint()}</div>
    ${setupCard()}
    ${S.quotes.length
      ? `${companyFilter('quoteCo', S.quoteCo)}<div id="quoteList"></div>`
      : setupSteps().some((x) => !x.done) && !setupHidden() ? '' : `<div class="section empty"><h2>Zatím žádná nabídka</h2>
          <p>Vytvořte první. Zakázku popíšete, nadiktujete nebo vyfotíte a položky se doplní z vašeho ceníku.</p>
          <button class="primary" data-act="newQuote">Nová nabídka</button></div>`}
  `);
  if (S.quotes.length) renderQuoteList();
}

// Účet s víc firmami: v přehledech je vidět, za kterou firmu doklad je, a jde podle ní filtrovat.
const manyCompanies = () => S.companies.length > 1;
const supplierTxt = (id) => { const c = manyCompanies() && S.companies.find((x) => x.id === id); return c ? `dodavatel ${esc(c.name)}, ` : ''; };
const companyFilter = (key, value) => (manyCompanies() ? `<label class="co-filter">Dodavatel<select data-co="${key}"><option value="">Všechny firmy</option>${S.companies.map((c) => `<option value="${esc(c.id)}" ${value === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : '');
function renderQuoteList() {
  const list = S.quoteCo ? S.quotes.filter((q) => q.company_id === S.quoteCo) : S.quotes;
  $('#quoteCount').textContent = `${pocet(list.length, 'nabídka', 'nabídky', 'nabídek')}${S.quoteCo ? ` z ${S.quotes.length}` : ''}`;
  $('#quoteList').innerHTML = list.length ? `<ul class="list">${list.map(quoteRow).join('')}</ul>` : '<section class="section"><p class="muted">Za tuhle firmu zatím žádná nabídka není.</p></section>';
}

// ---------- Faktury: nezaplacené, zaplacené a podklady pro účetní ----------
const PAY_TXT = { open: 'Nezaplacená', late: 'Po splatnosti', paid: 'Zaplacená' };
const PAY_CLS = { open: 'odeslana', late: 'zamitnuta', paid: 'prijata' };
const METHODS = { prevod: 'Převodem', hotove: 'Hotově', karta: 'Kartou na místě', qr: 'QR kódem na místě' };
// Den v Česku, stejně jako na serveru, i když má zařízení nastavené jiné pásmo.
const isoToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Prague' });
const docTabs = (active) => `<nav class="subtabs" aria-label="Nabídky, faktury a výdaje">${[['nabidky', 'Nabídky'], ['faktury', 'Faktury'], ['vydaje', 'Výdaje']].map(([k, l]) => `<a href="#/${k}" ${k === active ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;

async function viewInvoices(company = (S.inv && S.inv.company) || '') {
  const [r, c] = await fresh(Promise.all([api('GET', `/api/invoices?${new URLSearchParams({ company })}`), api('GET', '/api/companies')]));
  S.companies = c.companies;
  // Firmu mezitím někdo smazal: filtr by zůstal zapnutý a nešel vypnout.
  if (company && !(manyCompanies() && c.companies.some((x) => x.id === company))) return viewInvoices('');
  S.inv = { ...r, company, companies: c.companies, show: (S.inv && S.inv.show) || 'unpaid', n: 100 };
  const t = r.totals;
  const tile = (label, value, bad) => `<div class="tile${bad ? ' bad' : ''}"><span>${label}</span><b>${kc(value)}</b></div>`;
  render(`
    ${docTabs('faktury')}
    <div class="head"><div><h1>Faktury</h1></div></div>
    ${r.invoices.length || company ? companyFilter('inv', company) : ''}
    ${r.invoices.length || company ? `
    <div class="tiles">
      ${tile('Zbývá zaplatit', t.open)}${tile('Z toho po splatnosti', t.late, t.late > 0)}${tile('Přijato tento měsíc', t.month)}${tile('Přijato letos', t.year)}
    </div>
    <div id="invList"></div>
    ${accountantBox({ firstYear: r.firstYear, companies: c.companies, company, note: 'Výdaje jsou nepovinné, zapíšete je v záložce <a href="#/vydaje">Výdaje</a>.' })}` : `<div class="section empty"><h2>Zatím žádná faktura</h2>
      <p>Fakturu vystavíte z nabídky: otevřete ji a dole přepněte na Faktura.</p><a class="btn" href="#/nabidky">Otevřít nabídky</a></div>`}`);
  if (r.invoices.length || company) renderInvoices();
}

function renderInvoices() {
  const v = S.inv, box = $('#invList');
  const test = { unpaid: (x) => x.state !== 'paid', late: (x) => x.state === 'late', paid: (x) => x.state === 'paid', all: () => true };
  let list = v.invoices.filter(test[v.show]);
  // Nezaplacené řadíme podle splatnosti, ať je nahoře to, co hoří.
  if (v.show === 'unpaid' || v.show === 'late') list = [...list].sort((a, b) => (a.invoice_due || '9').localeCompare(b.invoice_due || '9'));
  box.innerHTML = `<div class="kind-tabs" role="group" aria-label="Které faktury">${[['unpaid', 'Nezaplacené'], ['late', 'Po splatnosti'], ['paid', 'Zaplacené'], ['all', 'Všechny']].map(([k, l]) =>
    `<button type="button" data-act="invShow" data-k="${k}" aria-pressed="${v.show === k}">${l} <span>${v.invoices.filter(test[k]).length}</span></button>`).join('')}</div>
    ${list.length ? `<ul class="list">${list.slice(0, v.n).map((x) => `<li><a class="item" href="#/nabidka/${esc(x.id)}" data-act="openInvoice" data-id="${esc(x.id)}">
      <span class="no">${esc(x.invoice_no)}</span><span class="who">${esc(x.customer_name || x.title || 'Bez zákazníka')}</span><span class="sum">${kc(x.state === 'paid' ? x.total : x.left)}</span>
      <span class="meta"><span class="status ${PAY_CLS[x.state]}">${PAY_TXT[x.state]}</span>${x.state !== 'paid' && x.paid > 0 ? `uhrazeno ${kc(x.paid)} z ${kc(x.total)}, ` : ''}${supplierTxt(x.company_id)}${x.state === 'paid' ? `vystavená ${dateCz(x.invoice_issued)}` : `splatnost ${dateCz(x.invoice_due)}`}</span></a></li>`).join('')}</ul>
      ${list.length > v.n ? '<div class="row pager"><button type="button" data-act="invMore">Zobrazit další</button></div>' : ''}`
      : `<section class="section"><p class="muted">${!v.invoices.length ? 'Za tuhle firmu zatím žádná faktura není.' : v.show === 'paid' ? 'Zatím žádná zaplacená faktura. Platbu zapíšete po otevření faktury.' : 'Všechno je zaplacené.'}</p></section>`}`;
}

// Podklady za všechny firmy musí být výslovná volba, ať účetní jedné firmy omylem nedostane doklady druhé.
const ALL_FIRMS = '*';
const slug = (s) => fold(s).replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'firma';

// Období pro účetní: měsíc, čtvrtletí nebo rok. company: firma, podle které je zrovna filtrovaný přehled.
function accountantBox({ firstYear, companies = [], admin = false, note, company = '' }) {
  const y = new Date().getFullYear(), m = new Date().getMonth();
  const names = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];
  const p2 = (n) => String(n).padStart(2, '0');
  const range = (yy, a, b) => `${yy}-${p2(a + 1)}-01|${yy}-${p2(b + 1)}-${p2(new Date(yy, b + 1, 0).getDate())}`;
  const opt = [];
  for (let k = 0; k < 12; k++) { const d = new Date(y, m - k, 1); opt.push([range(d.getFullYear(), d.getMonth(), d.getMonth()), `${names[d.getMonth()]} ${d.getFullYear()}`]); }
  const quarters = [];
  for (let k = 0; k < 5; k++) { const d = new Date(y, m - (m % 3) - 3 * k, 1); quarters.push([range(d.getFullYear(), d.getMonth(), d.getMonth() + 2), `${d.getMonth() / 3 + 1}. čtvrtletí ${d.getFullYear()}`]); }
  const years = [];
  for (let k = y; k >= Math.max(firstYear, y - 6); k--) years.push([range(k, 0, 11), `Celý rok ${k}`]);
  const group = (l, a) => `<optgroup label="${l}">${a.map(([v, t], i) => `<option value="${v}" ${l === 'Měsíc' && i === 0 ? 'selected' : ''}>${t}</option>`).join('')}</optgroup>`;
  return `<form class="section" data-form="accountant" data-url="${admin ? '/api/admin/accountant' : '/api/invoices/export'}">
    <h2>Podklady pro účetní</h2>
    <p class="muted">${admin ? 'Stáhne ZIP s fakturami za předplatné, výdaji a účtenkami. Stačí ho přeposlat.' : 'Stáhne ZIP s přijatými platbami, vystavenými fakturami, PDF faktur a zapsanými výdaji s účtenkami. Stačí ho přeposlat.'}</p>
    <div class="grid"><label>Období<select name="period">${group('Měsíc', opt)}${group('Čtvrtletí', quarters)}${group('Rok', years)}</select></label>
      ${companies.length > 1 ? `<label>Firma<select name="company"><option value="">Vyberte firmu…</option>${companies.map((c) => `<option value="${esc(c.id)}" ${c.id === company ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="${ALL_FIRMS}">Všechny firmy dohromady</option></select></label>` : ''}</div>
    ${companies.length > 1 ? `<p class="acc-sum" aria-live="polite">${accSum((companies.find((c) => c.id === company) || {}).name, opt[0][1])}</p>` : ''}
    ${note ? `<p class="muted small">${note}</p>` : ''}
    <div class="row"><button class="primary" type="submit">Stáhnout podklady</button></div>
  </form>`;
}

// Co přesně se stáhne, ještě před kliknutím.
const accSum = (firm, period) => (firm ? `Stáhne se: <b>${esc(firm)}</b>, ${esc(period.charAt(0).toLowerCase() + period.slice(1))}` : 'Vyberte firmu, pro kterou podklady jsou.');
function renderAccSum(f) {
  const el = $('.acc-sum', f), co = f.elements.company, per = f.elements.period;
  if (el) el.innerHTML = accSum(co.value === ALL_FIRMS ? 'všechny firmy dohromady' : co.value && co.selectedOptions[0].text, per.selectedOptions[0].text);
}

async function downloadAccountant(f) {
  const [from, to] = f.elements.period.value.split('|');
  const btn = $('button[type=submit]', f);
  busy(btn, true, 'Připravuji…');
  try {
    const co = f.elements.company ? f.elements.company.value : '';
    if (f.elements.company && !co) throw new Error('Vyberte firmu, nebo „Všechny firmy dohromady“.');
    // Název i obsah ZIPu musí odpovídat stejnému výběru, i když se během stahování změní.
    const firm = !f.elements.company ? '' : co === ALL_FIRMS ? '-vsechny-firmy' : `-${slug(f.elements.company.options[f.elements.company.selectedIndex].text)}`;
    const res = await fetch(`${f.dataset.url}?${new URLSearchParams({ from, to, company: co === ALL_FIRMS ? '' : co })}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Podklady se nepodařilo připravit.');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = `podklady-${from}-${to}${firm}.zip`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

// ---------- Výdaje ----------
// Jedna obrazovka pro řemeslníka (#/vydaje) i pro provozovatele Krafta (#/admin/vydaje).
async function viewExpenses(admin) {
  const base = admin ? '/api/admin/expenses' : '/api/expenses';
  const [r, c, inv] = await fresh(Promise.all([api('GET', base), admin ? { companies: [] } : api('GET', '/api/companies'), admin ? null : api('GET', '/api/invoices')]));
  S.exp = { ...r, admin, base, companies: c.companies, vat: c.companies.some((x) => x.vat_payer), n: 100, edit: null, open: false };
  const tile = (label, value, bad) => `<div class="tile${bad ? ' bad' : ''}"><span>${label}</span><b>${kc(value)}</b></div>`;
  render(`
    ${admin ? adminTabs('vydaje') : docTabs('vydaje')}
    <div class="head"><div><h1>Výdaje</h1><p class="muted">${admin ? 'Co stojí provoz Krafta: AI, hosting, doména, reklama.' : 'Nepovinné. Zapište nákup, vyfoťte účtenku a účetní dostane všechno pohromadě.'}</p></div>
      <button type="button" class="primary" data-act="expNew">Přidat výdaj</button></div>
    <div id="expForm"></div>
    ${r.count ? `<div class="tiles">${tile('Výdaje tento měsíc', r.totals.month)}${tile('Výdaje letos', r.totals.year)}
      ${inv && inv.totals.year ? tile('Přijato minus výdaje letos', r2(inv.totals.year - r.totals.year), inv.totals.year < r.totals.year) : ''}</div>` : ''}
    <div id="expList"></div>
    ${r.count || admin ? accountantBox({ firstYear: r.firstYear, companies: c.companies, admin }) : ''}`);
  renderExpenses();
}

function renderExpenses() {
  const v = S.exp;
  $('#expList').innerHTML = v.expenses.length ? `<ul class="list plain section exp-list">${v.expenses.slice(0, v.n).map((x) => `<li>
      <div><b>${esc(x.supplier || x.note)}</b>${x.supplier && x.note ? ` <span class="muted">${esc(x.note)}</span>` : ''}
        <br><span class="muted small">${dateCz(x.spent_on)}, ${esc(v.categories[x.category] || 'Ostatní')}${x.doc_no ? `, doklad ${esc(x.doc_no)}` : ''}${x.has_file ? `, <a href="${v.base}/${esc(x.id)}/file" target="_blank" rel="noopener">účtenka</a>` : ', bez účtenky'}</span></div>
      <b class="num">${kc(x.amount)}</b>
      <div class="row"><button type="button" class="quiet" data-act="expEdit" data-id="${esc(x.id)}">Upravit</button><button type="button" class="quiet" data-act="expDel" data-id="${esc(x.id)}">Smazat</button></div></li>`).join('')}</ul>
    ${v.expenses.length > v.n ? '<div class="row pager"><button type="button" data-act="expMore">Zobrazit další</button></div>' : v.count > v.expenses.length ? '<p class="muted small">Zobrazuje se posledních 1 000 výdajů, starší jsou v podkladech pro účetní.</p>' : ''}`
    : `<section class="section empty"><h2>Zatím žádný výdaj</h2><p>${v.admin ? 'Přidejte třeba fakturu za AI nebo hosting.' : 'Pokud výdaje v daních uplatňujete paušálem, pro daň z příjmů je zapisovat nemusíte. Nejste si jistí? Zeptejte se účetní.'}</p></section>`;
}

function openExpense(x) {
  const v = S.exp;
  v.edit = x || null;
  const e = x || { spent_on: isoToday(), category: Object.keys(v.categories)[0], amount: '', company_id: (v.companies.find((c) => c.is_default) || v.companies[0] || {}).id };
  const n = (k) => (k == null || k === '' ? '' : esc(String(k).replace('.', ',')));
  $('#expForm').innerHTML = `<form class="section" data-form="expense" novalidate>
    <h2>${x ? 'Upravit výdaj' : 'Nový výdaj'}</h2>
    <div class="grid">
      <label>Částka celkem (Kč)<input name="amount" inputmode="decimal" value="${n(e.amount)}"></label>
      <label>Datum zaplacení<input type="date" name="spent_on" value="${esc(e.spent_on)}" max="${isoToday()}"></label>
      <label>Druh<select name="category">${Object.entries(v.categories).map(([k, l]) => `<option value="${k}" ${e.category === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Dodavatel<input name="supplier" value="${esc(e.supplier)}" placeholder="${v.admin ? 'např. Cloudflare' : 'např. stavebniny'}"></label>
      <label>Popis (nepovinné)<input name="note" value="${esc(e.note)}" placeholder="${v.admin ? 'např. 5 USD, kurz 21 Kč' : 'např. beton na zakázku'}"></label>
      <label>Číslo dokladu (nepovinné)<input name="doc_no" value="${esc(e.doc_no)}"></label>
      ${v.vat || e.vat != null ? `<label>Z toho DPH v Kč (nepovinné)<input name="vat" inputmode="decimal" value="${n(e.vat)}"></label>` : ''}
      ${v.companies.length > 1 ? `<label>Firma<select name="company_id">${S.me.user.limited ? '' : '<option value="">Neurčeno</option>'}${v.companies.map((c) => `<option value="${esc(c.id)}" ${e.company_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      ${filePick({ label: 'Účtenka (nepovinné)', title: x && x.has_file ? 'Nahradit účtenku' : 'Vyfoťte nebo vyberte účtenku', hint: 'Klikněte sem, nebo soubor přetáhněte. Fotka nebo PDF do 10 MB.', accept: 'image/*,application/pdf',
        saved: x && x.has_file ? `<a href="${v.base}/${esc(x.id)}/file" target="_blank" rel="noopener">Účtenka</a> už je uložená. Když vyberete novou, nahradí ji.` : '' })}
    </div>
    <p class="err" id="expErr" role="alert"></p>
    <div class="row"><button class="primary" type="submit">${x ? 'Uložit změny' : 'Uložit výdaj'}</button><button type="button" class="quiet" data-act="expClose">Zrušit</button></div>
  </form>`;
  $('#expForm').scrollIntoView({ block: 'nearest' });
  $('[name=amount]', $('#expForm')).focus();
}

async function submitExpense(f) {
  const v = S.exp, btn = $('button[type=submit]', f);
  $('#expErr').textContent = '';
  busy(btn, true, 'Ukládám…');
  try {
    const fd = new FormData(f);
    const file = f.elements.file.files[0];
    fd.delete('file');
    if (file && file.type === 'application/pdf') fd.append('file', file, file.name);
    else if (file) {
      // Fotku zmenšíme v telefonu; 2 000 px na účtenku bohatě stačí.
      const cv = await loadCanvas(file, 2000);
      fd.append('file', await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.85)), `${(file.name || 'uctenka').replace(/\.\w+$/, '')}.jpg`);
    }
    await api(v.edit ? 'PUT' : 'POST', v.edit ? `${v.base}/${encodeURIComponent(v.edit.id)}` : v.base, fd);
    toastOk('Výdaj uložený.');
    await viewExpenses(v.admin);
  } catch (e) { if (!(e instanceof Stale)) { const err = $('#expErr'); if (err) err.textContent = e.message; busy(btn, false); } }
}

// Platby u otevřené faktury. Zálohu a doplatek jde zapsat zvlášť.
function payBoxHtml() {
  const q = S.quote, pays = q.payments || [];
  const total = quoteTotals().total;
  const paid = r2(pays.reduce((a, p) => a + p.amount, 0)), left = Math.max(0, r2(total - paid));
  const isPaid = left < 1;
  const eet = pays.some((p) => p.method !== 'prevod' && p.paid_on >= '2027-01-01');
  return `<section class="section" id="payBoxInv">
    <h2${isPaid && r2(paid - total) < 1 ? ' class="ok-head"' : ''}>${r2(paid - total) >= 1 ? `Přeplaceno o ${kc(paid - total)}` : isPaid ? `${FAJFKA}Faktura je zaplacená` : paid > 0 ? `Zbývá zaplatit ${kc(left)}` : 'Platba'}</h2>
    ${pays.length ? `<p class="muted">Celkem ${kc(total)}, zaplaceno ${kc(paid)}, zbývá ${kc(isPaid ? 0 : left)}.</p>` : ''}
    ${pays.length ? `<ul class="list plain">${pays.map((p) => `<li class="row between"><span><b>${kc(p.amount)}</b> <span class="muted">${METHODS[p.method]}, ${dateCz(p.paid_on)}</span></span>
      <button type="button" class="quiet" data-act="delPayment" data-id="${esc(p.id)}">Smazat</button></li>`).join('')}</ul>` : ''}
    ${eet ? '<p class="plan-note"><b>Platbu při osobním setkání nejspíš musíte zaevidovat v EET 2.0.</b> Krafto ji do EET neposílá. Můžete použít bezplatnou aplikaci MOJE EET na <a href="https://eet.gov.cz" target="_blank" rel="noopener">eet.gov.cz</a>.</p>' : ''}
    ${isPaid ? '' : `<form data-form="payment"><div class="grid">
        <label>Jak zákazník zaplatil<select name="method">${Object.entries(METHODS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <label>Kdy<input type="date" name="paid_on" value="${isoToday()}" max="${isoToday()}" required></label>
        <label>Částka v Kč<input name="amount" inputmode="decimal" value="${esc(String(left).replace('.', ','))}"></label>
      </div><div class="row"><button class="primary" type="submit">Zapsat platbu</button></div></form>`}
  </section>`;
}

function refreshPayBox(payments) {
  S.quote.payments = payments;
  const box = $('#payBoxInv');
  if (box) box.outerHTML = payBoxHtml();
  const paper = $('#docview .paper');
  if (paper && S.docView === 'invoice') paper.innerHTML = docHtml('invoice');
  // U zaplacené faktury už chybějící QR platba nevadí.
  const qr = $('#docNotes [data-qr]');
  if (qr && invoiceDue(quoteTotals().total).left <= 0) (qr.closest('li') || $('#docNotes')).remove();
  renderTotalBar();
}

function quoteRow(q) {
  return `<li><a class="item" href="#/nabidka/${esc(q.id)}">
    <span class="no">${esc(q.number)}</span>
    <span class="who">${esc(q.customer_name || q.title || 'Bez zákazníka')}</span>
    <span class="sum">${kc(q.total)}</span>
    <span class="meta"><span class="status ${esc(q.status)}">${STATUS[q.status] || q.status}</span>${q.pay ? `<span class="status ${PAY_CLS[q.pay]}">${PAY_TXT[q.pay]}</span>` : ''}${q.invoice_no ? `faktura ${esc(q.invoice_no)}, ` : ''}${supplierTxt(q.company_id)}${inTeam() && q.created_name ? `autor ${esc(q.created_name)}, ` : ''}${q.title && q.customer_name ? esc(q.title) + ', ' : ''}${dateCz(q.created)}</span>
  </a></li>`;
}

async function newQuote(btn) {
  busy(btn, true, 'Zakládám…');
  try {
    const r = await api('POST', '/api/quotes');
    refreshMe();
    location.hash = `#/nabidka/${r.id}`;
  } catch (e) {
    busy(btn, false);
    toast(e.message);
    // Vyčerpaná zkušební verze: rovnou nabídneme předplatné.
    if (e.status === 402 && may('billing')) location.hash = '#/predplatne';
  }
}

// ---------- Nabídka: editor ----------
const pickHint = () => (S.items.length || !S.itemsV) ? (S.kits.length ? `Hledat v ceníku, nebo zkratka sady (např. ${S.kits[0].code} 25)` : 'Hledat v ceníku a přidat…') : 'Ceník je prázdný – nahrajte ho v záložce Ceník';

async function viewQuote(id) {
  // Na ceník se nečeká: nabídka se ukáže hned a hledání v ceníku se doplní, jakmile dorazí.
  const items = loadItems();
  items.catch(() => {});
  const [q, c, ki] = await fresh(Promise.all([api('GET', `/api/quotes/${encodeURIComponent(id)}`), api('GET', '/api/companies'), api('GET', '/api/kits')]));
  S.depErr = '';
  S.quote = q.quote; S.companies = c.companies; S.kits = ki.kits;
  clearTimeout(S.save.retry); S.save.failed = 0; S.save.conflict = false;
  fresh(items).then(() => { const p = $('#pickq'); if (p) { p.placeholder = pickHint(); if (p.value.trim()) renderPicker(p.value); } }, (e) => { if (!(e instanceof Stale) && e.status !== 401) toast(`Ceník se nenačetl: ${e.message}`); });
  if (S.intake.quoteId !== id) { S.intake = { quoteId: id, text: '', images: [], result: null, busy: false, answers: {}, units: {} }; S.docView = 'edit'; }
  if (S.openDoc && S.openDoc.id === id) S.docView = S.openDoc.view;
  S.openDoc = null;
  const qq = S.quote;
  const f = (key, label, attrs = '') => `<label>${label}<input data-q="${key}" value="${esc(qq[key])}" ${attrs}></label>`;
  render(`
    <div class="head">
      <div><p class="muted"><a href="#/nabidky">Nabídky</a></p><h1 class="num">${esc(qq.number)}</h1>${manyCompanies() ? supplierSelect(qq) : ''}<p class="muted small" id="whoNote">${whoNote(qq)}</p></div>
      <div class="row">
        <select data-q="status" aria-label="Stav nabídky">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${qq.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        ${isMobile() || isStandalone() ? '' : `<button class="quiet" data-act="phoneQr" data-id="${esc(qq.id)}" title="Naskenujte telefonem a nabídka se otevře v mobilu">Otevřít v mobilu</button>`}
        ${qq.can_delete ? '<button class="quiet" data-act="delQuote">Smazat</button>' : ''}
      </div>
    </div>

    <div id="conflict"></div>
    <div id="editor"${S.docView && S.docView !== 'edit' ? ' hidden' : ''}>
    ${qq.invoice_no ? `<p class="plan-note">K nabídce je vystavená faktura ${esc(qq.invoice_no)}. Položky, ceny a odběratele už nejde měnit, upravit jde jen poznámky a data faktury. Pro změnu vytvořte novou nabídku.</p>` : ''}
    <div id="shareNote">${shareNote()}</div>
    <details class="section fold-sec" id="intakeBox"${!qq.lines.length || S.intake.text || S.intake.result || S.intake.images.length ? ' open' : ''}>
      <summary><h2>Rychlé zadání</h2><span class="fold-info">přidejte další položky popisem, hlasem nebo fotkou</span></summary>
      <div id="intake"></div>
    </details>

    <section class="section">
      <h2>Položky</h2>
      <div class="picker">
        <input id="pickq" placeholder="${esc(pickHint())}" autocomplete="off" aria-label="Hledat v ceníku">
        <div class="picker-results" id="pickres" hidden></div>
      </div>
      <div id="lines"></div>
      <div class="lines-foot">
        <button type="button" data-act="addCustom">+ Přidat vlastní položku</button>
        <details class="discount"${quoteTotals().discount > 0 ? ' open' : ''}>
          <summary>Sleva <span class="muted small" id="discountAmt"></span></summary>
          <div class="discount-fields" id="discountFields"></div>
        </details>
      </div>
    </section>

    <section class="section">
      <h2>Zákazník</h2>
      <div class="grid">
        ${f('customer_name', 'Jméno nebo firma', 'autocomplete="off"')}
        ${f('customer_phone', 'Telefon', 'inputmode="tel"')}
        ${f('customer_email', 'E-mail', 'inputmode="email"')}
      </div>
      ${foldBox('cust', 'Adresa a IČO', `<label class="wide">Adresa / místo zakázky<input data-q="customer_address" value="${esc(qq.customer_address)}"></label>
        ${f('customer_ico', 'IČO (u firmy)', 'inputmode="numeric"')}`)}
    </section>

    <section class="section">
      <h2>Nabídka</h2>
      <div class="grid">
        <label class="wide">Předmět nabídky<input data-q="title" value="${esc(qq.title)}" placeholder="např. Plot 30 m a brána"></label>
        <div class="wide grid" id="depBox">${depFields()}</div>
      </div>
      ${foldBox('terms', 'Podmínky a poznámka', `<label class="wide">Platební podmínky<textarea data-q="payment_terms" rows="2">${esc(qq.payment_terms)}</textarea></label>
        <label class="wide">Vícepráce<textarea data-q="extra_work" rows="2">${esc(qq.extra_work)}</textarea></label>
        <label class="wide">Poznámka (nepovinné)<textarea data-q="note" rows="2">${esc(qq.note)}</textarea></label>`)}
      ${foldBox('sup', manyCompanies() ? 'Platnost a DPH' : 'Dodavatel, platnost a DPH', `${manyCompanies() ? '' : supplierSelect(qq)}
        ${f('valid_until', 'Platná do', 'type="date"')}
        <div class="wide vat-box">${vatSwitch('edit')}</div>`, !S.companies.length || !qq.company_id)}
    </section>

    <section class="section">
      <div class="section-head"><h2>Fotky k nabídce</h2>
        <label class="btn" for="quotePhotos">Přidat fotky</label>
        <input id="quotePhotos" type="file" accept="image/*" multiple hidden>
      </div>
      <div class="thumbs" id="files"></div>
    </section>
    <div id="nextStep"></div>

    </div>
    <div id="docview"></div>

    <div class="bottomdock">
      <div class="docbar"><div class="in">
        <span class="lbl" id="docnavLbl">Zobrazit jako</span>
        <div class="docnav" role="tablist" aria-labelledby="docnavLbl">
          ${[['edit', 'Koncept'], ['quote', 'Cenová nabídka'], ['invoice', 'Faktura']].map(([k, l]) =>
            `<button type="button" role="tab" data-act="docView" data-view="${k}" aria-selected="${(S.docView || 'edit') === k}">${l}</button>`).join('')}
        </div>
      </div></div>
      <div class="totalbar" aria-live="polite"><div class="in">
        <div class="parts" id="parts"></div>
        <div class="row"><span class="saved" id="saved"></span><span class="grand" id="grand"></span></div>
      </div></div>
    </div>
  `);
  renderIntake();
  renderLines();
  renderFiles();
  updateTotals();
  renderFolds();
  if (S.docView && S.docView !== 'edit') showDocView(S.docView);
}

// Kdo nabídku založil a kdo ji měnil naposledy. Kdo pracuje sám, nic navíc nevidí.
function whoNote(q) {
  if (!inTeam() && (!q.created_name || q.created_name === (S.me.user.name || S.me.user.email))) return '';
  return [q.created_name && `Autor: ${esc(q.created_name)}.`, q.edited_name && q.edited_at && `Poslední úprava: ${esc(q.edited_name)}, ${verWhen(q.edited_at)}.`].filter(Boolean).join(' ');
}

// Výběr dodavatele. S víc firmami je hned pod číslem nabídky, s jednou zůstává ve sbalené části.
const supplierSelect = (q) => `<label class="supplier">Dodavatel<select data-q="company_id" ${q.invoice_no ? 'disabled' : ''}>${S.companies.length
  ? `${S.companies.some((c) => c.id === q.company_id) ? '' : '<option value="">Vyberte firmu</option>'}${S.companies.map((c) => `<option value="${esc(c.id)}" ${q.company_id === c.id ? 'selected' : ''}>${esc(c.name)}${c.vat_payer ? ' (plátce DPH)' : ''}</option>`).join('')}`
  : `<option value="">${may('company') ? 'Nejdřív přidejte firmu v záložce Firmy' : 'Firmu nastaví majitel účtu'}</option>`}</select></label>`;

// Sbalená část editoru: vedle názvu je vidět, co je uvnitř vyplněné, takže se kvůli kontrole nemusí otvírat.
function foldBox(key, title, inner, open) {
  return `<details class="fold"${open ? ' open' : ''}><summary><b>${title}</b> <span class="fold-info" data-fold="${key}"></span></summary><div class="grid">${inner}</div></details>`;
}
function renderFolds() {
  const q = S.quote, t = quoteTotals();
  const short = (s) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > 70 ? `${x.slice(0, 68)}…` : x; };
  const info = {
    cust: [q.customer_address, q.customer_ico && `IČO ${q.customer_ico}`].filter(Boolean).join(', ') || 'nepovinné',
    terms: [short(q.payment_terms) || 'bez platebních podmínek', q.extra_work.trim() && 'vícepráce', q.note.trim() && 'poznámka'].filter(Boolean).join(' + '),
    sup: [t.company ? !manyCompanies() && t.company.name : 'chybí dodavatel', q.valid_until && `platí do ${dateCz(q.valid_until)}`, t.company && (t.vatPayer ? 'plátce DPH' : 'neplátce DPH')].filter(Boolean).join(', '),
  };
  $$('[data-fold]').forEach((el) => { el.textContent = info[el.dataset.fold]; });
}
// Vždy jen jedno zvýrazněné tlačítko: nejdřív návrh položek, a jakmile v nabídce něco je, odeslání zákazníkovi.
function renderNext() {
  const q = S.quote, el = $('#nextStep');
  if (!q || !el) return;
  const run = $('[data-act=runIntake]');
  if (run) run.classList.toggle('primary', !q.lines.length && !S.intake.result);
  const has = q.lines.length > 0;
  if (el.dataset.on === String(has) || q.invoice_no) return;
  el.dataset.on = String(has);
  el.innerHTML = has ? `<div class="row next-row"><button type="button" class="primary" data-act="sendNow">Odeslat zákazníkovi</button><button type="button" data-act="docView" data-view="quote">Zobrazit nabídku</button></div>` : '';
}

function quoteTotals() {
  const q = S.quote;
  const company = S.companies.find((c) => c.id === q.company_id);
  // Plátce DPH se volí na dokladu (vatSwitch), firma dává jen výchozí hodnotu.
  const vatPayer = company ? !!q.vat_payer : false;
  // Slevy stejně jako discountOf v src/docs.js na serveru: nejdřív podle druhu, pak na celou nabídku; DPH až ze základu po slevě.
  const d = discountOf(q.lines, q.discount_kinds, q.discount_pct);
  const vat = vatPayer ? r2(d.base * toNum(q.vat_rate) / 100) : 0;
  return { vatPayer, subtotal: d.subtotal, pct: d.pct, rows: d.rows, discount: d.discount, base: d.base, vat, total: r2(d.base + vat), rate: q.vat_rate, company };
}

// Přepínač na dokladu: vystavuji jako plátce, nebo neplátce DPH. Vystavená faktura už se nemění.
// Přepínač je na stránce dvakrát (úpravy a doklad), každý potřebuje vlastní skupinu, jinak zůstane označený jen jeden.
function vatSwitch(group) {
  const q = S.quote;
  const t = quoteTotals();
  const c = t.company;
  if (!c || q.invoice_no) return '';
  const differs = !!c.vat_payer !== t.vatPayer;
  const opt = (v, l) => `<label><input type="radio" name="vatPayer-${group}" value="${v}" data-vat ${t.vatPayer === !!v ? 'checked' : ''}><span>${l}</span></label>`;
  return `<fieldset class="vat-switch"><legend>DPH na dokladu</legend>
    <div class="vat-opts">${opt(0, 'Nejsem plátce DPH')}${opt(1, `Jsem plátce DPH (${nf.format(t.rate)} %)`)}</div>
    ${t.vatPayer && !c.dic ? '<p class="muted small">Firma nemá vyplněné DIČ, na dokladu plátce chybět nesmí. ' + (may('company') ? '<a href="#/firmy/' + esc(c.id) + '" data-act="fixCompany">Doplnit DIČ</a>' : 'Doplní ho majitel účtu.') + '</p>' : ''}
    ${differs ? `<p class="muted small">U firmy ${esc(c.name)} máte uloženo „${c.vat_payer ? 'plátce DPH' : 'neplátce DPH'}“, tahle volba platí jen pro tento doklad.
      ${may('company') ? '<button type="button" class="linkish" data-act="vatToCompany">Uložit i k firmě</button>' : ''}</p>` : ''}
  </fieldset>`;
}
function renderVat() {
  $$('.vat-box').forEach((el) => { el.innerHTML = vatSwitch(el.closest('#editor') ? 'edit' : 'doc'); });
  const dep = $('#vatDep'); if (dep) dep.hidden = !quoteTotals().vatPayer;
}

// Změna plátcovství mění celkovou cenu, proto se uloží hned (PDF a faktura berou uložené částky).
async function setVat(on) {
  S.quote.vat_payer = on ? 1 : 0;
  updateTotals();
  renderVat();
  const chosen = $(`${S.docView && S.docView !== 'edit' ? '#docview' : '#editor'} [data-vat][value="${on ? 1 : 0}"]`);
  if (chosen) chosen.focus();
  if (S.docView && S.docView !== 'edit' && $('.paper')) $('.paper').innerHTML = docHtml(S.docView);
  scheduleSave();
  await saveNow().catch(() => {});
}

const DISCOUNT_KINDS = { prace: 'práci', material: 'materiál', doprava: 'dopravu', beton: 'beton' };
const DISCOUNT_KIND_LABEL = { prace: 'Práce', material: 'Materiál', doprava: 'Doprava', beton: 'Beton' };
const pct100 = (v) => Math.min(100, Math.max(0, r2(toNum(v))));
function discountKinds(v) {
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { o = null; } }
  const out = {};
  if (o && typeof o === 'object') for (const k of Object.keys(DISCOUNT_KINDS)) { const p = pct100(o[k]); if (p > 0) out[k] = p; }
  return out;
}
function discountOf(lines, kindsRaw, pctRaw) {
  const kinds = discountKinds(kindsRaw);
  const sums = {};
  let subtotal = 0;
  for (const l of lines || []) {
    const v = toNum(l.qty) * toNum(l.unit_price);
    subtotal += v;
    const k = l.kind in DISCOUNT_KINDS ? l.kind : 'prace';
    sums[k] = (sums[k] || 0) + v;
  }
  subtotal = r2(subtotal);
  const rows = [];
  let disc = 0;
  for (const k of Object.keys(DISCOUNT_KINDS)) {
    if (!kinds[k] || !sums[k]) continue;
    const amount = r2(sums[k] * kinds[k] / 100);
    if (amount > 0) { rows.push({ label: `Sleva na ${DISCOUNT_KINDS[k]} ${nf.format(kinds[k])} %`, kind: k, amount }); disc += amount; }
  }
  const pct = pct100(pctRaw);
  const overall = r2((subtotal - disc) * pct / 100);
  if (overall > 0) { rows.push({ label: `Sleva ${nf.format(pct)} %`, kind: null, amount: overall }); disc += overall; }
  disc = r2(disc);
  return { subtotal, kinds, pct, rows, discount: disc, base: r2(subtotal - disc) };
}

// Políčka slev pod položkami: druhy, které v nabídce jsou (nebo už mají slevu), a celá nabídka.
// Překresluje se jen při změně sady druhů, aby psaní do políčka neztratilo kurzor.
function renderDiscountFields() {
  const box = $('#discountFields');
  if (!box || !S.quote) return;
  const kinds = discountKinds(S.quote.discount_kinds);
  const present = new Set(S.quote.lines.map((l) => (l.kind in DISCOUNT_KINDS ? l.kind : 'prace')));
  const show = Object.keys(DISCOUNT_KINDS).filter((k) => present.has(k) || kinds[k]);
  const key = (show.length > 1 ? show : []).join(',');
  if (box.dataset.key === key && box.childElementCount) return;
  box.dataset.key = key;
  const field = (label, attr, val, aria) => `<label>${label}<span class="pct"><input ${attr} value="${val ? esc(nf.format(val)) : ''}" inputmode="decimal" placeholder="0" aria-label="${aria}">%</span></label>`;
  // S jediným druhem položek by sleva na druh dělala totéž co sleva na celou nabídku.
  box.innerHTML = (show.length > 1 ? show.map((k) => field(DISCOUNT_KIND_LABEL[k], `data-dk="${k}"`, kinds[k], `Sleva na ${DISCOUNT_KINDS[k]} v procentech`)).join('') : '')
    + field('Celá nabídka', 'data-q="discount_pct"', toNum(S.quote.discount_pct), 'Sleva na celou nabídku v procentech');
}

// Spodní panel. Na faktuře se zaplacenou zálohou je hlavní částka to, co zbývá uhradit, a celková cena je vedle.
function renderTotalBar() {
  if (!S.quote || !$('#grand')) return;
  const t = quoteTotals(), q = S.quote;
  const paid = S.docView !== 'invoice' ? 0 : q.invoice_no ? r2((q.payments || []).reduce((a, p) => a + p.amount, 0)) : invoiceDue(t.total).paid;
  const left = Math.max(0, r2(t.total - paid));
  $('#parts').innerHTML = paid > 0 ? `<span>Celkem ${kc(t.total)}</span><span>Zaplaceno ${kc(paid)}</span>`
    : (t.discount > 0 ? `<span>Sleva −${kc(t.discount)}</span>` : '') + (t.vatPayer
      ? `<span>Bez DPH ${kc(t.base)}</span><span>DPH ${nf.format(t.rate)} % ${kc(t.vat)}</span>`
      : '<span>Neplátce DPH</span>');
  $('#grand').innerHTML = paid > 0 ? `<small>K úhradě</small> ${kc(left < 1 ? 0 : left)}` : kc(t.total);
}

function updateTotals() {
  if (!S.quote || !$('#grand')) return;
  const t = quoteTotals();
  renderDiscountFields();
  renderTotalBar();
  const dl = $('#discountAmt'); if (dl) dl.textContent = t.discount > 0 ? `−${kc(t.discount)} z ${kc(t.subtotal)}` : '';
  renderDep();
  renderFolds();
  renderNext();
}

function renderLines() {
  const lines = S.quote.lines;
  $('#lines').innerHTML = lines.length ? `
    <div class="table-wrap"><table class="lines">
      <thead><tr><th>Položka</th><th>Druh</th><th class="right">Množství</th><th>Jedn.</th><th class="right">Cena/jedn.</th><th class="right">Celkem</th><th></th></tr></thead>
      <tbody>${lines.map((l, i) => `
        <tr data-i="${i}" class="${toNum(l.unit_price) > 0 || l.free ? '' : 'zero'}">
          <td class="name"><input data-l="name" value="${esc(l.name)}" placeholder="Název položky" aria-label="Název položky"></td>
          <td class="kind"><select data-l="kind" aria-label="Druh položky">${Object.keys(DISCOUNT_KIND_LABEL).map((k) => `<option value="${k}"${(l.kind in DISCOUNT_KIND_LABEL ? l.kind : 'prace') === k ? ' selected' : ''}>${DISCOUNT_KIND_LABEL[k]}</option>`).join('')}</select></td>
          <td class="qty"><input data-l="qty" value="${esc(nf.format(l.qty))}" inputmode="decimal" placeholder="Množství" aria-label="Množství"></td>
          <td class="unit"><input data-l="unit" value="${esc(l.unit)}" placeholder="Jedn." aria-label="Jednotka"></td>
          <td class="price"><input data-l="unit_price" value="${esc(nf.format(l.unit_price))}" inputmode="decimal" placeholder="Cena/jedn." aria-label="Cena za jednotku bez DPH"></td>
          <td class="total" data-total>${l.free && !toNum(l.unit_price) ? 'zdarma' : kc(toNum(l.qty) * toNum(l.unit_price))}</td>
          <td class="del"><button class="quiet icon" data-act="delLine" data-i="${i}" aria-label="Odebrat položku">×</button></td>
        </tr>`).join('')}
      </tbody></table></div>${zeroNote()}`
    : '<p class="muted">Zatím žádné položky. Vyhledejte je v ceníku, použijte rychlé zadání nahoře, nebo přidejte vlastní.</p>';
}

// Položky s cenou 0 Kč: v nabídce by vypadaly jako zdarma, proto na ně upozorníme v editoru, náhledu i při odeslání.
const zeroLines = () => (S.quote ? S.quote.lines.filter((l) => !(toNum(l.unit_price) > 0) && !l.free) : []);
function zeroNote() {
  const z = zeroLines();
  if (!z.length) return '';
  return `<div class="zero-note" id="zeroNote"><p><b>${z.length === 1 ? '1 položka nemá cenu' : `${z.length} ${z.length < 5 ? 'položky nemají' : 'položek nemá'} cenu`}.</b> Doplňte ji, nebo potvrďte, že je položka zdarma.</p>
    <ul>${z.slice(0, 6).map((l) => `<li>${esc(l.name || 'Bez názvu')} <button type="button" class="linkish" data-act="freeLine" data-i="${S.quote.lines.indexOf(l)}">Je zdarma</button></li>`).join('')}${z.length > 6 ? `<li>a ještě ${z.length - 6}</li>` : ''}</ul></div>`;
}
// Před odesláním zákazníkovi: položky bez ceny by vypadaly jako zdarma.
function zeroOk() {
  const z = zeroLines();
  return !z.length || confirm(`${z.length === 1 ? '1 položka nemá' : `${z.length} ${z.length < 5 ? 'položky nemají' : 'položek nemá'}`} cenu a zákazník ji uvidí za 0 Kč:\n\n${z.slice(0, 5).map((l) => `• ${l.name}`).join('\n')}\n\nPokračovat i tak?`);
}

function renderPicker(q) {
  const box = $('#pickres');
  const words = searchWords(q);
  if (!words.length) { box.hidden = true; return; }
  const kq = kitQuery(q);
  const kits = kq.hits.map((k) => `<button data-act="useKit" data-id="${esc(k.id)}"><span><b>Sada ${esc(k.code)}</b> – ${esc(k.name)} (na ${esc(k.unit)})<br><span class="muted small">${kq.exact && !(kq.amount > 0)
    ? `Kolik ${esc(k.unit)}? Dopište množství, třeba „${esc(k.code)} 25“.` : polozek(k.rows.length)}</span></span>${kq.amount > 0 ? `<span class="p">${nf.format(kq.amount)} ${esc(k.unit)}</span>` : ''}</button>`).join('');
  const hits = kq.exact ? [] : searchItems(q);
  box.innerHTML = kits + hits.map((i) => `<button data-act="addItem" data-id="${esc(i.id)}"><span>${esc(i.name)}<br><span class="muted small">${esc(i.category)}</span></span><span class="p">${kc(i.final_price)}/${esc(i.unit)}</span></button>`).join('')
    || '<p class="pad muted">V ceníku nic takového není.</p>';
  box.hidden = false;
}

function addLine(line) {
  S.quote.lines.push(line);
  renderLines();
  updateTotals();
  scheduleSave();
}

// ---------- Ukládání nabídky ----------
const QUOTE_FIELDS = ['deposit_type', 'deposit_value', 'vat_payer', 'discount_pct', 'discount_kinds', 'company_id', 'status', 'title', 'customer_name', 'customer_address', 'customer_email', 'customer_phone', 'customer_ico', 'valid_until', 'note', 'payment_terms', 'extra_work', 'invoice_issued', 'invoice_duzp', 'invoice_due'];

function setSaved(text) { const el = $('#saved'); if (el) el.textContent = text; }

function scheduleSave() {
  setSaved('Ukládám…');
  clearTimeout(S.save.timer);
  S.save.timer = setTimeout(saveQuote, 700);
}

// Označení tohoto okna: podle něj server pozná, jestli nabídku mezitím neupravilo jiné okno nebo telefon.
const EDITOR = Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');

async function saveQuote() {
  S.save.timer = null;
  if (!S.quote || S.save.conflict) return;
  if (S.save.running) { S.save.again = true; return; }
  S.save.running = true;
  const q = S.quote;
  const payload = Object.fromEntries(QUOTE_FIELDS.map((k) => [k, q[k]]));
  payload.lines = q.lines.map(({ item_id, kind, name, unit, qty, unit_price, free }) => ({ item_id, kind, name, unit, qty, unit_price, free: free ? 1 : 0 }));
  if (q.rev !== undefined) payload.rev = q.rev;
  payload.editor = EDITOR;
  try {
    const r = await api('PUT', `/api/quotes/${q.id}`, payload);
    const accepted = r.accepted_at && !q.accepted_at;
    // Přepnutí DPH během ukládání: odpověď na starší uložení ho nesmí vrátit.
    if (S.save.timer || S.save.again) delete r.vat_payer;
    if (S.save.timer || S.save.again) delete r.share_changed;
    Object.assign(q, r);
    const who = $('#whoNote'); if (who) who.innerHTML = whoNote(q);
    const sel = $('[data-q=status]'); if (sel && r.status && sel.value !== r.status) sel.value = r.status;
    if (accepted) toastOk(`Zákazník nabídku přijal${r.accepted_by ? ` (${r.accepted_by})` : ''}.`);
    S.save.failed = 0;
    if (!S.save.timer && !S.save.again) setSaved('Uloženo');
    renderShareNote();
  } catch (e) {
    setSaved('Neuloženo');
    if (e.code === 'stale' && S.quote === q) {
      S.save.conflict = e.message;
      renderConflict();
    } else {
      // Výpadek připojení nebo serveru: úpravy zůstávají na obrazovce a ukládání se samo opakuje.
      const retry = !e.status || e.status >= 500 || e.status === 429;
      if (!S.save.failed) toast(retry ? 'Nejde uložit, asi vypadlo připojení. Nechte stránku otevřenou, zkusíme to znovu.' : `Nabídku se nepodařilo uložit: ${e.message}`);
      S.save.failed = (S.save.failed || 0) + 1;
      if (retry && S.quote === q && !S.save.again && !S.save.timer) S.save.retry = setTimeout(() => { if (S.quote === q && !S.save.timer) saveQuote(); }, Math.min(30000, 3000 * S.save.failed));
    }
  } finally {
    S.save.running = false;
    if (S.save.again) { S.save.again = false; saveQuote(); }
  }
}

// Počká, až je uložené úplně všechno (i ukládání, které právě běží).
// Když se uložit nepodařilo, vyhodí chybu: odeslat, sdílet ani fakturovat se nesmí starší podoba, než je na obrazovce.
async function saveNow() {
  if (S.save.failed && !S.save.running && !S.save.timer) { clearTimeout(S.save.retry); await saveQuote(); }
  for (;;) {
    if (S.save.timer) { clearTimeout(S.save.timer); await saveQuote(); }
    if (!S.save.running && !S.save.timer) {
      if (S.save.conflict) { renderConflict(); throw new Error('Nejdřív nahoře vyberte, která podoba nabídky platí.'); }
      if (S.save.failed) throw new Error('Nabídka není uložená. Zkontrolujte připojení a zkuste to znovu.');
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

window.addEventListener('online', () => { if (S.save.failed && S.quote && !S.save.timer) { clearTimeout(S.save.retry); saveQuote(); } });

function renderConflict() {
  const el = $('#conflict'); if (!el) return;
  el.innerHTML = S.save.conflict ? `<div class="zero-note" role="alert"><p><b>${esc(S.save.conflict)}</b> Aby se nic nepřepsalo, ukládání je tady zastavené.</p>
    <div class="row" style="margin-top:10px"><button type="button" class="primary" data-act="takeTheirs">Načíst novější podobu</button><button type="button" data-act="keepMine">Nechat, co je tady</button></div></div>` : '';
  if (S.save.conflict) el.scrollIntoView({ block: 'center' });
}

async function flushSave() {
  if (S.save.timer) { clearTimeout(S.save.timer); await saveQuote(); }
}

// ---------- Rychlé zadání (AI) ----------
function renderIntake() {
  const it = S.intake;
  const res = it.result;
  $('#intake').innerHTML = `
    <div class="stack">
      <label>Popis zakázky<textarea data-intake="text" placeholder="Např.: plot ze 3D panelů, výška 153 cm, 32 metrů, s podhrabovou deskou 20 cm, jedna branka a dvoukřídlá brána 4 m, doprava 25 km">${esc(it.text)}</textarea></label>
      ${it.images.length ? `<div class="thumbs">${it.images.map((src, i) => `<div class="thumb"><img src="${src}" alt="Fotka ${i + 1}"><button data-act="delIntakeImg" data-i="${i}" aria-label="Odebrat fotku">×</button></div>`).join('')}</div>` : ''}
      <div class="row">
        <button data-act="dictate" id="dictBtn">Diktovat</button>
        <label class="btn" for="intakePhotos">Přidat fotky</label>
        <input id="intakePhotos" type="file" accept="image/*" multiple hidden>
        <button class="primary" data-act="runIntake" ${it.busy ? 'disabled' : ''}>Navrhnout položky</button>
      </div>
      <p class="muted small ai-left">${aiLeftText()}</p>
    </div>
    ${res ? `
      <div class="proposal">
        ${res.summary ? `<p><b>${esc(res.summary)}</b></p>` : ''}
        ${(res.warnings || []).map((w) => `<p class="err">${esc(w)}</p>`).join('')}
        ${askForm()}
        ${res.lines.length ? `
          ${res.lines.map(propLine).join('')}
          ${(res.dropped || []).length ? `<p class="muted small" id="dropped">V novém návrhu už není: ${res.dropped.map((o) => `${esc(o.name)} (${kc(o.unit_price)} za ${esc(o.unit)})`).join(', ')}.</p>` : ''}
          ${it.images.length ? `<label class="check"><input type="checkbox" data-keepphotos ${it.keepPhotos === false ? '' : 'checked'}> Uložit k nabídce i fotky (zákazník je neuvidí)</label>` : ''}
          <div class="row" style="margin-top:12px"><button class="primary" data-act="applyIntake">Přidat vybrané do nabídky</button><button class="quiet" data-act="clearIntake">Zahodit návrh</button></div>`
          : res.off_topic ? '<p><b>Tohle není zakázka na nabídku.</b></p><p class="muted">Krafto umí jen naceňovat práci a materiál. Popište, co a kde budete dělat, třeba „vymalovat 80 m², dva nátěry“.</p>'
          : res.questions.length ? '' : '<p class="muted">Z popisu se nepodařilo poskládat žádné položky. Doplňte rozměry nebo typ práce a zkuste to znovu.</p>'}
      </div>` : ''}
  `;
  renderNext();
}

// Položka návrhu. Co není v ceníku, dostane druh a cenu rovnou tady a jde uložit i do ceníku.
function propLine(l, i) {
  const have = sameLine(l);
  const est = /ověř/i.test(l.reason || '');
  return `<div class="prop-line">
    <input type="checkbox" data-prop="${i}" ${l.checked ? 'checked' : ''} aria-label="Přidat ${esc(l.name)}">
    <span>${esc(l.name)} <span class="num">${nf.format(l.qty)} ${esc(l.unit)}</span>${est ? ' <span class="tag">odhad</span>' : ''}</span>
    <span class="num">${l.item_id ? kc(l.qty * l.unit_price) : '<span class="warn">není v ceníku</span>'}</span>
    <span class="why">${esc(l.reason)}${have ? ` <b>${toNum(have.qty) === toNum(l.qty) ? 'Tahle položka už v nabídce je.' : `V nabídce už je ${nf.format(have.qty)} ${esc(have.unit)}, množství se změní na ${nf.format(l.qty)}.`}</b>` : ''}</span>
    ${l.item_id ? '' : `<div class="prop-edit">
      <label>Druh<select data-pf="kind" data-i="${i}">${l.kind ? '' : '<option value="">Vyberte druh…</option>'}${Object.entries(DISCOUNT_KIND_LABEL).map(([k, v]) => `<option value="${k}" ${l.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Cena za ${esc(l.unit)} (Kč)<input data-pf="unit_price" data-i="${i}" inputmode="decimal" autocomplete="off" value="${toNum(l.unit_price) ? esc(nf.format(l.unit_price)) : ''}" placeholder="doplňte"></label>
      <label class="check"><input type="checkbox" data-pf="save" data-i="${i}" ${l.save ? 'checked' : ''}> Uložit i do ceníku</label></div>`}
    ${l.prev && !(toNum(l.unit_price) > 0) ? `<p class="prop-prev">Popis se změnil. U položky „${esc(l.prev.name)}“ jste předtím zadali ${kc(l.prev.unit_price)} za ${esc(l.prev.unit)}. Platí cena i teď? <button type="button" class="linkish" data-act="usePrev" data-i="${i}">Použít ${kc(l.prev.unit_price)}</button></p>` : ''}
  </div>`;
}
const lineKey = (l) => `${fold(l.name)}|${fold(l.unit)}`;
const sameLine = (l) => (S.quote ? S.quote.lines.find((x) => (l.item_id && x.item_id === l.item_id) || lineKey(x) === lineKey(l)) : null);

// Co řemeslník v návrhu vyplnil ručně, nesmí nový návrh zahodit. Stejná položka dostane cenu, druh i volby zpátky.
// Když AI upřesnila název, cena se jen nabídne, protože může jít o jinou věc.
const words = (s) => new Set(fold(s).split(/[^a-z0-9,.×]+/).filter(Boolean));
function alike(a, b) {
  if (fold(a.unit) !== fold(b.unit) || (a.kind && b.kind && a.kind !== b.kind)) return 0;
  // Kratší název má být skoro celý v delším: AI popis obvykle rozšíří. Rozhoduje člověk, cena se jen nabídne.
  const x = words(a.name), y = words(b.name), same = [...x].filter((w) => y.has(w));
  return same.some((w) => w.length > 2) && same.length / Math.min(x.size, y.size) >= 0.75 ? same.length / Math.max(x.size, y.size) : 0;
}
function keepManual(old, lines, dropped) {
  const seen = new Set();
  const same = (o) => lines.find((l) => !seen.has(l) && ((l.item_id && l.item_id === o.item_id) || (!l.item_id && !o.item_id && lineKey(l) === lineKey(o))));
  const rest = [];
  for (const o of old) {
    const l = same(o);
    if (!l) { if (!o.item_id) rest.push(o); continue; }
    seen.add(l);
    if (o.touched) l.checked = o.checked;
    if (o.item_id) continue;
    for (const k of ['touched', 'save']) if (o[k]) l[k] = o[k];
    if (toNum(o.unit_price) > 0) l.unit_price = o.unit_price; else if (o.prev) l.prev = o.prev;
    if (o.kindSet) { l.kind = o.kind; l.kindSet = true; }
  }
  // Přejmenované položky: vždy nejpodobnější volný řádek stejného druhu a jednotky.
  const priced = [...rest.map((o) => (toNum(o.unit_price) > 0 ? { name: o.name, unit: o.unit, kind: o.kind, unit_price: toNum(o.unit_price), save: o.save } : o.prev)).filter(Boolean), ...dropped];
  const lost = [];
  for (const o of priced) {
    const [best] = lines.filter((l) => !l.item_id && !seen.has(l)).map((l) => [alike(o, l), l]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]);
    if (best) { seen.add(best[1]); best[1].prev = o; } else lost.push(o);
  }
  return lost;
}

// Doplňující otázky AI jako formulář. Odpovědi se pošlou spolu s původním popisem.
function askForm() {
  const it = S.intake, ask = it.result.ask || it.result.questions.map((t) => ({ text: t, type: 'text', unit: '', options: [] }));
  if (!ask.length) return '';
  const field = (q, i) => {
    const v = it.answers[q.text] || '';
    if (q.type === 'number') return `<label>${esc(q.text)}<span class="pct"><input data-ans="${i}" inputmode="decimal" autocomplete="off" value="${esc(v)}">${esc(q.unit)}</span></label>`;
    if (q.type === 'text') return `<label>${esc(q.text)}<input data-ans="${i}" autocomplete="off" maxlength="200" value="${esc(v)}"></label>`;
    return `<label>${esc(q.text)}<select data-ans="${i}"><option value="">Nevím</option>${(q.type === 'yesno' ? ['Ano', 'Ne'] : q.options).map((o) => `<option ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
  };
  const main = ask.map((q, i) => [q, i]).filter(([q]) => q.important), rest = ask.map((q, i) => [q, i]).filter(([q]) => !q.important);
  return `<div class="ask"><h3>Upřesněte zakázku</h3>
    ${main.length ? `<p class="muted small">${it.result.lines.length ? 'Bez tohoto se hlavní část nedá přesně spočítat.' : 'Položky navrhneme, jakmile doplníte tyto údaje.'}</p><div class="grid">${main.map(([q, i]) => field(q, i)).join('')}</div>` : ''}
    ${rest.length ? `<p class="muted small">${main.length ? 'Další údaje, které změní cenu. Můžete je přeskočit.' : 'Co nevíte, přeskočte.'}</p><div class="grid">${rest.map(([q, i]) => field(q, i)).join('')}</div>` : ''}
    <div class="row"><button type="button" data-act="reIntake">Dopočítat nabídku</button><span class="muted small ai-left">${aiLeftText()}</span></div></div>`;
}

async function runIntake(btn, again) {
  const it = S.intake;
  if (!it.text.trim() && !it.images.length) { toast('Popište zakázku nebo přidejte fotku.'); return; }
  if (it.busy) return;
  // Nový popis = nová zakázka, staré odpovědi by ji mátly. Při dopočítání se naopak posílají všechny dosavadní.
  const answers = again ? Object.entries(it.answers).filter(([, a]) => String(a).trim()) : [];
  if (again && !answers.length) { toast('Odpovězte aspoň na jednu otázku.'); return; }
  if (!again) it.answers = {};
  stopDictation();
  it.busy = true;
  busy(btn, true, again ? 'Dopočítávám…' : 'Navrhuji položky…');
  try {
    const units = Object.fromEntries(((it.result && it.result.ask) || []).map((q) => [q.text, q.unit]));
    if (again) for (const [q, u] of Object.entries(units)) if (u) it.units[q] = u;
    const r = await api('POST', '/api/ai/intake', { text: it.text, images: it.images, answers: answers.map(([q, a]) => ({ q, a: `${a}${it.units[q] ? ` ${it.units[q]}` : ''}` })) });
    r.lines.forEach((l) => { const h = sameLine(l); l.checked = !h || toNum(h.qty) !== toNum(l.qty); });
    r.dropped = keepManual(it.result ? it.result.lines : [], r.lines, (it.result && it.result.dropped) || []);
    it.result = r;
  } catch (e) {
    toast(e.message);
  }
  it.busy = false;
  if ($('#intake')) renderIntake();
  refreshMe();
}

async function applyIntake(btn) {
  const it = S.intake;
  const res = it.result;
  const chosen = res.lines.filter((l) => l.checked);
  if (!chosen.length) { toast('Vyberte aspoň jednu položku.'); return; }
  const noKind = res.lines.findIndex((l) => l.checked && !l.kind);
  if (noKind >= 0) { toast('U položky mimo ceník vyberte, jestli je to práce, nebo materiál.'); const el = $(`[data-pf=kind][data-i="${noKind}"]`); if (el) el.focus(); return; }
  busy(btn, true, 'Přidávám…');
  // Nové položky, které má řemeslník chtít i příště. Cena je už konečná, proto bez další přirážky.
  let saved = 0, saveErr = '';
  for (const l of chosen.filter((x) => !x.item_id && x.save && toNum(x.unit_price) > 0)) {
    try { l.item_id = (await api('POST', '/api/items', { category: 'Z nabídek', name: l.name, unit: l.unit, kind: l.kind, price: toNum(l.unit_price), markup: 0 })).id; saved++; } catch (e) { saveErr = e.message; }
  }
  if (saved) { S.itemsV = null; loadItems().catch(() => {}); }
  if (!S.quote || S.intake !== it) return;
  let added = 0, changed = 0;
  for (const { item_id, kind, name, unit, qty, unit_price } of chosen) {
    const have = sameLine({ item_id, name, unit });
    if (have) { have.qty = qty; if (!(toNum(have.unit_price) > 0) && toNum(unit_price) > 0) have.unit_price = unit_price; changed++; } else { S.quote.lines.push({ item_id, kind, name, unit, qty, unit_price }); added++; }
  }
  it.result = null;
  renderIntake();
  renderLines();
  updateTotals();
  scheduleSave();
  const missing = zeroLines().length;
  toast(saveErr ? `Do ceníku se nepodařilo uložit: ${saveErr}` : [added ? `Přidáno: ${polozek(added)}.` : '', changed ? `Upraveno množství: ${polozek(changed)}.` : '', missing ? `U ${missing} doplňte cenu.` : '', saved ? `Do ceníku uloženo: ${saved}.` : ''].filter(Boolean).join(' '));
  if (it.images.length && it.keepPhotos !== false) saveIntakePhotos(it);
}

// Fotky z rychlého zadání se uloží k nabídce, aby je řemeslník nemusel nahrávat podruhé.
async function saveIntakePhotos(it) {
  it.saved = it.saved || new Set();
  const fresh = it.images.filter((src) => !it.saved.has(src));
  if (!fresh.length) return;
  const { ok, error } = await storePhotos(it.quoteId, fresh.map((src, i) => () => {
    it.saved.add(src);
    const bin = atob(src.slice(src.indexOf(',') + 1));
    return { blob: new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: 'image/jpeg' }), name: `zadani-${i + 1}.jpg`, undo: () => it.saved.delete(src) };
  }));
  if (error) toast(`Uloženo fotek: ${ok} z ${fresh.length}. ${error}`);
}

// Diktování: rozpoznávání řeči v prohlížeči (zdarma), jinak nahrávka a přepis na serveru.
let dictation = null;
function setDictBtn(on, label) {
  const b = $('#dictBtn');
  if (!b) return;
  b.classList.toggle('rec', on);
  b.textContent = label || (on ? 'Zastavit diktování' : 'Diktovat');
}
function appendIntake(t) {
  if (!t || !t.trim()) return;
  S.intake.text = (S.intake.text.trim() ? S.intake.text.trimEnd() + ' ' : '') + t.trim();
  const ta = $('[data-intake=text]');
  if (ta) ta.value = S.intake.text;
}
function stopDictation() { if (dictation) { dictation.stop(); dictation = null; } }

function toggleDictation() {
  if (dictation) { stopDictation(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    const rec = new SR();
    rec.lang = 'cs-CZ';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) appendIntake(ev.results[i][0].transcript); };
    rec.onerror = (ev) => toast(ev.error === 'not-allowed' ? 'Povolte prohlížeči přístup k mikrofonu.' : 'Diktování se přerušilo.');
    rec.onend = () => { dictation = null; setDictBtn(false); };
    rec.start();
    dictation = rec;
    setDictBtn(true);
    return;
  }
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('Tento prohlížeč diktování neumí. Napište popis ručně.'); return; }
  navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    const mr = new MediaRecorder(stream);
    const chunks = [];
    mr.ondataavailable = (e) => chunks.push(e.data);
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setDictBtn(false, 'Přepisuji…');
      const fd = new FormData();
      fd.append('audio', new Blob(chunks, { type: mr.mimeType || 'audio/webm' }), 'nahravka');
      try { appendIntake((await api('POST', '/api/ai/transcribe', fd)).text); } catch (e) { toast(e.message); }
      refreshMe();
      setDictBtn(false);
    };
    mr.start();
    dictation = { stop: () => mr.state !== 'inactive' && mr.stop() };
    setDictBtn(true);
  }).catch(() => toast('Povolte prohlížeči přístup k mikrofonu.'));
}

// Fotky: zmenšení v telefonu před odesláním (rychlejší a levnější).
async function loadCanvas(file, max) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bmp) throw new Error(`Fotku ${file.name} se nepodařilo načíst.`);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * scale);
  cv.height = Math.round(bmp.height * scale);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return cv;
}

async function addIntakePhotos(files) {
  for (const file of files) {
    if (S.intake.images.length >= 6) { toast('Najednou jde poslat max. 6 fotek.'); break; }
    // 1280 px na delší straně: AI na fotce vidí dost a stojí zhruba o třetinu méně tokenů než 1568 px.
    try { S.intake.images.push((await loadCanvas(file, 1280)).toDataURL('image/jpeg', 0.82)); } catch (e) { toast(e.message); }
  }
  renderIntake();
}

// ---------- Fotky uložené k nabídce ----------
function renderFiles() {
  const files = S.quote.files || [];
  $('#files').innerHTML = files.length
    ? files.map((f) => `<div class="thumb"><a href="/api/files/${esc(f.id)}" target="_blank" rel="noopener"><img src="/api/files/${esc(f.id)}" alt="${esc(f.name)}" loading="lazy"></a><button data-act="delFile" data-id="${esc(f.id)}" aria-label="Smazat fotku">×</button></div>`).join('')
    : '';
}

// Uloží fotky k nabídce. Při přechodu na jinou nabídku se dál ukládají k té původní.
async function storePhotos(quoteId, makers) {
  const here = () => S.quote && S.quote.id === quoteId;
  let ok = 0, error = '';
  if (here()) setSaved('Nahrávám fotky…');
  for (const make of makers) {
    let p = null;
    try {
      p = await make();
      const fd = new FormData();
      fd.append('file', p.blob, p.name);
      await api('POST', `/api/quotes/${quoteId}/files`, fd);
      ok++;
    } catch (e) { error = e.message; if (p && p.undo) p.undo(); }
  }
  const r = await api('GET', `/api/quotes/${quoteId}`).catch(() => null);
  if (r && here()) {
    S.quote.files = r.quote.files;
    if ($('#files')) renderFiles();
    setSaved(ok ? `Nahráno fotek: ${ok}` : '');
  }
  return { ok, error };
}

async function uploadQuotePhotos(files) {
  const { error } = await storePhotos(S.quote.id, [...files].map((file) => async () => {
    const cv = await loadCanvas(file, 2000);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    return { blob, name: (file.name || 'foto').replace(/\.\w+$/, '') + '.jpg' };
  }));
  if (error) toast(error);
}

// ---------- Dokumenty: náhled, tisk, PDF ----------
// Náhled odpovídá PDF ze serveru (src/pdf.js); pravidla pro zálohu a QR jsou i v src/docs.js.
function czIban(account) {
  const m = /^\s*(?:(\d{1,6})-)?(\d{2,10})\s*\/\s*(\d{4})\s*$/.exec(String(account || ''));
  if (!m) return '';
  const bban = m[3] + (m[1] || '').padStart(6, '0') + m[2].padStart(10, '0');
  let r = 0;
  for (const ch of bban + '123500') r = (r * 10 + Number(ch)) % 97;
  return `CZ${String(98 - r).padStart(2, '0')}${bban}`;
}
const ibanOf = (c) => (c && String(c.iban || '').replace(/\s/g, '').toUpperCase()) || (c && czIban(c.bank_account)) || '';
const vsOf = (n) => String(n || '').replace(/\D/g, '').slice(0, 10);
// Záloha podle nastavení nabídky (stejný výpočet jako depositOf v src/docs.js). Text podmínek na ni nemá vliv.
function depositOf(q, totalRaw) {
  const cents = (n) => Math.round((Number(n) || 0) * 100);
  const total = cents(totalRaw), v = toNum(q.deposit_value);
  if (!q.deposit_type || q.deposit_type === 'none' || !(v > 0) || !(total > 0)) return null;
  const pct = q.deposit_type === 'percentage' ? Math.min(100, v) : null;
  const amount = pct == null ? cents(v) : Math.min(total, Math.round((total * pct) / 10000) * 100);
  if (!(amount > 0)) return null;
  return { type: q.deposit_type, pct, amount: amount / 100, rest: Math.max(0, total - amount) / 100, over: amount > total };
}
const depName = (d) => (d.pct == null ? 'Záloha' : `Záloha ${nf.format(d.pct)} %`);

// Věta do platebních podmínek podle nastavené zálohy.
function termsFor(type, value) {
  const v = toNum(value);
  if (type === 'percentage' && v >= 100) return 'Platba: celá částka předem na základě zálohové faktury.';
  if (type === 'percentage' && v > 0) return `Platba: ${nf.format(v)} % předem na základě zálohové faktury, ${nf.format(r2(100 - v))} % při předání díla.`;
  if (type === 'fixed' && v > 0) return `Platba: záloha ${kc(v)} předem na základě zálohové faktury, doplatek při předání díla.`;
  return 'Platba: celá částka po předání díla.';
}
// Procento, které text podmínek výslovně spojuje se zálohou. Slouží jen k upozornění, nic se podle něj nepočítá.
function termsPct(terms) {
  for (const part of String(terms || '').split(/[;\n]|[,.](?!\d)/)) {
    if (!/záloh|předem/i.test(part)) continue;
    const m = /(\d+(?:[.,]\d+)?)\s*%(?!\s*DPH)/i.exec(part);
    if (m) return Number(m[1].replace(',', '.'));
  }
  return null;
}
function termsClash() {
  const q = S.quote, p = termsPct(q.payment_terms);
  if (p == null) return '';
  const set = q.deposit_type === 'percentage' ? toNum(q.deposit_value) : null;
  if (set === p) return '';
  return `V textu platebních podmínek je záloha ${nf.format(p)} %, ale nastavená je ${q.deposit_type === 'none' || !toNum(q.deposit_value) ? 'nabídka bez zálohy' : set == null ? `pevná částka ${kc(q.deposit_value)}` : `záloha ${nf.format(set)} %`}. Platí nastavení, text zákazníka jen zmate.`;
}

function depFields() {
  const q = S.quote, type = q.deposit_type || 'none', off = q.invoice_no ? 'disabled' : '';
  return `<label>Záloha<select data-dep="type" ${off}>${[['none', 'Bez zálohy'], ['percentage', 'Procenta z ceny'], ['fixed', 'Pevná částka']].map(([k, l]) => `<option value="${k}" ${type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${type === 'none' ? '' : `<label>${type === 'fixed' ? 'Výše zálohy (Kč)' : 'Výše zálohy (%)'}<input data-dep="value" inputmode="decimal" autocomplete="off" value="${toNum(q.deposit_value) ? esc(nf.format(q.deposit_value)) : ''}" ${off}></label>`}
    <p class="wide small" id="depNote" aria-live="polite">${depNote()}</p>`;
}
function depNote() {
  const q = S.quote, d = depositOf(q, quoteTotals().total);
  const clash = q.invoice_no ? '' : termsClash();
  return [S.depErr && `<span class="err">${esc(S.depErr)}</span>`,
    d && d.over ? `<span class="err">Záloha ${kc(d.amount)} je vyšší než cena nabídky. Dokud ji neupravíte, nabídku nejde poslat.</span>`
      : d ? `<span class="muted">Záloha ${kc(d.amount)}, doplatek ${kc(d.rest)}.</span>`
        : !S.depErr && q.deposit_type !== 'none' && !toNum(q.deposit_value) ? '<span class="muted">Zadejte výši zálohy.</span>' : '',
    clash && `<span class="err">${esc(clash)}</span> <button type="button" class="linkish" data-act="depTerms">Přepsat text podle zálohy</button>`].filter(Boolean).join('<br>');
}
function renderDep(all) {
  const box = $('#depBox');
  if (box && all) box.innerHTML = depFields();
  else if ($('#depNote')) $('#depNote').innerHTML = depNote();
}
// Text, který si řemeslník sám nenapsal, se mění spolu se zálohou. Vlastní text zůstane a případný rozpor se ukáže.
function setDeposit(type, value) {
  const q = S.quote;
  const auto = q.payment_terms.trim() === termsFor(q.deposit_type, q.deposit_value) || !q.payment_terms.trim();
  q.deposit_type = type; q.deposit_value = value;
  if (auto) { q.payment_terms = termsFor(type, value); const t = $('[data-q=payment_terms]'); if (t) t.value = q.payment_terms; }
  scheduleSave();
}
function onDepInput(el) {
  const q = S.quote;
  S.depErr = '';
  if (el.dataset.dep === 'type') {
    const st = settings(), d = depositOf(q, quoteTotals().total);
    setDeposit(el.value, el.value === 'percentage' ? (st.depositType === 'percentage' && st.depositValue) || 70 : el.value === 'fixed' ? (d ? d.amount : 0) : 0);
    renderDep(true);
    return;
  }
  const raw = el.value.replace(/\s/g, '').replace(',', '.'), v = raw === '' ? 0 : Number(raw);
  // Neplatná hodnota se neuloží, platí poslední správná.
  if (!Number.isFinite(v)) S.depErr = 'Zadejte číslo.';
  else if (v < 0) S.depErr = 'Záloha nemůže být záporná.';
  else if (q.deposit_type === 'percentage' && v > 100) S.depErr = 'Záloha může být nejvýš 100 %.';
  else setDeposit(q.deposit_type, r2(v));
  renderDep();
}

// Co zbývá na faktuře po odečtení plateb nejpozději ze dne vystavení (stejně jako dueOf v src/docs.js).
function invoiceDue(total) {
  const q = S.quote, d = S.invDraft;
  const paid = q.invoice_no ? r2((q.payments || []).filter((p) => p.paid_on <= q.invoice_issued).reduce((a, p) => a + p.amount, 0))
    : Math.max(0, r2(toNum(d && d.id === q.id ? d.deposit : 0)));
  const left = r2(total - paid);
  return { paid, left: paid > 0 && left < 1 ? 0 : left, over: left <= -1 ? -left : 0 };
}
function depOverTxt() {
  const { over } = invoiceDue(quoteTotals().total);
  return over > 0 ? `Zákazník zaplatil o ${kc(over)} víc, než je cena. Zkontrolujte výši přijaté platby. S touhle částkou fakturu nejde vystavit.` : '';
}
function spayd(iban, amount, vs, msg) {
  if (!iban || !(amount > 0)) return '';
  const m = fold(msg).toUpperCase().replace(/[^0-9A-Z -]/g, '').slice(0, 60);
  return `SPD*1.0*ACC:${iban}*AM:${Number(amount).toFixed(2)}*CC:CZK${vs ? `*X-VS:${vs}` : ''}${m ? `*MSG:${m}` : ''}`;
}
function qrSvg(text) {
  if (!text || !window.qrcode) return '';
  const qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true, alt: 'QR platba' });
}

function docHtml(kind) {
  const q = S.quote;
  const inv = kind === 'invoice';
  const t = quoteTotals();
  const c = t.company || {};
  const number = inv ? (q.invoice_no || 'přidělí se při vystavení') : q.number;
  const title = inv ? (t.vatPayer ? 'Faktura – daňový doklad' : 'Faktura') : 'Cenová nabídka';
  const iban = ibanOf(c);
  const vs = vsOf(inv ? q.invoice_no : q.number);
  const party = (lbl, name, rows) => `<div class="party"><div class="lbl">${lbl}</div><b>${esc(name) || '–'}</b>${rows.filter(Boolean).map((r) => `<div>${esc(r)}</div>`).join('')}</div>`;
  const meta = (inv
    ? [['Datum vystavení', dateCz(q.invoice_issued || (S.invDraft && S.invDraft.issued))], ['DUZP', dateCz(q.invoice_duzp || (S.invDraft && S.invDraft.duzp))],
      ['Datum splatnosti', dateCz(q.invoice_due || (S.invDraft && S.invDraft.due))],
      ['Způsob úhrady', 'Bankovní převod'], c.bank_account && ['Číslo účtu', c.bank_account], iban && ['IBAN', iban], ['Variabilní symbol', vs]]
    : [['Datum', dateCz(quoteDate(q))], q.valid_until && ['Platnost nabídky do', dateCz(q.valid_until)], q.title && ['Zakázka', q.title]]).filter(Boolean);
  const dep = inv ? null : depositOf(q, t.total);
  const due = inv ? invoiceDue(t.total) : { paid: 0, left: t.total, over: 0 };
  const payAmount = inv ? due.left : dep ? dep.amount : 0;
  const qr = iban ? qrSvg(spayd(iban, payAmount, vs, inv ? `FAKTURA ${q.invoice_no || ''}` : `ZALOHA NABIDKA ${q.number}`)) : '';
  const qrBox = !qr ? '<div></div>' : inv
    ? `<div class="qr">${qr}<div>QR platba</div></div>`
    : `<div class="qr-dep"><div class="qr">${qr}<div>QR platba zálohy</div></div>${dep ? `<div class="qr-info">
        <div class="lbl">${depName(dep)} k úhradě</div>
        <div>Částka: <b>${kc(dep.amount)}</b></div>
        ${c.bank_account ? `<div>Číslo účtu: <b>${esc(c.bank_account)}</b></div>` : ''}
        <div>IBAN: <b>${esc(iban)}</b></div>
        <div>Variabilní symbol: <b>${esc(vs)}</b></div></div>` : ''}</div>`;
  const multi = (s2) => esc(s2).replace(/\n/g, '<br>');
  return `<div class="doc">
    <div class="doc-head"><h1>${title}</h1><div class="docno">č. ${esc(number)}</div></div>
    <div class="parties">
      ${party('Dodavatel', c.name, [c.street, [c.zip, c.city].filter(Boolean).join(' '), c.ico && `IČO: ${c.ico}`, c.dic && `DIČ: ${c.dic}`, t.vatPayer ? 'Plátce DPH' : 'Neplátce DPH', c.phone && `Tel.: ${c.phone}`, c.email])}
      ${party('Odběratel', q.customer_name, [q.customer_address, q.customer_ico && `IČO: ${q.customer_ico}`, q.customer_phone && `Tel.: ${q.customer_phone}`, q.customer_email])}
    </div>
    <div class="meta">${meta.map(([k, v]) => `<div>${k}: <b>${esc(v)}</b></div>`).join('')}</div>
    <table class="doc-lines"><thead><tr><th>Popis</th><th class="r">Množství</th><th class="r">${t.vatPayer ? 'Cena/j. bez DPH' : 'Cena/j.'}</th><th class="r">Celkem</th></tr></thead>
      <tbody>${q.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${nf.format(toNum(l.qty))} ${esc(l.unit)}</td><td class="r">${kc(l.unit_price)}</td><td class="r">${kc(toNum(l.qty) * toNum(l.unit_price))}</td></tr>`).join('')
        || '<tr><td colspan="4" class="muted">Zatím žádné položky.</td></tr>'}</tbody></table>
    <div class="doc-bottom">
      ${qrBox}
      <div class="doc-totals">
        ${t.discount > 0 ? `<div>Součet položek: <b>${kc(t.subtotal)}</b></div>${t.rows.map((r) => `<div>${esc(r.label)}: <b>−${kc(r.amount)}</b></div>`).join('')}` : ''}
        ${t.vatPayer ? `<div>Základ daně: <b>${kc(t.base)}</b></div><div>DPH ${nf.format(t.rate)} %: <b>${kc(t.vat)}</b></div>` : ''}
        ${due.paid > 0 ? `<div>Celkem: <b>${kc(t.total)}</b></div><div>Už zaplaceno: <b>−${kc(due.paid)}</b></div>` : ''}
        ${due.over > 0 ? `<div>Přeplatek: <b>${kc(due.over)}</b></div>` : ''}
        <div class="big">${inv ? 'K úhradě' : 'Cena celkem'}: <b>${kc(due.left)}</b></div>
        ${dep ? `<div>${depName(dep)}: <b>${kc(dep.amount)}</b></div><div class="muted">Doplatek: <b>${kc(dep.rest)}</b></div>` : ''}
      </div>
    </div>
    ${!inv && q.payment_terms ? `<div class="doc-pay"><div class="lbl">Platební podmínky</div>${multi(q.payment_terms)}</div>` : ''}
    ${!inv && q.extra_work ? `<div class="doc-pay"><div class="lbl">Vícepráce</div>${multi(q.extra_work)}</div>` : ''}
    ${q.note ? `<p class="doc-note">${multi(q.note)}</p>` : ''}
  </div>`;
}

const docUrl = (kind, dl) => `/api/quotes/${encodeURIComponent(S.quote.id)}/pdf?doc=${kind}${dl ? '&dl=1' : ''}`;

async function showDocView(view) {
  S.docView = view;
  $$('.docnav [data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
  const ed = $('#editor'), dv = $('#docview');
  if (view === 'edit') { ed.hidden = false; dv.innerHTML = ''; renderTotalBar(); return; }
  await flushSave();
  await loadQrLib().catch(() => {});
  ed.hidden = true;
  const q = S.quote;
  const inv = view === 'invoice';
  const st = settings();
  const plusDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400000).toISOString().slice(0, 10);
  const today = isoToday();
  let top;
  if (inv && !q.invoice_no) {
    // Co už řemeslník vyplnil, přežije přepnutí záložky, doplnění firmy i návštěvu jiné nabídky.
    S.invDraft = { id: q.id, issued: today, duzp: today, due: plusDays(today, toNum(st.dueDays) || 14), deposit: '', paid_on: today, method: 'prevod', ...S.invEdits[q.id] };
    const agreed = depositOf(q, quoteTotals().total);
    top = `<section class="section">
      <h2>Vystavit fakturu</h2>
      <p class="muted">Zkontrolujte náhled níže. Po vystavení dostane faktura číslo z vaší řady a nabídka se označí jako fakturovaná.</p>
      <div class="grid">
        <label>Datum vystavení<input type="date" id="invIssued" data-draft="issued" value="${esc(S.invDraft.issued)}"></label>
        <label>DUZP<input type="date" id="invDuzp" data-draft="duzp" value="${esc(S.invDraft.duzp)}"></label>
        <label>Splatnost<input type="date" id="invDue" data-draft="due" value="${esc(S.invDraft.due)}"></label>
      </div>
      <div class="vat-box">${vatSwitch('doc')}</div>
      <h3>Zaplatil už zákazník zálohu?</h3>
      <p class="muted small">Odečte se od částky k úhradě i od QR platby. ${agreed ? `Podle nabídky má záloha být ${kc(agreed.amount)}. ` : ''}Když nic nezaplatil, nechte částku prázdnou.</p>
      <div class="grid">
        <label>Zaplacená záloha v Kč<input id="depAmount" data-draft="deposit" value="${esc(S.invDraft.deposit)}" inputmode="decimal" autocomplete="off"></label>
        <label>Zaplaceno dne<input type="date" id="depDate" data-draft="paid_on" value="${esc(S.invDraft.paid_on)}" max="${today}"></label>
        <p class="wide err" id="depOver" role="alert">${depOverTxt()}</p>
        <label>Jak zaplatil<select id="depMethod" data-draft="method">${Object.entries(METHODS).map(([k, l]) => `<option value="${k}" ${S.invDraft.method === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <p class="muted small" id="vatDep" ${quoteTotals().vatPayer ? '' : 'hidden'}>Pro plátce DPH: Krafto zálohu jen odečte od částky k úhradě, DPH na faktuře počítá z celé zakázky. Jak zálohu správně vyúčtovat, ověřte s účetní.</p>
      <div class="row issue"><button class="primary" data-act="issueInvoice">Vystavit fakturu</button></div>
    </section>`;
  } else {
    top = `${inv ? '' : `<div class="vat-box">${vatSwitch('doc')}</div>`}<div class="doc-actions">
      ${inv ? `<label>Vystaveno<input type="date" data-q="invoice_issued" value="${esc(q.invoice_issued)}"></label>
        <label>DUZP<input type="date" data-q="invoice_duzp" value="${esc(q.invoice_duzp)}"></label>
        <label>Splatnost<input type="date" data-q="invoice_due" value="${esc(q.invoice_due)}"></label>` : ''}
      <div class="row">
        <button class="primary" data-act="sendDialog" data-kind="${view}">Odeslat e-mailem</button>
        <a class="btn" href="${docUrl(view, true)}" download>Stáhnout PDF</a>
        <button data-act="openPdf" data-kind="${view}">Otevřít PDF</button>
        <button data-act="printDoc" data-kind="${view}">Tisk</button>
      </div>
    </div>`;
  }
  const c = quoteTotals().company;
  const zl = zeroLines().length;
  const notes = [];
  const accV = (q.versions || []).find((v) => v.accepted_at);
  const warnVer = view === 'quote' ? `<div id="shareNote2">${shareNote()}</div>`
    : '';
  if (inv && !q.invoice_no && accV && r2(accV.total) !== r2(quoteTotals().total)) notes.push(`<b>Zákazník přijal ${kc(accV.total)}, faktura by byla na ${kc(quoteTotals().total)}.</b> Než ji vystavíte, domluvte se na změně, nebo se v Cenové nabídce vraťte na verzi ${accV.version}.`);
  const dep = view === 'quote' ? depositOf(q, quoteTotals().total) : null;
  if (dep && dep.over) notes.push(`<b>Záloha ${kc(dep.amount)} je vyšší než cena nabídky.</b> Upravte ji v Konceptu, jinak nabídku nejde stáhnout ani poslat.`);
  if (zl) notes.push(`<b>${zl === 1 ? '1 položka má' : `${zl} ${zl < 5 ? 'položky mají' : 'položek má'}`} cenu 0 Kč.</b> Před odesláním ji doplňte v Konceptu, jinak bude v nabídce zdarma.`);
  if (!c) notes.push('<b>Na dokumentu chybí dodavatel.</b> Vyberte firmu v Konceptu' + (may('company') ? ', případně ji přidejte v záložce <a href="#/firmy">Firmy</a>.' : '.'));
  // Bez účtu chybí QR platba: na faktuře vždy, na nabídce jen když se platí záloha.
  else if (!ibanOf(c) && (inv ? invoiceDue(quoteTotals().total).left > 0 : dep)) notes.push(`<span data-qr></span>Dokument bude bez QR platby, firma nemá vyplněné číslo účtu. ${may('company') ? `<a href="#/firmy/${esc(c.id)}" data-act="fixCompany">Doplnit účet</a>` : 'Doplní ho majitel účtu.'}`);
  const warn = !notes.length ? '' : notes.length === 1 ? `<div class="plan-note" id="docNotes"><p>${notes[0]}</p></div>` : `<div class="plan-note" id="docNotes"><ul>${notes.map((n) => `<li>${n}</li>`).join('')}</ul></div>`;
  dv.innerHTML = `${top}${inv && q.invoice_no ? payBoxHtml() : ''}${warnVer}${warn}${view === 'quote' ? shareBox() : ''}<div class="paper">${docHtml(view)}</div>${inv ? eetNote() : ''}`;
  renderTotalBar();
  window.scrollTo(0, 0);
}

const verWhen = (ms) => new Date(ms).toLocaleString('cs-CZ', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Prague' });
// Datum na nabídce je den zveřejnění verze, kterou má zákazník. Rozpracovaný koncept má datum poslední změny (stejně to dělá server).
const quoteDate = (q) => { const v = (q.versions || [])[0]; return v && !q.share_changed ? v.created : q.updated || Date.now(); };
// Co má zákazník a co je rozpracované. Bez zveřejnění se k zákazníkovi žádná úprava nedostane.
function shareNote() {
  const q = S.quote, v = (q.versions || [])[0];
  if (!v || !q.share_changed || q.invoice_no) return '';
  const now = quoteTotals().total;
  // Bez odkazu zákazník poslední verzi online neotevře ani nepřijme, i když v historii zůstává.
  if (!q.share_token && !v.accepted_at) return `<div class="plan-note ver-note"><p><b>Odkaz pro zákazníka teď není aktivní.</b>
    Poslední zveřejněná je verze ${v.version} za ${kc(v.total)}, online ji ale nejde otevřít ani přijmout. Od té doby jste nabídku změnili${r2(now) !== r2(v.total) ? `, teď je za ${kc(now)}` : ''}.</p>
    <div class="row"><button type="button" data-act="publishVer">Zveřejnit verzi ${v.version + 1} a vytvořit odkaz</button><button type="button" class="quiet" data-act="restoreVer" data-v="${v.version}">Vrátit na verzi ${v.version}</button></div></div>`;
  return `<div class="plan-note ver-note"><p><b>${v.accepted_at ? `Zákazník přijal verzi ${v.version} za ${kc(v.total)}.` : `Zákazník má verzi ${v.version} za ${kc(v.total)}.`}</b>
    Od té doby jste nabídku změnili${r2(now) !== r2(v.total) ? `, teď je za ${kc(now)}` : ''}. ${v.accepted_at ? 'Po zveřejnění změn ji bude muset přijmout znovu.' : 'Dokud změny nezveřejníte, uvidí a může přijmout jen tu původní.'}</p>
    <div class="row"><button type="button" data-act="publishVer">Zveřejnit jako verzi ${v.version + 1}</button><button type="button" class="quiet" data-act="restoreVer" data-v="${v.version}">Vrátit na verzi ${v.version}</button></div></div>`;
}
function renderShareNote() { const el = $('#shareNote'); if (el) el.innerHTML = shareNote(); }

function versionList() {
  const q = S.quote, list = q.versions || [];
  if (!list.length) return '';
  return `<details class="ver-list"><summary>Historie verzí (${list.length})</summary><ul class="list plain">${list.map((v, i) => `<li class="row between"><span><b>Verze ${v.version}</b>, ${kc(v.total)} <span class="muted">zveřejněná ${verWhen(v.created)}${v.accepted_at ? `, přijal zákazník${v.accepted_by ? ` (${esc(v.accepted_by)})` : ''} ${verWhen(v.accepted_at)}` : i ? ', neaktuální' : ''}</span></span>
    <span class="row"><a class="btn quiet" href="/api/quotes/${encodeURIComponent(q.id)}/versions/${v.version}/pdf" target="_blank" rel="noopener">PDF</a>${q.invoice_no || (!i && !q.share_changed) ? '' : `<button type="button" class="quiet" data-act="restoreVer" data-v="${v.version}">Vrátit</button>`}</span></li>`).join('')}</ul></details>`;
}

// Odkaz pro zákazníka: nabídku si prohlédne a přijme tlačítkem, aniž by musel mít účet.
function shareBox() {
  const q = S.quote;
  const url = q.share_token ? `${location.origin}/n/${q.share_token}` : '';
  const last = (q.versions || [])[0];
  const accepted = q.accepted_at
    ? `<p><b>Zákazník nabídku přijal ${esc(verWhen(q.accepted_at))}</b>${q.accepted_by ? ` (${esc(q.accepted_by)})` : ''}.</p>` : '';
  return `<section class="section share">
    <h2>Odkaz pro zákazníka</h2>
    ${accepted}
    ${url ? `<p class="muted">${last ? `Zákazník na odkazu vidí verzi ${last.version} za ${kc(last.total)} a může ji přijmout.` : 'Zákazník na odkazu uvidí nabídku a může ji přijmout.'} Přijde vám o tom e-mail.</p>
      <div class="share-row"><input readonly value="${esc(url)}" aria-label="Odkaz na nabídku" id="shareUrl">
      <button type="button" data-act="copyShare">Kopírovat</button><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Otevřít</a>
      <button type="button" class="quiet" data-act="unshare">Zrušit odkaz</button></div>`
    : `${last ? `<p><b>Odkaz teď není aktivní.</b> Zákazník nabídku online neotevře ani nepřijme. Pro další sdílení vytvořte nový odkaz.</p>` : ''}<p class="muted">Vytvořte odkaz, který pošlete zákazníkovi třeba přes SMS nebo WhatsApp. Uvidí na něm nabídku a přijme ji jedním tlačítkem. Při odeslání e-mailem se odkaz přidá sám.</p>
      <div class="row"><button type="button" data-act="share">Vytvořit odkaz</button></div>`}
    ${versionList()}
  </section>`;
}

function applySent(r) {
  Object.assign(S.quote, { versions: r.versions, share_changed: r.share_changed, accepted_at: r.accepted_at, accepted_by: r.accepted_by });
  renderShareNote();
}

async function shareQuote(publish) {
  await saveNow();
  const r = await api('POST', `/api/quotes/${encodeURIComponent(S.quote.id)}/share`, { publish: !!publish });
  const again = publish && S.quote.accepted_at && !(r.versions[0] || {}).accepted_at;
  Object.assign(S.quote, { share_token: r.url.split('/n/')[1], versions: r.versions, share_changed: r.share_changed });
  if (again) { S.quote.accepted_at = null; S.quote.accepted_by = null; if (S.quote.status === 'prijata') { S.quote.status = 'odeslana'; const sel = $('[data-q=status]'); if (sel) sel.value = 'odeslana'; } }
  renderShareNote();
  return r;
}

// EET 2.0 od 1. 1. 2027: platba při osobním kontaktu (hotově, kartou i QR kódem na místě) se eviduje.
function eetNote() {
  return `<p class="muted small eet-note">Od 1. 1. 2027 platí EET 2.0. Když vám zákazník fakturu zaplatí přímo na místě (hotově, kartou nebo QR kódem při předání), může jít o tržbu, kterou je potřeba evidovat. Převod z účtu bez osobního setkání se neeviduje. Zda se vás evidence týká, ověřte s účetní nebo na <a href="https://eet.gov.cz" target="_blank" rel="noopener">eet.gov.cz</a>.</p>`;
}

async function issueInvoice(btn) {
  busy(btn, true, 'Vystavuji…');
  try {
    await saveNow();
    const r = await api('POST', `/api/quotes/${encodeURIComponent(S.quote.id)}/invoice`, {
      vat_payer: !!quoteTotals().vatPayer,
      invoice_issued: $('#invIssued').value, invoice_duzp: $('#invDuzp').value, invoice_due: $('#invDue').value,
      deposit: { amount: $('#depAmount').value, paid_on: $('#depDate').value, method: $('#depMethod').value },
    });
    Object.assign(S.quote, r);
    delete S.invEdits[S.quote.id];
    const sup = $('[data-q=company_id]'); if (sup) sup.disabled = true;
    const del = $('[data-act=delQuote]'); if (del) del.remove();
    const sel = $('[data-q=status]'); if (sel) sel.value = r.status;
    toastOk(`Faktura ${r.invoice_no} vystavena.`);
    showDocView('invoice');
  } catch (e) { toast(e.message); busy(btn, false); }
}

async function printDoc(kind) {
  await flushSave();
  await loadQrLib().catch(() => {});
  $('#print').innerHTML = docHtml(kind);
  const old = document.title;
  document.title = kind === 'invoice' ? `Faktura ${S.quote.invoice_no}` : `Nabidka ${S.quote.number}`;
  window.print();
  document.title = old;
}

// ---------- Ceník ----------
// Tři panely s vlastní adresou: Položky (#/cenik), Sady (#/cenik/sady) a Nahrané ceníky (#/cenik/nahrane).
const pocet = (n, one, few, many) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;
const polozek = (n) => pocet(n, 'položka', 'položky', 'položek');

function cenikPanel() {
  const [, , p] = (location.hash.slice(1) || '').split('/');
  if (p === 'sady' || p === 'nahrane' || p === 'polozky') return p;
  // I prázdný ceník začíná na Položkách: tam je na výběr nahrání ceníku i vzorové položky podle oboru.
  return 'polozky';
}

async function viewItems() {
  const [, k] = await fresh(Promise.all([loadItems(), api('GET', '/api/kits')]));
  if (!location.hash.startsWith('#/cenik')) return; // mezitím odešel jinam
  S.kits = k.kits; S.kitTips = k.recommended; S.kitTrade = k.trade;
  const st = settings();
  const panel = cenikPanel();
  const tab = (id, href, label, n) => `<a href="${href}" ${panel === id ? 'aria-current="page"' : ''}>${label}${n ? ` <span>${n}</span>` : ''}</a>`;
  render(`
    <div class="head">
      <div><h1>Ceník</h1><p class="muted">${Object.keys(KIND).every((x) => !kindMarkup(x, st))
        ? 'Ceny bez DPH. Do nabídky jdou tak, jak jsou. Když máte v ceníku nákupní ceny od dodavatele, ' + (may('settings') ? 'nastavte si přirážku v <a href="#/nastaveni">Nastavení</a>.' : 'přirážku nastaví majitel účtu.')
        : `Ceny bez DPH a bez přirážky. Prodejní cenu Krafto dopočítá: ${Object.entries(KIND).map(([x, v]) => `${v.toLowerCase()} +${nf.format(kindMarkup(x, st))} %`).join(', ')} (${may('settings') ? 'změníte v <a href="#/nastaveni">Nastavení</a>' : 'nastavuje majitel účtu'}).`}</p></div>
      ${panel === 'nahrane' || (panel === 'polozky' && !S.items.length) ? '' : `<a class="btn ${panel === 'sady' ? '' : 'primary'}" href="#/cenik/nahrane">Nahrát ceník</a>`}
    </div>
    <nav class="kind-tabs panel-tabs" aria-label="Části ceníku">
      ${tab('polozky', S.items.length ? '#/cenik' : '#/cenik/polozky', 'Položky', S.items.length)}
      ${tab('sady', '#/cenik/sady', 'Sady', S.kits.length)}
      ${tab('nahrane', '#/cenik/nahrane', 'Nahrané ceníky', S.sources.filter((x) => x.id !== '_none').length)}
    </nav>
    <div id="cenikPanel"></div>`);
  if (panel === 'sady') renderKitsPanel();
  else if (panel === 'nahrane') renderSourcesPanel();
  else renderItemsPanel();
  refreshSetup('cenik');
}

// Přepne na panel Položky (když už tam jsme, jen ho načte znovu).
function gotoItems() {
  if (location.hash === '#/cenik') return viewItems();
  location.hash = '#/cenik';
}

function renderSourcesPanel() {
  const has = S.sources.length > 0;
  $('#cenikPanel').innerHTML = `
    <section class="section" id="import"></section>
    ${S.items.length ? '' : `<section class="section"><h2>Nemáte ceník v souboru?</h2>${emptyItemsHelp()}</section>`}
    ${has ? `<section class="section">
      <h2>Nahrané ceníky</h2>
      <p class="muted">${may('pricesDelete') ? 'Když dodavatel změní ceny, nahrajte nový ceník a při ukládání vyberte, který starý nahrazuje. Smazáním ceníku zmizí jen jeho položky, hotové nabídky zůstanou beze změny.' : 'Smazat nebo nahradit celý ceník může majitel účtu. Vy můžete přidat nový a upravovat jednotlivé položky.'}</p>
      <ul class="list plain">${S.sources.map((x) => `<li class="row"><span><b>${esc(x.name)}</b> <span class="muted">${polozek(x.items)}${x.created ? `, nahráno ${dateCz(x.created)}` : ''}</span></span>
        ${may('pricesDelete') ? `<button type="button" class="quiet" data-act="delSource" data-id="${esc(x.id)}">Smazat ceník</button>` : ''}</li>`).join('')}</ul>
    </section>` : ''}`;
  renderImport();
}

const emptyItemsHelp = () => `
  <p class="muted">Položky můžete <a href="#/cenik/polozky">přidat ručně</a>${settings().tradeKey ? ', nebo začít s typickými položkami pro váš obor a doplnit k nim ceny.</p><p><button type="button" data-act="tradeItems">Vložit vzorové položky pro můj obor</button></p>'
    : may('settings') ? '. Když si v <a href="#/nastaveni">Nastavení</a> vyberete obor, můžete začít se vzorovými položkami.</p>' : '.</p>'}`;

// Prázdný ceník: dvě rovnocenné cesty vedle sebe.
function emptyItemsChoice() {
  const st = settings();
  return `<div class="choice">
    <div><h3>Mám ceník</h3><p class="muted">PDF, fotka nebo CSV od dodavatele. Krafto položky přečte a vy je zkontrolujete.</p>
      <a class="btn primary" href="#/cenik/nahrane">Nahrát ceník</a></div>
    <div><h3>Ceník nemám</h3>${st.tradeKey
      ? `<p class="muted">Vložíme typické položky pro obor${st.trade ? ` <b>${esc(st.trade)}</b>` : ''}, zatím bez cen. Ty doplníte sami.</p><button type="button" data-act="tradeItems">Použít vzorový ceník</button>`
      : may('settings') ? '<p class="muted">Vyberte si v Nastavení obor a nabídneme vám typické položky.</p><a class="btn" href="#/nastaveni">Vybrat obor</a>'
        : '<p class="muted">Položky přidáte ručně tlačítkem nahoře.</p>'}</div>
  </div>`;
}

function renderItemsPanel() {
  $('#cenikPanel').innerHTML = `
    <section class="section">
      <div class="section-head"><h2>Položky (${S.items.length})</h2>
        ${S.addOpen ? '' : '<button type="button" data-act="addItemOpen">Přidat položku</button>'}</div>
      ${S.addOpen ? addItemForm() : ''}
      ${S.items.length ? `<div class="kind-tabs" role="group" aria-label="Druh položek" id="kindTabs">${kindTabs()}</div>
      <input id="itemFilter" placeholder="Hledat v celém ceníku…" value="${esc(S.itemFilter)}" aria-label="Hledat v ceníku">` : ''}
      <div id="itemsTable"></div>
    </section>`;
  renderItemsTable();
}

function addItemForm() {
  const d = S.addDefaults || { category: '', unit: 'ks', kind: S.itemKind || 'prace' };
  return `<form data-form="addItem" class="add-item">
      <h3>Nová položka</h3>
      <div class="grid">
        <label class="wide">Název<input name="name" required></label>
        <label>Kategorie<input name="category" list="cats" placeholder="např. Montáž" value="${esc(d.category)}"></label>
        <label>Jednotka<input name="unit" value="${esc(d.unit)}"></label>
        <label>Druh<select name="kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${d.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Cena bez přirážky (Kč)<input name="price" inputmode="decimal" required></label>
      </div>
      <div class="row"><button type="submit" class="primary">Přidat do ceníku</button><button type="button" class="quiet" data-act="addItemClose">Zavřít</button></div>
      <datalist id="cats">${[...new Set(S.items.map((i) => i.category).filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    </form>`;
}

// Ceník rozdělený na práci, materiál, dopravu a beton: záložky s počty a skupiny podle druhu.
function kindTabs() {
  const n = (k) => S.items.filter((i) => (k ? i.kind === k : true)).length;
  return [['', 'Vše'], ...Object.entries(KIND)].map(([k, v]) =>
    `<button type="button" data-act="itemKind" data-kind="${k}" aria-pressed="${(S.itemKind || '') === k}">${v} <span>${n(k)}</span></button>`).join('');
}

// Dlouhý ceník: bez hledání jsou položky v rozbalovacích kategoriích (do 150 položek otevřené, jinak zavřené),
// zavřená kategorie se vůbec nevykresluje a najednou se ukáže nejvýš ROWS_STEP řádků.
const ROWS_STEP = 300, OPEN_LIMIT = 150;
const catKey = (i) => `${i.kind}|${i.category || ''}`;

function itemRow(i) {
  return `<tr data-item="${esc(i.id)}">
      <td class="name"><input data-f="name" value="${esc(i.name)}" aria-label="Název"></td>
      <td class="unit"><input data-f="unit" value="${esc(i.unit)}" aria-label="Jednotka"></td>
      <td class="kind"><select data-f="kind" aria-label="Druh">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${i.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td class="price"><input data-f="price" value="${esc(nf.format(i.price))}" inputmode="decimal" aria-label="Cena bez přirážky"></td>
      <td class="qty mk"><input data-f="markup" value="${i.markup == null ? '' : esc(nf.format(i.markup))}" inputmode="decimal" placeholder="přirážka výchozí" aria-label="Vlastní přirážka v %"></td>
      <td class="total" data-sell>${kc(i.final_price)}</td>
      <td class="del"><button class="quiet icon" data-act="delItem" data-id="${esc(i.id)}" aria-label="Smazat položku">×</button></td>
    </tr>`;
}
const itemsTableHtml = (rows) => `<div class="table-wrap"><table class="items">
    <thead><tr><th>Název</th><th>Jedn.</th><th>Druh</th><th class="right">Cena</th><th class="right">Přirážka %</th><th class="right">Prodejní</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
const moreRows = (key, shown, total) => (total > shown
  ? `<p><button type="button" data-act="moreItems" data-key="${esc(key)}">Zobrazit dalších ${Math.min(ROWS_STEP, total - shown)}</button> <span class="muted small">Zobrazeno ${shown} z ${total}</span></p>` : '');
const shownRows = (key) => (S.rowsShown && S.rowsShown[key]) || ROWS_STEP;

function catBody(key, list) {
  const n = shownRows(key);
  return itemsTableHtml(list.slice(0, n).map(itemRow).join('')) + moreRows(key, n, list.length);
}

function renderItemsTable() {
  const box = $('#itemsTable');
  if (!box) return;
  if (!S.items.length) {
    box.innerHTML = emptyItemsChoice();
    return;
  }
  const words = searchWords(S.itemFilter);
  const order = Object.keys(KIND);
  const cmp = new Intl.Collator('cs').compare;
  const list = S.items
    .filter((i) => !S.itemKind || i.kind === S.itemKind)
    .filter((i) => { if (!words.length) return true; const t = fold(`${i.name} ${i.category}`); return words.every((w) => t.includes(w)); })
    .sort((a, b) => (order.indexOf(a.kind) - order.indexOf(b.kind)) || cmp(a.category || '', b.category || '') || cmp(a.name, b.name));
  if (words.length) {
    const n = shownRows('hledani');
    let key = null;
    const rows = list.slice(0, n).map((i) => {
      const head = catKey(i) !== key ? `<tr class="cat"><td colspan="7">${esc(i.category || 'Bez kategorie')} <span class="muted">${KIND[i.kind] || ''}</span></td></tr>` : '';
      key = catKey(i);
      return head + itemRow(i);
    }).join('');
    box.innerHTML = list.length
      ? `<p class="muted">${list.length === 1 ? 'Nalezena' : list.length < 5 ? 'Nalezeny' : 'Nalezeno'} ${polozek(list.length)}</p>${itemsTableHtml(rows)}${moreRows('hledani', n, list.length)}`
      : `<p class="muted">Nic nenalezeno${S.itemKind ? ` v druhu ${KIND[S.itemKind]}` : ''}.</p>`;
    return;
  }
  const groups = new Map();
  for (const i of list) { const k = catKey(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  S.catGroups = groups;
  S.catOpen = S.catOpen || {};
  let kind = null;
  box.innerHTML = [...groups].map(([key, items]) => {
    const head = !S.itemKind && items[0].kind !== kind ? `<h3 class="kind-h">${KIND[items[0].kind] || 'Ostatní'}</h3>` : '';
    kind = items[0].kind;
    const open = S.catOpen[key] ?? S.items.length <= OPEN_LIMIT;
    const prices = items.map((i) => toNum(i.final_price)).filter((p) => p > 0);
    const lo = Math.min(...prices), hi = Math.max(...prices);
    return `${head}<details class="cat-box" data-cat="${esc(key)}" ${open ? 'open' : ''}>
      <summary><b>${esc(items[0].category || 'Bez kategorie')}</b> <span class="muted">${polozek(items.length)}${prices.length ? `, ${lo === hi ? kc(lo) : `${kc(lo)} až ${kc(hi)}`}` : ''}</span></summary>
      <div class="cat-body">${open ? catBody(key, items) : ''}</div></details>`;
  }).join('') || '<p class="muted">V tomto druhu nemáte žádné položky.</p>';
}

// Kategorie se vykreslí až při prvním otevření. Událost toggle nebublá, proto se zachytává.
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!d.matches || !d.matches('details.cat-box')) return;
  const key = d.dataset.cat;
  S.catOpen[key] = d.open;
  const body = $('.cat-body', d);
  if (d.open && !body.innerHTML && S.catGroups.has(key)) body.innerHTML = catBody(key, S.catGroups.get(key));
}, true);

// ---------- Sady položek pod zkratkou ----------
const nf4 = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 4 });
// m² a m2 nebo bm a m je pro porovnání stejná jednotka.
const unitKey = (u) => fold(u).replace(/\s|\./g, '').replace('²', '2').replace('³', '3').replace(/^bm$/, 'm').replace(/^hod$/, 'h');

function renderKitsPanel() {
  const sub = (location.hash.slice(1) || '').split('/')[3];
  if (sub) return openKit(decodeURIComponent(sub));
  S.kit = null;
  const missing = (k) => k.rows.filter((r) => r.missing).length;
  $('#cenikPanel').innerHTML = `
    <section class="section">
      <div class="section-head"><h2>Vaše sady</h2><a class="btn ${S.kits.length ? '' : 'primary'}" href="#/cenik/sady/nova">Nová sada</a></div>
      <p class="muted">Sada je vaše uložená kombinace položek pod zkratkou. V nabídce napíšete třeba „plot1 25“ a Krafto doplní všechny položky ve správném množství.</p>
      ${S.kits.length ? `<ul class="list plain">${S.kits.map((k) => `<li class="row kit-li"><span><b class="kit-code">${esc(k.code)}</b> ${esc(k.name)}
          <span class="muted">na ${esc(k.unit)}, ${polozek(k.rows.length)}</span>
          ${missing(k) ? `<br><span class="err small">${missing(k) === 1 ? '1 položka už v ceníku není' : `${missing(k)} položek už v ceníku není`}, sadu upravte.</span>` : ''}</span>
        <span class="row"><a class="btn" href="#/cenik/sady/${esc(k.id)}">Upravit</a><button type="button" class="quiet" data-act="delKit" data-id="${esc(k.id)}">Smazat</button></span></li>`).join('')}</ul>`
        : '<p class="muted">Zatím nemáte žádnou sadu.</p>'}
    </section>
    <section class="section">
      <h2>Doporučené sady pro váš obor</h2>
      ${!S.kitTrade ? `<p class="muted">${may('settings') ? 'Vyberte si obor v <a href="#/nastaveni">Nastavení</a> a ukážeme vám, jak můžou sady vypadat.' : 'Majitel účtu zatím nevybral obor.'}</p>`
        : !S.kitTips.length ? '<p class="muted">Všechny doporučené sady už máte uložené.</p>'
          : `<p class="muted">Návrhy pro obor ${esc(S.kitTrade)}. Klikněte na Použít, vyberte svoje položky, upravte množství a uložte.</p>
          <ul class="list plain">${S.kitTips.map((k) => `<li class="row kit-li"><span><b class="kit-code">${esc(k.code)}</b> ${esc(k.name)} <span class="muted">na ${esc(k.unit)}</span>
            <br><span class="small">${k.rows.map((r) => esc(r.name)).join(', ')}</span><br><span class="muted small">${esc(k.explain)}</span></span>
            <a class="btn" href="#/cenik/sady/navrh-${esc(k.code)}">Použít</a></li>`).join('')}</ul>`}
    </section>`;
}

// Položka z ceníku pro řádek doporučené sady: přesný název ze šablony, jinak jediná shoda se stejnou jednotkou.
// Když je možností víc (třeba 15 panelů), vybere řemeslník sám.
function tipMatch(r) {
  const exact = S.items.find((i) => fold(i.name) === fold(r.name) && unitKey(i.unit) === unitKey(r.unit));
  if (exact) return exact;
  for (const m of r.match) {
    const words = searchWords(m);
    const hits = S.items.filter((i) => { const t = fold(i.name); return words.every((w) => t.includes(w)); });
    if (hits.length) return hits.length === 1 && unitKey(hits[0].unit) === unitKey(r.unit) ? hits[0] : null;
  }
  return null;
}

function openKit(id) {
  const num = (n) => (n ? nf4.format(n) : '');
  const row = (item, r, extra) => ({ item, per: num(r.per_unit), fixed: num(r.fixed), up: !!r.round_up, q: '', ...extra });
  if (id === 'nova') S.kit = { id: '', code: '', name: '', unit: '', note: '', rows: [] };
  else if (id.startsWith('navrh-')) {
    const t = S.kitTips.find((k) => `navrh-${k.code}` === id);
    if (!t) { location.replace('#/cenik/sady'); return; }
    S.kit = { id: '', code: t.code, name: t.name, unit: t.unit, note: '', explain: t.explain,
      rows: t.rows.map((r) => row(tipMatch(r), r, { want: r.name, wantUnit: r.unit, q: r.match[r.match.length - 1] })) };
  } else {
    const k = S.kits.find((x) => x.id === id);
    if (!k) { location.replace('#/cenik/sady'); return; }
    S.kit = { id: k.id, code: k.code, name: k.name, unit: k.unit, note: k.note,
      rows: k.rows.map((r) => row(S.items.find((i) => i.id === r.item_id) || null, r, { want: r.item_name, wantUnit: r.item_unit, q: '' })) };
  }
  S.kit.amount = '10';
  const k = S.kit;
  $('#cenikPanel').innerHTML = `
    <form class="section" data-form="kit" novalidate autocomplete="off">
      <p><a href="#/cenik/sady">← Sady</a></p>
      <h2>${k.id ? `Sada ${esc(k.code)}` : 'Nová sada'}</h2>
      ${k.explain ? `<p class="plan-note">${esc(k.explain)} Je to jen doporučení, množství si upravte podle sebe.</p>` : ''}
      <div class="grid">
        <label>Zkratka<input data-kit="code" value="${esc(k.code)}" maxlength="20" placeholder="např. plot1" autocapitalize="none" spellcheck="false"></label>
        <label>Jednotka<input data-kit="unit" value="${esc(k.unit)}" maxlength="20" list="kitUnits" placeholder="např. bm"></label>
        <label class="wide">Název<input data-kit="name" value="${esc(k.name)}" maxlength="200" placeholder="např. Panelový plot 1,53 m antracit"></label>
        <label class="wide">Poznámka (nepovinné, zákazník ji neuvidí)<input data-kit="note" value="${esc(k.note)}" maxlength="1000"></label>
      </div>
      <datalist id="kitUnits">${['bm', 'm', 'm²', 'm³', 'ks', 'hod'].map((u) => `<option value="${u}">`).join('')}</datalist>
      <h3>Položky v sadě</h3>
      <div id="kitRows"></div>
      <div class="picker">
        <input id="kitq" placeholder="${S.items.length ? 'Hledat v ceníku a přidat do sady…' : 'Ceník je prázdný, nejdřív do něj přidejte položky'}" aria-label="Hledat v ceníku a přidat do sady">
        <div class="picker-results" id="kitres" hidden></div>
      </div>
      <h3>Náhled</h3>
      <label class="kit-try">Vyzkoušet pro <input id="kitAmount" value="10" inputmode="decimal"> <span id="kitUnitLbl">${esc(k.unit)}</span></label>
      <div id="kitPreview" aria-live="polite"></div>
      <p class="err" id="formErr" role="alert"></p>
      <div class="row"><button type="submit" class="primary">Uložit sadu</button><a class="btn quiet" href="#/cenik/sady">Zrušit</a></div>
    </form>`;
  renderKitRows();
}

function renderKitRows() {
  const k = S.kit;
  $('#kitRows').innerHTML = k.rows.length ? k.rows.map((r, i) => `<div class="kit-row ${r.item ? '' : 'todo'}" data-kr="${i}">
      <div class="kit-item">${r.item ? `<b>${esc(r.item.name)}</b> <span class="muted">${kc(r.item.final_price)}/${esc(r.item.unit)}</span>
          ${r.wantUnit && unitKey(r.wantUnit) !== unitKey(r.item.unit) ? `<br><span class="err small">Množství je počítané na ${esc(r.wantUnit)}, vaše položka má jednotku ${esc(r.item.unit)}. Upravte ho.</span>` : ''}`
        : `<span class="err"><b>${esc(r.want)}</b>: vyberte položku z ceníku</span>`}
        ${r.item && !r.edit ? `<button type="button" class="quiet small" data-act="kitChange" data-i="${i}">Změnit</button>`
          : `<div class="picker"><input data-kq="${i}" value="${esc(r.q)}" placeholder="Hledat v ceníku…" aria-label="Vybrat položku místo ${esc(r.want || '')}"><div class="picker-results" hidden></div></div>`}</div>
      <label><span class="kit-lbl">Na 1 <span data-unit>${esc(k.unit || 'jednotku')}</span></span><input data-kf="per" value="${esc(r.per)}" inputmode="decimal" placeholder="0"></label>
      <label>Navíc jednou<input data-kf="fixed" value="${esc(r.fixed)}" inputmode="decimal" placeholder="0"></label>
      <label class="check"><input type="checkbox" data-kf="up" ${r.up ? 'checked' : ''}> Zaokrouhlit nahoru na celé</label>
      <button type="button" class="quiet icon" data-act="kitDelRow" data-i="${i}" aria-label="Odebrat ze sady">×</button>
    </div>`).join('') : '<p class="muted">Zatím prázdná. Vyhledejte položku z ceníku a přidejte ji.</p>';
  scheduleKitPreview();
}

const searchItems = (q, n = 12) => {
  const words = searchWords(q);
  return words.length ? S.items.filter((i) => { const t = fold(`${i.name} ${i.category}`); return words.every((w) => t.includes(w)); }).slice(0, n) : [];
};

function kitHits(input, box, act, idx = '') {
  if (!input.value.trim()) { box.hidden = true; return; }
  const hits = searchItems(input.value, 30);
  box.innerHTML = hits.length ? hits.map((i) => `<button type="button" data-act="${act}" data-id="${esc(i.id)}" data-i="${idx}"><span>${esc(i.name)}<br><span class="muted small">${esc(i.category)}</span></span><span class="p">${kc(i.final_price)}/${esc(i.unit)}</span></button>`).join('')
    : '<p class="pad muted">V ceníku nic takového není.</p>';
  box.hidden = false;
}

const kitRowsPayload = () => S.kit.rows.filter((r) => r.item).map((r) => ({ item_id: r.item.id, per_unit: toNum(r.per), fixed: toNum(r.fixed), round_up: r.up }));

// Náhled počítá server stejným kódem jako při použití v nabídce.
function scheduleKitPreview() { clearTimeout(S.kitTimer); S.kitTimer = setTimeout(kitPreview, 350); }
async function kitPreview() {
  const k = S.kit, box = $('#kitPreview');
  if (!k || !box) return;
  const rows = kitRowsPayload().filter((r) => r.per_unit || r.fixed);
  const amount = toNum(k.amount);
  if (!rows.length || !(amount > 0)) { box.innerHTML = '<p class="muted">Přidejte položky a množství, tady uvidíte výsledek.</p>'; return; }
  const seq = S.kitSeq = (S.kitSeq || 0) + 1;
  try {
    const r = await api('POST', '/api/kits/preview', { code: k.code, unit: k.unit, amount, rows });
    if (seq !== S.kitSeq || !$('#kitPreview')) return;
    const sum = r2(r.lines.reduce((a, l) => a + r2(l.qty * l.unit_price), 0));
    $('#kitPreview').innerHTML = `<div class="table-wrap"><table class="kit-prev"><tbody>${r.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="right num">${nf.format(l.qty)} ${esc(l.unit)}</td><td class="right num">${kc(l.qty * l.unit_price)}</td></tr>`).join('')}
      <tr class="sum"><td colspan="2">Celkem bez DPH</td><td class="right num">${kc(sum)}</td></tr></tbody></table></div>`;
  } catch (e) { if (seq === S.kitSeq && $('#kitPreview')) $('#kitPreview').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

async function submitKit(form) {
  const k = S.kit, err = $('#formErr', form);
  const todo = k.rows.filter((r) => !r.item);
  if (todo.length) { err.textContent = `Vyberte položku z ceníku, nebo řádek odeberte: ${todo.map((r) => r.want).join(', ')}.`; return; }
  err.textContent = '';
  const btn = $('button[type=submit]', form);
  busy(btn, true, 'Ukládám…');
  try {
    const body = { code: k.code, name: k.name, unit: k.unit, note: k.note, rows: kitRowsPayload() };
    if (k.id) await api('PUT', `/api/kits/${encodeURIComponent(k.id)}`, body); else await api('POST', '/api/kits', body);
    toastOk(`Sada uložena. V nabídce napište třeba „${k.code.trim().toLowerCase()} 25“.`);
    location.hash = '#/cenik/sady';
  } catch (e) { err.textContent = e.message; busy(btn, false); }
}

// V nabídce: „plot1“, „plot1 25“ nebo „plot1 25,5 bm“. Vrací sady odpovídající začátku textu a množství (0 = nezadané).
function kitQuery(q) {
  const m = /^\s*(\S+)(?:\s+(\d[\d\s]*(?:[.,]\d*)?)?\s*(\S*))?\s*$/.exec(fold(q));
  if (!m || !(S.kits || []).length) return { hits: [], amount: 0 };
  const [, code, amount, unit] = m;
  const exact = S.kits.filter((k) => k.code === code && (!unit || unitKey(k.unit).startsWith(unitKey(unit))));
  if (exact.length) return { hits: exact, exact: true, amount: toNum(amount) };
  return { hits: code.length >= 2 && !amount && !unit ? S.kits.filter((k) => k.code.startsWith(code)).slice(0, 5) : [], amount: 0 };
}

async function useKit(id) {
  const k = S.kits.find((x) => x.id === id);
  const pick = $('#pickq');
  if (!k || S.kitBusy) return;
  const { amount } = kitQuery(pick.value);
  if (!(amount > 0)) { pick.value = `${k.code} `; pick.focus(); renderPicker(pick.value); return; }
  S.kitBusy = true;
  const quoteId = S.quote.id;
  try {
    const r = await api('POST', `/api/kits/${encodeURIComponent(id)}/expand`, { amount });
    if (!S.quote || S.quote.id !== quoteId) return;
    S.quote.lines.push(...r.lines.map(({ item_id, kind, name, unit, qty, unit_price }) => ({ item_id, kind, name, unit, qty, unit_price })));
    renderLines(); updateTotals();
    if (r.lines.length) scheduleSave();
    pick.value = ''; $('#pickres').hidden = true;
    toast([`Sada ${k.code}: ${r.lines.length === 1 ? 'přidána' : r.lines.length < 5 && r.lines.length ? 'přidány' : 'přidáno'} ${polozek(r.lines.length)}.`, ...r.warnings].join(' '));
  } catch (e) { toast(e.message); } finally { S.kitBusy = false; }
}

async function saveItemRow(tr) {
  const id = tr.dataset.item;
  const item = S.items.find((i) => i.id === id);
  if (!item) return;
  for (const el of $$('[data-f]', tr)) {
    const f = el.dataset.f;
    item[f] = f === 'price' ? toNum(el.value) : f === 'markup' ? (el.value.trim() === '' ? null : toNum(el.value)) : el.value;
  }
  item.final_price = sellPrice(item);
  $('[data-sell]', tr).textContent = kc(item.final_price);
  try { await api('PUT', `/api/items/${id}`, item); } catch (e) { toast(e.message); }
  if (S.setup && S.setup.itemsNoPrice > 0) refreshSetup('cenik');
  const tabs = $('#kindTabs'); if (tabs) tabs.innerHTML = kindTabs();
}

function renderImport() {
  const box = $('#import');
  if (!box) return; // čtení doběhlo, když už je otevřený jiný panel; výsledek čeká v Nahraných cenících
  const res = S.imp.result;
  if (!S.imp.files) S.imp.files = [];
  const srcNames = res ? [...new Set(res.items.map((i) => i.source))] : [];
  const multiSrc = srcNames.length > 1;
  const sameName = (S.sources || []).filter((x) => srcNames.includes(x.name));
  const loose = (S.sources || []).find((x) => x.id === '_none');
  box.innerHTML = `
    <h2>Nahrát ceník</h2>
    <p class="muted">PDF, fotka ceníku nebo CSV (z Excelu přes Uložit jako → CSV). Položky přečte AI, vy je před uložením zkontrolujete.</p>
    <div class="stack">
      <label class="drop" id="importDrop">
        <input type="file" id="importFile" accept=".pdf,image/*,.csv,.txt,.tsv" multiple aria-label="Soubory s ceníkem">
        ${DROP_ICON}
        <span class="drop-title">${S.imp.files.length ? 'Přidat další soubory' : 'Vyberte soubory s ceníkem'}</span>
        <span class="muted">Klikněte sem, nebo soubory přetáhněte. Můžete vybrat víc souborů najednou (PDF, fotky, CSV, každý nejvýš 15 MB).</span>
      </label>
      ${S.imp.files.length ? `<ul class="file-list">${S.imp.files.map((f, k) => `<li><span class="fname">${esc(f.name)}</span> <span class="muted small">${fileSize(f.size)}</span>
        <button type="button" class="quiet" data-act="removeImportFile" data-k="${k}" aria-label="Odebrat ${esc(f.name)}">Odebrat</button></li>`).join('')}</ul>` : ''}
      ${S.imp.files.length === 1 && /\.pdf$/i.test(S.imp.files[0].name) ? `<div class="pages-range">
        <span>Číst jen strany</span>
        <input id="impFrom" inputmode="numeric" placeholder="od" aria-label="Od strany" value="${esc(S.imp.from || '')}">
        <span>až</span>
        <input id="impTo" inputmode="numeric" placeholder="do" aria-label="Do strany" value="${esc(S.imp.to || '')}">
        <span class="muted small">Nepovinné. Najednou jde přečíst 60 stran, každých 20 stran je jeden dotaz na AI.</span>
      </div>` : ''}
      <label>…nebo vložte text ceníku<textarea id="importText" placeholder="Název – jednotka – cena"></textarea></label>
      <div class="row"><button class="primary" data-act="runImport">${S.imp.files.length > 1 ? `Přečíst ${S.imp.files.length} ceníky` : 'Přečíst ceník'}</button></div>
    </div>
    ${res ? `
      <div class="proposal">
        ${res.pages ? `<p class="muted">Přečteny strany ${res.pages.from}–${res.pages.to} z ${res.pages.total}${res.pages.to < res.pages.total ? '. Další strany načtete stejně, jen zadejte jiný rozsah.' : '.'}</p>` : ''}
        ${res.warnings.length ? `<p>Zkontrolujte:</p><ul>${res.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        ${res.items.length ? `<p><b>Nalezeno ${res.items.length} položek.</b> Odškrtněte, co nechcete, a upravte případné chyby. Uložit můžete kdykoli tlačítkem dole na obrazovce.</p>
          <div class="row"><button type="button" class="quiet" data-act="impAll" data-on="1">Vybrat vše</button><button type="button" class="quiet" data-act="impAll" data-on="0">Zrušit výběr</button></div>
          <div class="table-wrap"><table class="imp"><thead><tr><th></th><th>Kategorie</th><th>Název</th><th>Jedn.</th><th>Druh</th><th class="right">Cena bez DPH</th></tr></thead><tbody>
          ${res.items.map((i, k) => `${multiSrc && (k === 0 || res.items[k - 1].source !== i.source) ? `<tr class="cat src"><td colspan="6">${esc(i.source)}</td></tr>` : ''}<tr data-imp="${k}">
            <td class="chk"><input type="checkbox" data-impf="checked" ${i.checked ? 'checked' : ''} aria-label="Uložit položku"></td>
            <td class="cat"><input data-impf="category" value="${esc(i.category)}" placeholder="Kategorie" aria-label="Kategorie"></td>
            <td class="name"><input data-impf="name" value="${esc(i.name)}" placeholder="Název" aria-label="Název"></td>
            <td class="unit"><input data-impf="unit" value="${esc(i.unit)}" placeholder="Jedn." aria-label="Jednotka"></td>
            <td class="kind"><select data-impf="kind" aria-label="Druh">${Object.entries(KIND).map(([kk, v]) => `<option value="${kk}" ${i.kind === kk ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
            <td class="price"><input data-impf="price" value="${esc(nf.format(i.price))}" inputmode="decimal" placeholder="Cena" aria-label="Cena bez DPH"></td>
          </tr>`).join('')}</tbody></table></div>
          <div class="imp-save"><span id="impCount">${impCountText()}</span>
            ${may('pricesDelete') && !multiSrc && (S.sources || []).length ? `<label class="imp-replace">Nahradit dřívější ceník<select id="impReplace"><option value="">Ne, přidat jako nový</option>
              ${S.sources.map((x) => `<option value="${esc(x.id)}" ${x.name === srcNames[0] ? 'selected' : ''}>${esc(x.name)} (${x.items} pol.)</option>`).join('')}</select></label>` : ''}
            ${may('pricesDelete') && multiSrc && sameName.length ? `<label class="check imp-check"><input type="checkbox" id="impReplaceSame" checked> Nahradit dřívější verze se stejným názvem souboru (${sameName.length})</label>` : ''}
            ${multiSrc && loose ? `<label class="check imp-check"><input type="checkbox" id="impDelLoose"> Smazat položky bez souboru (${loose.items})</label>` : ''}
            <div class="row"><button class="quiet" data-act="clearImport">Zahodit</button><button class="primary" data-act="saveImport">Uložit vybrané do ceníku</button></div></div>`
          : '<p class="muted">V dokumentu jsem nenašel žádné položky s cenou.</p>'}
      </div>` : ''}`;
}

const fileSize = (b) => (b >= 1048576 ? `${nf.format(Math.round(b / 104857.6) / 10)} MB` : `${Math.max(1, Math.round(b / 1024))} kB`);

// Překreslí import a zachová rozepsaný text ceníku.
function renderImportKeepText() {
  const t = $('#importText') ? $('#importText').value : '';
  renderImport();
  if ($('#importText')) $('#importText').value = t;
}

const DROP_ICON = '<span class="drop-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></span>';

// Výběr jednoho souboru ve formuláři: stejná plocha jako u ceníku, pod ní vybraný soubor s náhledem.
function filePick({ id = '', label, title, hint, accept, saved = '' }) {
  return `<div class="file-pick wide" data-title="${esc(title)}">
    <span class="field-name">${esc(label)}</span>
    <label class="drop slim"><input type="file" name="file" ${id ? `id="${id}"` : ''} accept="${accept}" aria-label="${esc(label)}">
      ${DROP_ICON}<span><span class="drop-title">${esc(title)}</span><span class="muted">${esc(hint)}</span></span></label>
    <div class="picked" aria-live="polite" hidden></div>${saved ? `<p class="muted small">${saved}</p>` : ''}
  </div>`;
}

function showPicked(input) {
  const box = input.closest('.file-pick'), out = $('.picked', box), f = input.files[0];
  // Přetažením jde vložit i soubor, který by výběr nenabídl.
  if (f && !(/^image\//.test(f.type) || (f.type === 'application/pdf' && input.accept.includes('pdf')))) {
    input.value = '';
    toast(input.accept.includes('pdf') ? 'Vyberte fotku nebo PDF.' : 'Vyberte obrázek.');
    return showPicked(input);
  }
  $('.drop-title', box).textContent = f ? 'Vybrat jiný soubor' : box.dataset.title;
  out.hidden = !f;
  out.innerHTML = '';
  if (!f) return;
  out.innerHTML = `${FAJFKA}<span class="fname">${esc(f.name)}</span> <span class="muted small">${fileSize(f.size)}</span><button type="button" class="quiet" data-act="unpick" aria-label="Odebrat ${esc(f.name)}">Odebrat</button>`;
  if (/^image\//.test(f.type)) {
    const img = new Image();
    img.alt = ''; img.onload = () => { URL.revokeObjectURL(img.src); if (input.files[0] === f) $('.fajfka', out).replaceWith(img); };
    img.src = URL.createObjectURL(f);
  }
}

// Zvýraznění plochy při přetahování souboru.
['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => {
  const d = e.target.closest && e.target.closest('.drop');
  if (d) d.classList.add('over');
}));
['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => {
  const d = e.target.closest && e.target.closest('.drop');
  if (d) d.classList.remove('over');
}));

// Import s průběhem: server posílá řádky JSON (start, progress, result/error).
async function importStream(fd, onProgress) {
  let res;
  try { res = await fetch('/api/ai/import-pricelist', { method: 'POST', body: fd, credentials: 'same-origin' }); }
  catch { throw new ApiError(0, 'Nejste připojeni k internetu.'); }
  if (!(res.headers.get('content-type') || '').includes('ndjson')) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { S.me = null; showAuth(); }
    if (!res.ok) throw new ApiError(res.status, data.error || `Chyba ${res.status}`);
    return data;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', result = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.type === 'progress') onProgress(ev.done, ev.total);
      else if (ev.type === 'start') onProgress(0, ev.parts);
      else if (ev.type === 'error') throw new ApiError(ev.status || 500, ev.error);
      else if (ev.type === 'result') result = ev;
    }
    if (done) break;
  }
  if (!result) throw new ApiError(0, 'Spojení se přerušilo. Zkuste to znovu.');
  return result;
}

async function runImport(btn) {
  const files = S.imp.files || [];
  const text = $('#importText').value;
  if (!files.length && !text.trim()) { toast('Vyberte soubor nebo vložte text.'); return; }
  const from = files.length === 1 && $('#impFrom') ? $('#impFrom').value.trim() : '';
  const to = files.length === 1 && $('#impTo') ? $('#impTo').value.trim() : '';
  S.imp.from = from; S.imp.to = to;
  // Každý soubor je samostatný ceník (dá se pak smazat nebo nahradit zvlášť). Čtou se po sobě.
  const jobs = files.map((f) => ({ file: f, source: f.name }));
  if (text.trim()) jobs.push({ text, source: `Vložený text ${new Date().toLocaleDateString('cs-CZ')}` });
  const all = { items: [], warnings: [], pages: null };
  busy(btn, true, 'Čtu ceník…');
  for (let n = 0; n < jobs.length; n++) {
    const job = jobs[n];
    const fd = new FormData();
    if (job.file) fd.append('file', job.file);
    if (job.text) fd.append('text', job.text);
    if (from) fd.append('from', from);
    if (to) fd.append('to', to);
    fd.append('stream', '1');
    const prefix = jobs.length > 1 ? `Soubor ${n + 1} z ${jobs.length}: ` : '';
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${prefix}čtu ceník…`;
    try {
      const r = await importStream(fd, (done, total) => {
        if (total > 1) btn.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${prefix}přečteno ${done} z ${total} částí`;
      });
      refreshMe();
      r.items.forEach((i) => { i.checked = true; i.source = job.source; });
      all.items.push(...r.items);
      all.warnings.push(...r.warnings.map((w) => (jobs.length > 1 ? `${job.source}: ${w}` : w)));
      if (jobs.length === 1) all.pages = r.pages;
    } catch (e) {
      // Jeden nepovedený soubor nezastaví ostatní.
      all.warnings.push(`${job.source}: nepodařilo se přečíst (${e.message})`);
      if (jobs.length === 1) { toast(e.message); busy(btn, false); return; }
      if (e.status === 402 || e.status === 429 || e.status === 503) break;
    }
  }
  S.imp.result = all;
  S.imp.files = [];
  renderImport();
  if (!$('#import')) toast('Ceník je přečtený. Zkontrolujte ho a uložte v Ceníku, v části Nahrané ceníky.');
}

// Lišta s uložením se drží dole na obrazovce, ať jde uložit i uprostřed dlouhého ceníku.
function impCountText() {
  const items = (S.imp.result && S.imp.result.items) || [];
  const n = items.filter((i) => i.checked).length;
  return `Vybráno <b>${n}</b> z ${items.length} položek`;
}

async function saveImport(btn) {
  const chosen = S.imp.result.items.filter((i) => i.checked);
  if (!chosen.length) { toast('Není vybraná žádná položka.'); return; }
  const groups = new Map();
  for (const i of chosen) {
    if (!groups.has(i.source)) groups.set(i.source, []);
    groups.get(i.source).push({ category: i.category, name: i.name, unit: i.unit, kind: i.kind, price: i.price });
  }
  const single = groups.size === 1;
  const replaceOne = single && $('#impReplace') ? $('#impReplace').value : '';
  const replaceSame = !single && $('#impReplaceSame') && $('#impReplaceSame').checked;
  const delLoose = !single && $('#impDelLoose') && $('#impDelLoose').checked;
  if (replaceOne) {
    const old = S.sources.find((x) => x.id === replaceOne);
    if (!confirm(`Nahradit ceník „${old.name}“? Jeho ${old.items} položek se smaže a místo nich se uloží ${chosen.length} nových. Hotové nabídky zůstanou beze změny.`)) return;
  }
  if (delLoose && !confirm('Smazat i položky bez souboru (starší importy a ručně přidané)? Hotové nabídky zůstanou beze změny.')) return;
  busy(btn, true, 'Ukládám…');
  let added = 0, removed = 0;
  try {
    if (delLoose) removed += (await api('DELETE', '/api/items/source/_none')).deleted;
    for (const [source, items] of groups) {
      const same = replaceSame ? (S.sources || []).find((x) => x.name === source && x.id !== '_none') : null;
      const r = await api('POST', '/api/items/bulk', { items, source, replace: single ? replaceOne : same ? same.id : '' });
      added += r.added; removed += r.removed || 0;
    }
    S.imp = { result: null, files: [] };
    toast(removed ? `Uloženo ${added} položek, ${removed} starých smazáno.` : `Uloženo ${added} položek do ceníku${single ? '' : ` z ${groups.size} souborů`}.`);
    await gotoItems();
  } catch (e) {
    toast(added ? `Část ceníků se uložila (${added} položek), zbytek ne: ${e.message}` : e.message);
    busy(btn, false);
    if (added) await viewItems();
  }
}

// ---------- Firmy ----------
const COMPANY_FIELDS = [
  ['name', 'Název firmy / jméno', 'organization'], ['dic', 'DIČ', ''], ['street', 'Ulice a číslo', 'address-line1'],
  ['city', 'Obec', 'address-level2'], ['zip', 'PSČ', 'postal-code'], ['bank_account', 'Číslo účtu', ''], ['iban', 'IBAN', ''],
  ['phone', 'Telefon', 'tel'], ['email', 'E-mail', 'email'],
];

async function viewCompanies(id) {
  if (!id) S.backTo = null;
  S.companies = (await fresh(api('GET', '/api/companies'))).companies;
  if (id) return companyForm(id === 'nova' ? null : S.companies.find((c) => c.id === id));
  render(`
    <div class="head"><div><h1>Firmy</h1><p class="muted">Dodavatel, který se zobrazí na nabídkách. Můžete jich mít víc, třeba s. r. o. a živnost.</p></div>
      <a class="btn primary" href="#/firmy/nova">Přidat firmu</a></div>
    ${S.companies.length ? `<ul class="list">${S.companies.map((c) => `<li><a class="item" href="#/firmy/${esc(c.id)}">
        <span class="no">${c.ico ? esc(c.ico) : 'bez IČO'}</span><span class="who">${esc(c.name)}</span>
        <span class="sum">${c.is_default ? 'výchozí' : ''}</span>
        <span class="meta">${c.vat_payer ? 'Plátce DPH' : 'Neplátce DPH'}${c.city ? ', ' + esc(c.city) : ''}</span></a></li>`).join('')}</ul>`
      : `<div class="section empty"><h2>Zatím žádná firma</h2><p>Stačí zadat IČO, zbytek se načte z registru ARES.</p><a class="btn primary" href="#/firmy/nova">Přidat firmu</a></div>`}
  `);
}

function companyForm(c) {
  // První firma: co víme z registrace, se nepíše znovu.
  const acc = S.me.tenant.name || '';
  c = c || { vat_payer: 0, is_default: S.companies.length ? 0 : 1, ...(S.companies.length ? {} : { name: acc.includes('@') ? '' : acc, email: S.me.user.email }) };
  render(`
    <div class="head"><div><p class="muted">${S.backTo && S.backTo.team ? '<a href="#/tym">Zpět na Tým</a>' : S.backTo ? `<a href="#/nabidka/${esc(S.backTo.id)}" data-act="backToDoc">Zpět na nabídku ${esc(S.backTo.number)}</a>` : '<a href="#/firmy">Firmy</a>'}</p><h1>${c.id ? esc(c.name) : 'Nová firma'}</h1></div></div>
    <form class="section" data-form="company" data-id="${esc(c.id || '')}">
      <div class="grid">
        <label>IČO<input name="ico" value="${esc(c.ico)}" inputmode="numeric" maxlength="8" autocomplete="off"></label>
        <div class="row" style="align-self:end"><button type="button" data-act="ares">Načíst z ARES</button></div>
        ${COMPANY_FIELDS.map(([k, l, ac]) => `<label${k === 'name' ? ' class="wide"' : ''}>${l}<input name="${k}" value="${esc(c[k])}" ${ac ? `autocomplete="${ac}"` : ''} ${k === 'name' ? 'required' : ''}></label>`).join('')}
        <label class="check"><input type="checkbox" name="vat_payer" ${c.vat_payer ? 'checked' : ''}> Plátce DPH</label>
        <label class="check"><input type="checkbox" name="is_default" ${c.is_default ? 'checked' : ''}> Výchozí na nových nabídkách</label>
      </div>
      <p class="err" id="formErr" role="alert"></p>
      <div class="row"><button class="primary" type="submit">Uložit firmu</button>${c.id ? '<button type="button" class="quiet" data-act="delCompany">Smazat firmu</button>' : ''}</div>
    </form>`);
}

async function aresLookup(btn) {
  const form = btn.closest('form');
  const ico = form.ico.value.replace(/\D/g, '');
  busy(btn, true, 'Hledám…');
  try {
    const d = await api('GET', `/api/ares/${ico}`);
    for (const k of ['name', 'dic', 'street', 'city', 'zip']) if (d[k]) form[k].value = d[k];
    if (d.dic) form.vat_payer.checked = true;
    toastOk('Údaje načteny z ARES. Plátcovství DPH a účet zkontrolujte.');
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

async function submitCompany(form) {
  const data = Object.fromEntries(new FormData(form));
  data.vat_payer = form.vat_payer.checked;
  data.is_default = form.is_default.checked;
  const id = form.dataset.id;
  const btn = $('button[type=submit]', form);
  busy(btn, true, 'Ukládám…');
  try {
    if (id) await api('PUT', `/api/companies/${id}`, data); else await api('POST', '/api/companies', data);
    toastOk('Firma uložena.');
    // Kdo přišel doplnit DIČ nebo účet z dokladu, vrátí se rovnou na něj.
    if (S.backTo && S.backTo.team) { S.openInvite = true; location.hash = '#/tym'; return; }
    if (S.backTo) { const b = S.backTo; S.openDoc = b; location.hash = `#/nabidka/${b.id}`; return; }
    await goNextSetup('#/firmy');
  } catch (e) { $('#formErr').textContent = e.message; busy(btn, false); }
}

// ---------- Tým ----------
const KOLEGA_CAN = 'Dělá nabídky, faktury, platby a výdaje u firem, které mu vyberete, a upravuje ceník.';
const KOLEGA_CANNOT = 'Nemění údaje firem ani bankovní účet, nastavení a předplatné, nezve další lidi a nemůže stáhnout ani smazat celý účet.';
const firmsTxt = (x) => {
  if (x.all_companies) return 'všechny firmy';
  const names = S.companies.filter((c) => x.companies.includes(c.id)).map((c) => esc(c.name));
  return names.length ? names.join(', ') : '<b>zatím žádná firma, nic neuvidí</b>';
};

async function viewTeam() {
  const [t, c, me] = await fresh(Promise.all([api('GET', '/api/team'), api('GET', '/api/companies'), api('GET', '/api/me')]));
  S.team = t; S.companies = c.companies; S.me = me;
  renderTeam();
  // Návrat po přidání první firmy: pokračuje se rovnou pozvánkou.
  if (S.openInvite) { S.openInvite = false; if ($('[data-act=teamInvite]')) openInvite(); }
}

function renderTeam() {
  const t = S.team, on = t.seats.max > 1, free = t.seats.max - t.seats.used, others = t.members.length - 1;
  const ai = t.ai, top = Math.max(1, ...ai.people.map((p) => p.month));
  render(`
    <div class="head"><div><h1>Tým</h1><p class="muted">${on ? `Obsazeno ${t.seats.used} z ${t.seats.max} míst${t.invites.some((i) => !i.expired) ? ' i s čekajícími pozvánkami' : ''}.` : 'Kolegy můžete zvát v tarifu Tým.'}</p></div>
      ${on && free > 0 ? '<button type="button" class="primary" data-act="teamInvite">Pozvat kolegu</button>' : ''}</div>
    ${on ? '' : `<div class="plan-note"><p><b>Účet teď nemá tarif Tým.</b> ${others ? 'Kolegové se do něj nedostanou, jejich nabídky a faktury ale zůstaly. Po objednání tarifu se zase přihlásí.' : ''} <a href="#/predplatne">Vybrat tarif Tým</a></p></div>`}
    ${on && free <= 0 ? `<div class="plan-note"><p><b>Tým je plný.</b> Pro dalšího kolegu nejdřív někoho odeberte nebo odvolejte pozvánku.</p></div>` : ''}
    <div id="teamForm"></div>
    <section class="section"><h2>Lidé v účtu</h2>
      <ul class="list plain people">${t.members.map((m) => `<li>
        <div><b>${esc(m.name || m.email)}</b> <span class="status ${m.role === 'owner' ? 'prijata' : 'koncept'}">${esc(m.roleName)}</span>${m.me ? ' <span class="muted">to jste vy</span>' : ''}
          <br><span class="muted small">${m.name ? `${esc(m.email)}, ` : ''}${m.role === 'owner' ? 'má přístup ke všemu' : `přístup: ${firmsTxt(m)}`}${m.me ? '' : `, poslední přihlášení ${verWhen(m.last_login || m.created)}`}</span></div>
        ${m.role === 'owner' ? '' : `<div class="row">${S.companies.length ? `<button type="button" data-act="teamAccess" data-id="${esc(m.id)}">Změnit firmy</button>` : ''}<button type="button" class="quiet" data-act="teamRemove" data-id="${esc(m.id)}">Odebrat</button></div>`}</li>`).join('')}</ul>
    </section>
    ${t.invites.length ? `<section class="section"><h2>Čekající pozvánky</h2>
      <ul class="list plain people">${t.invites.map((i) => `<li>
        <div><b>${esc(i.email)}</b> <span class="status ${i.expired ? 'zamitnuta' : 'odeslana'}">${i.expired ? 'Propadlá' : 'Čeká na přijetí'}</span>
          <br><span class="muted small">přístup: ${firmsTxt(i)}, odkaz ${i.expired ? 'přestal platit' : 'platí do'} ${verWhen(i.expires)}</span></div>
        <div class="row">${on ? `<button type="button" data-act="inviteResend" data-id="${esc(i.id)}">Poslat znovu</button>` : ''}<button type="button" class="quiet" data-act="inviteRevoke" data-id="${esc(i.id)}">${i.expired ? 'Smazat' : 'Odvolat'}</button></div></li>`).join('')}</ul></section>` : ''}
    ${ai.people.length ? `<section class="section"><h2>Kdo kolik používá AI</h2>
      <p class="muted">Tenhle měsíc ${ai.period === 'month' ? `${ai.used} z ${ai.limit} dotazů` : pocet(ai.used, 'dotaz', 'dotazy', 'dotazů')}. Limit je společný pro celý účet.</p>
      <ul class="list plain ai-people">${ai.people.map((p) => `<li><span>${esc(p.name)}${p.gone ? ' <span class="muted small">už není v týmu</span>' : ''}</span>
        <b class="num">${p.month}</b><div class="meter" aria-hidden="true"><i style="width:${Math.round(p.month / top * 100)}%"></i></div><span class="muted small">minulý měsíc ${p.last}</span></li>`).join('')}</ul></section>` : ''}
    <section class="section"><h2>Co kolega smí</h2><p>${KOLEGA_CAN}</p><p>${KOLEGA_CANNOT}</p>
      <p class="muted small">Ceník a číslování faktur jsou společné pro celý účet. Smazat nabídku může kolega jen svou, dokud ji nikdo nedostal.</p></section>`);
}

// Výběr firem pro pozvánku i pro změnu přístupu. S jednou firmou není z čeho vybírat.
function firmsFields(x) {
  if (S.companies.length < 2) return '';
  const all = x ? x.all_companies : false, has = new Set(x ? x.companies : []);
  return `<fieldset class="firms"><legend>Ke kterým firmám bude mít přístup</legend>
    ${S.companies.map((c) => `<label class="check"><input type="checkbox" name="company" value="${esc(c.id)}" ${all || has.has(c.id) ? 'checked' : ''} ${all ? 'disabled' : ''}> ${esc(c.name)}</label>`).join('')}
    <label class="check"><input type="checkbox" name="all" data-allfirms ${all ? 'checked' : ''}> Všechny, i ty, které přidám později</label></fieldset>`;
}
const readFirms = (f) => {
  if (!f.elements.all) return { companies: S.companies.map((c) => c.id) };
  return f.elements.all.checked ? { all_companies: true } : { companies: $$('[name=company]:checked', f).map((x) => x.value) };
};

function openInvite() {
  if (!S.companies.length) {
    $('#teamForm').innerHTML = `<section class="section"><h2>Pozvat kolegu</h2>
      <p>V účtu zatím není žádná firma. Kolega dostane přístup ke konkrétním firmám, proto nejdřív přidejte tu první.</p>
      <div class="row"><a class="btn primary" href="#/firmy/nova" data-act="teamCompany">Přidat první firmu</a><button type="button" class="quiet" data-act="teamClose">Zrušit</button></div></section>`;
    return;
  }
  $('#teamForm').innerHTML = `<form class="section" data-form="teamInvite" novalidate>
    <h2>Pozvat kolegu</h2>
    <p class="muted">Pošleme mu odkaz, na kterém si nastaví jméno a heslo. Odkaz platí 48 hodin.</p>
    <div class="grid"><label>E-mail kolegy<input name="email" type="email" inputmode="email" autocomplete="off" required></label></div>
    ${firmsFields(null)}
    <div class="zero-note"><p><b>Kolega uvidí vaše nákupní ceny a přirážky.</b> Jsou v ceníku, který bude používat, a zatím je nejde skrýt. Zvěte jen lidi, kterým je můžete ukázat.</p>
      <label class="check"><input type="checkbox" name="costs_ok"> Rozumím, nákupní ceny a přirážky uvidí</label></div>
    <p class="err" id="teamErr" role="alert"></p>
    <div class="row"><button class="primary" type="submit">Poslat pozvánku</button><button type="button" class="quiet" data-act="teamClose">Zrušit</button></div>
  </form>`;
  $('#teamForm').scrollIntoView({ block: 'nearest' });
  $('#teamForm [name=email]').focus();
}

function openAccess(id) {
  const m = S.team.members.find((x) => x.id === id);
  if (!m) return;
  $('#teamForm').innerHTML = `<form class="section" data-form="teamAccess" data-id="${esc(id)}" novalidate>
    <h2>Přístup: ${esc(m.name || m.email)}</h2>
    ${firmsFields(m) || `<p>V účtu je jediná firma, ${esc(S.companies[0].name)}. Uložením k ní dostane přístup.</p>`}
    <p class="muted small">Změna platí hned. Nabídky u firem, které odškrtnete, kolega přestane vidět.</p>
    <p class="err" id="teamErr" role="alert"></p>
    <div class="row"><button class="primary" type="submit">Uložit</button><button type="button" class="quiet" data-act="teamClose">Zrušit</button></div>
  </form>`;
  $('#teamForm').scrollIntoView({ block: 'center' });
}

async function submitTeam(f) {
  const btn = $('button[type=submit]', f), inv = f.dataset.form === 'teamInvite';
  $('#teamErr').textContent = '';
  busy(btn, true, inv ? 'Posílám…' : 'Ukládám…');
  try {
    if (inv) {
      const r = await api('POST', '/api/team/invites', { email: f.elements.email.value.trim(), costs_ok: f.elements.costs_ok.checked, ...readFirms(f) });
      toastOk(`Pozvánka odešla na ${r.invite.email}.`);
    } else {
      await api('PUT', `/api/team/members/${encodeURIComponent(f.dataset.id)}`, readFirms(f));
      toastOk('Přístup změněný.');
    }
    await viewTeam();
  } catch (e) { if (!(e instanceof Stale)) { const el = $('#teamErr'); if (el) el.textContent = e.message; busy(btn, false); } }
}

// Pozvaný člověk otevřel odkaz z e-mailu. Účet vznikne, až když si nastaví jméno a heslo.
async function showInvite(token) {
  authShell('<p class="muted">Otevírám pozvánku…</p>');
  let i;
  try { i = await fresh(api('POST', '/api/auth/invite', { token })); } catch (e) {
    if (e instanceof Stale) return;
    authShell(`<h2>Pozvánku nejde použít</h2><p>${esc(e.message)}</p><a class="btn${e.code === 'used' ? ' primary' : ''}" href="#/prihlaseni">Přihlásit se</a>`);
    return;
  }
  authShell(`<h2>Pozvánka do týmu</h2>
    <p><b>${esc(i.inviter)}</b> vás zve do účtu <b>${esc(i.account)}</b>. Budete v něm společně dělat cenové nabídky a faktury.</p>
    <form data-form="inviteAccept" novalidate>
      <input type="hidden" name="token" value="${esc(token)}">
      <label>E-mail<input name="email" type="email" value="${esc(i.email)}" autocomplete="username" readonly></label>
      <label>Vaše jméno<input name="name" autocomplete="name" required></label>
      <label>Nové heslo<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
      <p class="muted small">Heslo aspoň 10 znaků. Příště se přihlásíte tímto e-mailem a heslem. Kolegové uvidí vaše jméno u nabídek, které uděláte. Jak zacházíme s vašimi údaji, popisuje <a href="/soukromi" target="_blank" rel="noopener">ochrana osobních údajů</a>.</p>
      <p class="err" id="authErr" role="alert"></p>
      <button class="primary" type="submit">Přijmout a pokračovat</button>
    </form>`);
  $('[name=name]', $('#app')).focus();
}

async function submitInviteAccept(f) {
  const btn = $('button[type=submit]', f), { token, name, password } = Object.fromEntries(new FormData(f));
  busy(btn, true, 'Zakládám přístup…');
  try {
    await api('POST', '/api/auth/invite/accept', { token, name, password });
    forget();
    // Použitý odkaz nemá zůstat v historii prohlížeče.
    history.replaceState(null, '', '/app#/nabidky');
    await router();
    toastOk('Vítejte v týmu.');
  } catch (e) { $('#authErr').textContent = e.message; busy(btn, false); }
}

function showTeamOff(msg) {
  authShell(`<h2>Přístup je pozastavený</h2><p>${esc(msg)}</p><p class="muted">Vaše nabídky v účtu zůstaly. Jakmile bude tarif znovu aktivní, dostanete se k nim.</p>
    <div class="row"><button type="button" class="primary" data-act="reload">Zkusit znovu</button><button type="button" class="quiet" data-act="logout">Odhlásit se</button></div>`);
}

const loginSection = () => `<section class="section">
      <h2>Přihlášení</h2>
      <p>Na tomto zařízení jste přihlášeni jako <b>${esc(S.me.user.email)}</b>${S.me.tenant.name && S.me.tenant.name !== S.me.user.email ? ` (${esc(S.me.tenant.name)})` : ''}. Nabídky, ceník a firmy patří k účtu, ne k zařízení: na jiném zařízení je uvidíte po přihlášení stejným e-mailem.</p>
      <div class="verify-box" data-in="set">${verifyBox('set')}</div>
      <div class="row">${isMobile() || isStandalone() ? '' : '<button data-act="phoneQr">Přihlásit telefon QR kódem</button>'}<button class="quiet" data-act="logout">Odhlásit se</button></div>
    </section>
    <section class="section" id="twofa"><h2>Dvoufázové ověření</h2><p class="muted">Načítám…</p></section>
    <section class="section" id="install">${installSection()}</section>`;

// Nastavení, jak ho vidí kolega: jen jeho vlastní přihlášení.
async function viewMyAccess() {
  S.companies = (await fresh(api('GET', '/api/companies'))).companies;
  render(`<div class="head"><div><h1>Nastavení</h1></div></div>
    <section class="section"><h2>Váš přístup</h2>
      <p>V účtu <b>${esc(S.me.tenant.name)}</b> jste jako kolega.</p>
      <p>${S.companies.length ? `${S.companies.length === 1 ? 'Vaše firma' : 'Vaše firmy'}: ${S.companies.map((c) => `<b>${esc(c.name)}</b>`).join(', ')}` : 'Zatím nemáte přístup k žádné firmě, řekněte si o něj majiteli.'}</p>
      <p class="muted">Údaje firem, přirážky a předplatné nastavuje majitel účtu.</p></section>
    ${loginSection()}`);
  renderTwofa();
}

// ---------- Nastavení ----------
function viewSettings() {
  const st = settings();
  render(`
    <div class="head"><div><h1>Nastavení</h1></div></div>
    <form class="section" data-form="settings">
      <h2>Účet a ceny</h2>
      <div class="grid">
        <label>Název účtu<input name="tenantName" value="${esc(S.me.tenant.name)}"></label>
        <label>Obor (šablona)<select name="tradeKey" id="setTrade"><option value="">Bez šablony</option>${(S.trades || []).map((t) => `<option value="${esc(t.id)}" ${st.tradeKey === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label>Obor vlastními slovy<input name="trade" value="${esc(st.trade)}" placeholder="např. ploty a brány"></label>
        <label>Přirážka na práci (%)<input name="markupWork" value="${esc(nf.format(st.markupWork))}" inputmode="decimal"></label>
        <label>Přirážka na materiál (%)<input name="markupMaterial" value="${esc(nf.format(st.markupMaterial))}" inputmode="decimal"></label>
        <label>Přirážka na dopravu (%)<input name="markupTransport" value="${st.markupTransport == null ? '' : esc(nf.format(st.markupTransport))}" inputmode="decimal" placeholder="jako práce (${esc(nf.format(st.markupWork))} %)"></label>
        <label>Přirážka na beton (%)<input name="markupConcrete" value="${st.markupConcrete == null ? '' : esc(nf.format(st.markupConcrete))}" inputmode="decimal" placeholder="jako materiál (${esc(nf.format(st.markupMaterial))} %)"></label>
        <label>Sazba DPH (%)<input name="vatRate" value="${esc(nf.format(st.vatRate))}" inputmode="decimal"></label>
        <label>Platnost nabídky (dní)<input name="quoteValidDays" value="${esc(st.quoteValidDays)}" inputmode="numeric"></label>
        <label>Výchozí záloha<select name="depositType"><option value="none" ${st.depositType === 'none' ? 'selected' : ''}>Bez zálohy</option><option value="percentage" ${st.depositType === 'percentage' ? 'selected' : ''}>Procenta z ceny</option><option value="fixed" ${st.depositType === 'fixed' ? 'selected' : ''}>Pevná částka</option></select></label>
        <label>Výše zálohy (% nebo Kč)<input name="depositValue" value="${esc(nf.format(st.depositValue || 0))}" inputmode="decimal"></label>
        <label class="wide">Výchozí platební podmínky<textarea name="quotePayment" rows="2">${esc(st.quotePayment)}</textarea></label>
        <label class="wide">Výchozí text o víceprácích<textarea name="quoteExtra" rows="2">${esc(st.quoteExtra)}</textarea></label>
        <label>Splatnost faktur (dní)<input name="dueDays" value="${esc(st.dueDays)}" inputmode="numeric"></label>
        <label class="wide">Výchozí poznámka (nepovinné)<textarea name="quoteNote" rows="2">${esc(st.quoteNote)}</textarea></label>
      </div>
      <p class="muted small">Přirážka 0 % znamená, že ceny z ceníku jdou do nabídky beze změny. Přirážku nastavte, když máte v ceníku nákupní ceny od dodavatele. Změna přirážky se projeví u nově přidaných položek, hotové nabídky zůstanou beze změny.</p>
      <p class="muted small">Obor pomáhá AI lépe pochopit vaše zakázky. Šablona oboru navíc AI řekne, na co se u zakázky ptát, a v Ceníku nabídne vzorové položky.</p>
      <h2 class="sub-h">Připomínky nabídek</h2>
      <div class="grid">
        <label>Když zákazník neodpoví<select name="remind">
          <option value="off" ${st.remind === 'customer' || st.remind === 'me' ? '' : 'selected'}>Nic nedělat</option>
          <option value="me" ${st.remind === 'me' ? 'selected' : ''}>Připomenout mně e-mailem</option>
          <option value="customer" ${st.remind === 'customer' ? 'selected' : ''}>Poslat zákazníkovi zdvořilou připomínku</option></select></label>
        <label>Po kolika dnech<input name="remindDays" value="${esc(st.remindDays || 3)}" inputmode="numeric"></label>
      </div>
      <p class="muted small">Připomínka odejde ráno, jen jednou ke každé nabídce, a jen když nabídku zákazník mezitím nepřijal. Zákazníkovi odejde pod vaším jménem s odkazem na nabídku. Když odkaz zrušíte, připomínka mu nepřijde.</p>
      <div class="row"><button class="primary" type="submit">Uložit nastavení</button></div>
    </form>
    ${planSection()}
    ${loginSection()}
    ${setupHidden() ? '<section class="section"><h2>Průvodce prvními kroky</h2><div class="row"><button type="button" data-act="showSetup">Znovu zobrazit</button></div></section>' : ''}
    <section class="section" id="mydata">
      <h2>Vaše data</h2>
      <p>Stáhnete si ZIP s ceníkem a nabídkami pro Excel, s fotkami a se všemi daty účtu.</p>
      <div class="row"><a class="btn" href="/api/account/export" download>Stáhnout moje data</a>
        ${S.me.user.isAdmin || S.me.user.role !== 'owner' ? '' : '<button type="button" class="quiet" data-act="deleteAccount">Smazat účet</button>'}</div>
    </section>`);
  renderTwofa();
}

// Dvoufázové ověření v Nastavení: zapnutí přes QR kód v ověřovací aplikaci, vypnutí heslem a kódem.
async function renderTwofa(setup, recovery) {
  const box = $('#twofa');
  if (!box) return;
  let st;
  try { st = await api('GET', '/api/2fa'); } catch (e) { box.innerHTML = `<h2>Dvoufázové ověření</h2><p class="err">${esc(e.message)}</p>`; return; }
  if (recovery) {
    box.innerHTML = `<h2>Dvoufázové ověření je zapnuté</h2>
      <p><b>Uložte si záložní kódy.</b> Každý jde použít jednou, když nebudete mít telefon. Znovu je už neuvidíte.</p>
      <ul class="codes">${recovery.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>
      <div class="row"><button type="button" data-act="twofaDone">Mám je uložené</button></div>`;
    return;
  }
  if (st.enabled) {
    box.innerHTML = `<h2>Dvoufázové ověření</h2>
      <p>Zapnuto. Při přihlášení zadáte kromě hesla i kód z aplikace. Zbývá ${st.recoveryLeft} záložních kódů.</p>
      <form data-form="twofaOff" class="grid">
        <label>Heslo<input name="password" type="password" autocomplete="current-password" required></label>
        <label>Kód z aplikace<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label>
        <div class="row wide"><button type="submit" class="quiet">Vypnout dvoufázové ověření</button></div>
      </form>`;
    return;
  }
  if (setup) {
    box.innerHTML = `<h2>Zapnout dvoufázové ověření</h2>
      <p>1. V telefonu otevřete ověřovací aplikaci (Google Authenticator, Microsoft Authenticator, 1Password…) a naskenujte QR kód.</p>
      <div class="qr" id="qr" aria-label="QR kód pro ověřovací aplikaci"></div>
      <p class="muted small">Nejde naskenovat? Zadejte klíč ručně: <code>${esc(setup.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
      <form data-form="twofaOn" class="grid">
        <label>2. Opište šestimístný kód z aplikace<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label>
        <div class="row wide"><button type="submit" class="primary">Zapnout</button></div>
      </form>`;
    drawQr(setup.uri);
    return;
  }
  box.innerHTML = `<h2>Dvoufázové ověření</h2>
    <p>Kromě hesla budete při přihlášení zadávat kód z aplikace v telefonu. Ani ukradené heslo pak nikomu nestačí.</p>
    <div class="row"><button type="button" data-act="twofaSetup">Zapnout dvoufázové ověření</button></div>`;
}

async function openDeleteDialog() {
  const tf = await api('GET', '/api/2fa').catch(() => ({ enabled: false }));
  let dlg = $('#delDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'delDlg'; dlg.className = 'dlg'; document.body.appendChild(dlg); }
  const p = S.me.plan;
  dlg.innerHTML = `<form data-form="deleteAccount" method="dialog" novalidate>
    <h2>Smazat účet natrvalo</h2>
    <p>Smaže se ceník, nabídky, faktury, výdaje, firmy i fotky a odkazy na nabídky přestanou zákazníkům fungovat. Nejde to vrátit.</p>
    <p>Faktury, které jste vystavili, musíte podle zákona uchovat. <a href="/api/account/export" download>Nejdřív si stáhněte svoje data</a>.</p>
    ${p.until && !p.expired ? `<p class="err">Máte zaplacený tarif ${esc(p.name)} do ${dateCz(p.until)}${planThen(p) ? `, ${planThen(p)}` : ''}. Smazáním o něj přijdete.</p>` : ''}
    ${inTeam() ? '<p class="err">O přístup přijdou i všichni kolegové v týmu.</p>' : ''}
    <p class="muted small">Ze záloh data zmizí nejpozději do 30 dnů. Uchováme jen faktury za předplatné.</p>
    <label>Vaše heslo<input name="password" type="password" autocomplete="current-password" required></label>
    ${tf.enabled ? '<label>Kód z ověřovací aplikace<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label>' : ''}
    <p class="err" id="delErr" role="alert"></p>
    <div class="row"><button type="button" class="quiet" data-act="closeDel">Zrušit</button><button class="danger" type="submit">Smazat účet</button></div>
  </form>`;
  dlg.showModal();
}

async function submitDelete(f) {
  const btn = $('button[type=submit]', f);
  busy(btn, true, 'Mažu…');
  try {
    await api('POST', '/api/account/delete', Object.fromEntries(new FormData(f)));
    $('#delDlg').close();
    forget();
    location.hash = '#/prihlaseni';
    showAuth('login');
    toast('Účet je smazaný. Potvrzení posíláme e-mailem.');
  } catch (e) { $('#delErr').textContent = e.message; busy(btn, false); }
}

function planSection() {
  const p = S.me.plan;
  if (!p) return '';
  const u = p.usage;
  const ai = p.aiPeriod === 'total' ? u.aiTotal : u.aiMonth;
  const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const box = (label, used, limit, note) => `<div><span class="muted small">${label}</span><b>${used}${limit != null ? ` / ${limit}` : ''}</b>
    ${limit != null ? `<div class="meter"><i style="width:${pct(used, limit)}%"></i></div>` : `<span class="muted small">${note || 'bez omezení'}</span>`}</div>`;
  return `<section class="section">
    <h2>Tarif: ${esc(p.name)}</h2>
    <div class="usage">
      ${box(p.aiPeriod === 'total' ? 'AI dotazy celkem' : 'AI dotazy tento měsíc', ai, p.aiLimit)}
      ${p.aiExtra ? box('AI dotazy navíc', p.aiExtra, null, 'nepropadají') : ''}
      ${box('Vytvořené nabídky', u.quotesCreated, p.quotes)}
      ${box('Firmy', u.companies, p.companies)}
    </div>
    ${p.until ? `<p>Předplaceno do ${dateCz(p.until)}${planThen(p) ? `, ${planThen(p)}` : ''}.</p>` : ''}
    <a class="btn${p.id === 'free' ? ' primary' : ''}" href="#/predplatne">${p.id === 'free' ? 'Vybrat tarif a předplatit' : 'Předplatné a platby'}</a>
  </section>
  <section class="section">
    <h2>Pomoc</h2>
    <p>Když něco nefunguje, mrkněte na <a href="/status" target="_blank" rel="noopener">stav služby</a>, nebo napište na <a href="mailto:kontakt@krafto.cz">kontakt@krafto.cz</a>.</p>
  </section>`;
}

async function submitSettings(form) {
  const btn = $('button[type=submit]', form);
  busy(btn, true, 'Ukládám…');
  // Text podmínek, který si řemeslník nenapsal sám, se mění spolu s výchozí zálohou.
  const st = settings(), f = form.elements;
  if (f.quotePayment.value.trim() === termsFor(st.depositType, st.depositValue)) f.quotePayment.value = termsFor(f.depositType.value, f.depositValue.value);
  try {
    const r = await api('PUT', '/api/settings', Object.fromEntries(new FormData(form)));
    S.me.tenant.settings = r.settings;
    S.me.tenant.name = form.tenantName.value || S.me.tenant.name;
    toastOk('Nastavení uloženo.');
    if (S.setup && !S.setup.settingsSaved) { busy(btn, false); return goNextSetup(null); }
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

// Přihlášený uživatel otevřel odkaz na registraci nebo přihlášení (např. „Vyzkoušet zdarma“ na webu).
function viewSignedIn(view) {
  setTab('');
  render(`<div class="section empty">
    <h1>${view === 'registrace' ? 'Chcete založit nový účet?' : 'Už jste přihlášeni'}</h1>
    <p>Teď jste přihlášeni jako <b>${esc(S.me.user.email)}</b>.${view === 'registrace' ? ' Pro nový účet se nejdřív odhlaste, pak se otevře registrace.' : ''}</p>
    <div class="row">${view === 'registrace' ? '<button class="primary" data-act="logoutRegister">Odhlásit a založit nový účet</button>' : ''}
      <a class="btn" href="#/nabidky">Pokračovat do aplikace</a></div>
  </div>`);
}

// ---------- Průvodce prvním spuštěním ----------
// Tři kroky k první nabídce. Všechno ostatní je nepovinné a říká, k čemu bude potřeba.
function setupSteps() {
  const s = S.setup;
  if (!s) return [];
  const companyHref = s.companyId ? `#/firmy/${s.companyId}` : '#/firmy/nova';
  return [
    { id: 'company', page: 'firmy', title: 'Načtěte svou firmu podle IČO', done: s.companies > 0, href: companyHref,
      text: 'Zadejte IČO, název a adresa se načtou z registru ARES. Firma bude na nabídkách jako dodavatel.' },
    { id: 'items', page: 'cenik', title: 'Nahrajte ceník, nebo použijte vzorový', done: s.items > 0, href: '#/cenik',
      text: 'Ceník od dodavatele (PDF, fotka nebo CSV), nebo vzorové položky pro váš obor.' },
    { id: 'quote', page: 'nabidky', title: 'Naceňte první zakázku', done: s.quotes > 0, act: 'newQuote', actLabel: 'Nová nabídka',
      text: 'Popište, nadiktujte nebo vyfoťte zakázku a Krafto ji nacení z vašeho ceníku.' },
  ];
}
function setupExtra() {
  const s = S.setup;
  if (!s) return [];
  const companyHref = s.companyId ? `#/firmy/${s.companyId}` : '#/firmy/nova';
  return [
    { title: 'Přirážky, záloha a platební podmínky', why: 'Aby ceny a texty seděly bez ručních úprav.', done: s.settingsSaved, href: '#/nastaveni' },
    ...(s.itemsNoPrice ? [{ title: `Ceny u ${s.itemsNoPrice} ${s.itemsNoPrice === 1 ? 'položky' : 'položek'} ceníku`, why: 'Teď mají 0 Kč a v nabídce by cena chyběla.', done: false, href: '#/cenik' }] : []),
    { title: 'Potvrzený e-mail', why: 'Potřeba k odesílání nabídek z Krafta. Odkaz jsme vám poslali při registraci, najdete ho i v Nastavení.', done: s.verified, act: 'resendVerify', actLabel: 'Poslat odkaz znovu' },
    ...(s.companies && !s.withIco ? [{ title: 'IČO firmy', why: 'Na faktuře musí být.', done: false, href: companyHref }] : []),
    { title: 'Číslo účtu', why: 'Potřeba až pro fakturu a QR platbu.', done: s.withBank > 0, href: companyHref },
  ];
}
const setupHidden = () => { try { return localStorage.getItem('krafto-setup-hidden') === '1'; } catch { return false; } };

function setupCard() {
  const steps = setupSteps(), extra = setupExtra().filter((x) => !x.done);
  if (!steps.length || setupHidden()) return '';
  const next = steps.find((x) => !x.done);
  if (!next && !extra.length) return '';
  const first = String(S.me.user.name || '').trim().split(/\s+/)[0];
  const more = extra.length ? `<details class="setup-more" ${next ? '' : 'open'}><summary>${next ? `Nepovinné nastavení (${extra.length})` : 'Co ještě doplnit'}</summary><ul class="list plain">${extra.map((x) => `<li class="row between"><span><b>${esc(x.title)}</b><br><span class="muted small">${x.why}</span></span>${x.href ? `<a class="btn" href="${x.href}">Doplnit</a>` : `<button type="button" data-act="${x.act}">${x.actLabel}</button>`}</li>`).join('')}</ul></details>` : '';
  const hide = '<button type="button" class="quiet" data-act="hideSetup">Skrýt</button>';
  if (!next) return `<section class="section setup"><div class="section-head"><h2>Máte hotovo to hlavní</h2>${hide}</div>${more}</section>`;
  return `<section class="section setup">
    <div class="section-head"><h2>${steps[0].done ? 'Pojďme na první nabídku' : `Vítejte v Kraftu${first ? `, ${esc(first)}` : ''}`}</h2>${hide}</div>
    <p class="muted">Tři kroky k vaší první cenové nabídce. Celou cestu až k faktuře ukazuje <a href="#/postup">Postup</a>.</p>
    <ol class="setup-steps">${steps.map((x) => `<li class="${x.done ? 'done' : x === next ? 'next' : ''}">
      <span class="mark" aria-hidden="true">${x.done ? '✓' : ''}</span>
      <div><b>${esc(x.title)}</b>${x.done ? '<span class="muted small"> hotovo</span>' : `<p>${x.text}</p>`}
        ${x.id === 'company' && !x.done ? `<form class="row setup-ico" data-form="setupIco" novalidate><input name="ico" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="IČO" aria-label="IČO"><button class="primary" type="submit">Načíst firmu</button><a class="small" href="#/firmy/nova">Vyplnit ručně</a></form><p class="err" id="icoErr" role="alert"></p>` : ''}
        ${x.id === 'items' && !x.done && x === next ? `<div class="row"><a class="btn primary" href="#/cenik/nahrane">Nahrát ceník</a>${settings().tradeKey ? '<button type="button" data-act="tradeItems">Použít vzorový</button>' : ''}</div>` : ''}</div>
      ${x.done || x.id === 'company' || (x.id === 'items' && x === next) ? '' : x.href ? `<a class="btn" href="${x.href}">Otevřít</a>` : `<button type="button" class="${x === next ? 'primary' : ''}" data-act="${x.act}">${x.actLabel}</button>`}
    </li>`).join('')}</ol>${more}
  </section>`;
}

// IČO rovnou v průvodci: načte ARES a firmu založí, bez dlouhého formuláře.
async function submitSetupIco(form) {
  const btn = $('button', form), ico = form.elements.ico.value.replace(/\D/g, '');
  $('#icoErr').textContent = '';
  busy(btn, true, 'Hledám…');
  try {
    const d = await api('GET', `/api/ares/${ico || '0'}`);
    await api('POST', '/api/companies', { name: d.name, ico, dic: d.dic || '', street: d.street || '', city: d.city || '', zip: d.zip || '', email: S.me.user.email, vat_payer: !!d.dic, is_default: true });
    toastOk(`Firma ${d.name} uložena${d.dic ? ' jako plátce DPH, zkontrolujte to v záložce Firmy' : ''}.`);
    viewQuotes();
  } catch (e) { const er = $('#icoErr'); if (er) er.textContent = e.message; busy(btn, false); }
}

function hideSetupBar() { const b = $('#setupBar'); if (b) { b.hidden = true; b.innerHTML = ''; } }

async function refreshSetup(view, id) {
  if (view === 'admin') return hideSetupBar();
  try { S.setup = await api('GET', '/api/setup'); } catch { return; }
  renderSetupBar(view || 'nabidky', id);
}

function renderSetupBar(view) {
  const bar = $('#setupBar');
  if (!bar) return;
  const steps = setupSteps();
  const next = steps.find((x) => !x.done);
  // Na Nabídkách je celý seznam kroků, lišta by se opakovala. V editoru by odváděla od rozdělané nabídky.
  if (!next || setupHidden() || view === 'nabidky' || view === 'nabidka' || !view) { hideSetupBar(); return; }
  const done = steps.filter((x) => x.done).length;
  const here = next.page === view;
  bar.className = 'setup-bar';
  bar.innerHTML = `<span class="muted small">První nabídka, krok ${done + 1} z ${steps.length}</span>
    <span>${here ? `<b>Teď:</b> ${next.text}` : `<b>Další krok:</b> ${esc(next.title)}`}</span>
    ${here ? '' : next.href ? `<a class="btn" href="${next.href}">Pokračovat</a>` : `<button type="button" data-act="${next.act}">${next.actLabel}</button>`}
    <a class="small" href="#/nabidky">Celý seznam</a>`;
  bar.hidden = false;
}

// Po uložení kroku průvodce rovnou na další nehotový krok.
async function goNextSetup(fallback) {
  try { S.setup = await api('GET', '/api/setup'); } catch { /* bez průvodce */ }
  const next = setupSteps().find((x) => !x.done && x.href);
  const target = next ? next.href : fallback;
  if (target && location.hash !== target) location.hash = target;
  else if (target) router();
}

// ---------- Neaktivní účet ----------
function viewInactive() {
  const pending = S.me.tenant.status === 'pending';
  $('#tabs').hidden = true;
  render(`<div class="section empty">
    <h1>${pending ? 'Účet čeká na schválení' : 'Účet je zablokovaný'}</h1>
    <p>${pending
      ? 'Děkujeme za registraci. Jakmile účet schválíme, můžete začít tvořit nabídky. Stačí se pak znovu přihlásit nebo obnovit stránku.'
      : 'Pokud jde o omyl, napište nám přes podporu nebo na kontakt@krafto.cz.'}</p>
    <div class="row"><button data-act="reload">Zkontrolovat znovu</button><a class="btn" href="#/podpora">Napsat podpoře</a><button class="quiet" data-act="logout">Odhlásit se</button></div>
  </div>`);
}

// ---------- Správa platformy (admin) ----------
const TENANT_STATUS = { active: 'Aktivní', pending: 'Čeká na schválení', blocked: 'Zablokovaný' };

const usdTxt = (u) => `${(u || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
const GROUPS = [['', 'Všechny', 'all'], ['paying', 'Platící'], ['trial', 'Zkušební'], ['ended', 'Bez tarifu'], ['tester', 'Testeři'], ['pending', 'Ke schválení'], ['blocked', 'Zablokované']];
const GROUP_TXT = { paying: 'Platící', trial: 'Zkušební verze', ended: 'Bez tarifu', tester: 'Tester', pending: 'Čeká na schválení', blocked: 'Zablokovaný' };
const GROUP_CLS = { paying: 'prijata', trial: 'odeslana', blocked: 'zamitnuta' };
const daysTo = (d) => Math.round((new Date(`${d}T12:00:00`) - new Date().setHours(12, 0, 0, 0)) / 86400000);
const planTxt = (x, plans) => (x.group === 'ended' ? (x.expired ? `${plans[x.plan].name} skončil` : 'Zkušební skončila') : plans[x.effective].name.replace(' (zdarma)', ''));

// Dnešní útrata AI proti dennímu stropu. Po jeho vyčerpání AI do půlnoci neběží nikomu.
function aiBudget(a) {
  const pct = Math.round((a.usd / a.budget) * 100);
  return `<div class="budget${pct >= 100 ? ' over' : pct >= 50 ? ' warn' : ''}">
    <p><b>AI dnes: ${usdTxt(a.usd)} z ${usdTxt(a.budget)}</b> <span class="muted">${pct} % denního stropu, ${pocet(a.calls, 'dotaz', 'dotazy', 'dotazů')}</span></p>
    <div class="meter"><i style="width:${Math.min(100, Math.max(a.usd > 0 ? 1 : 0, pct))}%"></i></div>
    ${pct >= 100 ? '<p class="err">Strop je vyčerpaný, AI teď zákazníkům neběží. Obnoví se o půlnoci.</p>' : pct >= 50 ? '<p class="small">Po dosažení stropu přestane AI fungovat všem zákazníkům až do půlnoci.</p>' : ''}</div>`;
}

async function viewAdminAccounts() {
  S.adm = S.adm || { q: '', group: '', sort: 'new', page: 1 };
  const r = await fresh(loadAccounts());
  render(`
    ${adminTabs('ucty')}
    <div class="head"><div><h1>Účty</h1><p class="muted">Registrace: ${r.registrationMode === 'approval' ? 'se schválením' : 'otevřená'}. Náklady na AI tento měsíc: ${usdTxt(r.aiMonthUusd / 1e6)}.</p></div></div>
    ${aiBudget(r.aiToday)}
    <section class="section">
      <div class="acc-find">
        <input id="accQ" type="search" placeholder="Hledat podle názvu, jména nebo e-mailu" value="${esc(S.adm.q)}" aria-label="Hledat účet">
        <select id="accSort" aria-label="Řazení">${[['new', 'Od nejnovějších'], ['login', 'Naposledy přihlášení'], ['ends', 'Nejdřív končící'], ['ai', 'Nejvyšší náklad na AI'], ['name', 'Podle názvu']].map(([k, l]) => `<option value="${k}" ${S.adm.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
      <div id="accList"></div>
    </section>`);
  renderAccounts(r);
}

const loadAccounts = () => api('GET', `/api/admin/tenants?${new URLSearchParams(S.adm)}`);

function renderAccounts(r) {
  const box = $('#accList');
  if (!box) return;
  box.innerHTML = `
    <div class="kind-tabs" role="group" aria-label="Skupina účtů">${GROUPS.filter(([k, , c]) => c || r.counts[k] || S.adm.group === k).map(([k, l, c]) => `<button type="button" data-act="accGroup" data-g="${k}" aria-pressed="${S.adm.group === k}">${l} <span>${r.counts[c || k]}</span></button>`).join('')}</div>
    ${r.tenants.length ? `<div class="table-wrap"><table class="admin-table acc-table">
      <thead><tr><th>Účet</th><th>Tarif</th><th class="right">Nabídky</th><th class="right">Ceník</th><th class="right">AI tento měsíc</th><th class="right">Přihlášení</th></tr></thead>
      <tbody>${r.tenants.map((x) => `<tr>
        <td><a href="#/admin/ucet/${esc(x.id)}"><b>${esc(x.name)}</b></a><br><span class="muted small">${esc(x.email || '')}</span></td>
        <td><span class="status ${GROUP_CLS[x.group] || ''}">${['blocked', 'pending'].includes(x.group) ? GROUP_TXT[x.group] : esc(planTxt(x, r.plans))}</span>${x.ends ? `<br><span class="small muted">${x.group === 'ended' ? '' : 'do '}${dateCz(x.ends)}</span>` : ''}</td>
        <td class="right num">${x.quotes}</td><td class="right num">${x.items}</td>
        <td class="right num">${x.ai_month}<br><span class="muted small">${usdTxt(x.ai_cost_month_uusd / 1e6)}</span></td>
        <td class="right small">${dateCz(x.last_login)}</td></tr>`).join('')}</tbody></table></div>
      ${r.pages > 1 ? `<div class="row pager"><button type="button" data-act="accPage" data-p="${r.page - 1}" ${r.page < 2 ? 'disabled' : ''}>Předchozí</button><span class="muted">Strana ${r.page} z ${r.pages}</span><button type="button" data-act="accPage" data-p="${r.page + 1}" ${r.page >= r.pages ? 'disabled' : ''}>Další</button></div>` : ''}`
      : '<p class="muted">Žádný účet neodpovídá.</p>'}`;
}

// Hledání a filtry překreslí jen seznam, takže pole neztratí kurzor. Pomalejší starší odpověď se zahodí.
async function refreshAccounts(patch) {
  Object.assign(S.adm, { page: 1 }, patch);
  const seq = S.accSeq = (S.accSeq || 0) + 1;
  const box = $('#accList');
  if (box) box.setAttribute('aria-busy', 'true');
  try {
    const r = await fresh(loadAccounts());
    if (seq === S.accSeq) renderAccounts(r);
  } catch (e) { if (!(e instanceof Stale)) toast(e.message); }
  if (seq === S.accSeq && $('#accList')) $('#accList').removeAttribute('aria-busy');
}

async function viewAdminAccount(id) {
  const r = await fresh(api('GET', `/api/admin/tenants/${encodeURIComponent(id)}`));
  const x = S.acc = r.tenant;
  const free = x.effective === 'free';
  const tile = (label, value, note) => `<div class="tile"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;
  render(`
    ${adminTabs('ucty')}
    <p><a href="#/admin">← Všechny účty</a></p>
    <div class="head"><div><h1>${esc(x.name)}</h1>
      <p class="muted"><a href="mailto:${esc(encodeURIComponent(x.email || '').replace('%40', '@'))}">${esc(x.email || '')}</a>${x.phone ? `, <a href="tel:${esc(x.phone.replace(/[^\d+]/g, ''))}">${esc(x.phone)}</a>` : ''}, registrace ${dateCz(x.created)}, naposledy přihlášen ${dateCz(x.last_login)}${x.email_verified ? '' : ', e-mail neověřený'}</p></div>
      <div class="row">${x.status !== 'active' ? `<button data-act="adminStatus" data-status="active">${x.status === 'pending' ? 'Schválit' : 'Odblokovat'}</button>` : ''}
        ${x.status !== 'blocked' && !x.is_admin ? '<button class="quiet" data-act="adminStatus" data-status="blocked">Zablokovat</button>' : ''}</div></div>
    <div class="tiles">
      ${tile('Tarif', esc(planTxt(x, r.plans)), x.ends ? `${x.group === 'ended' ? '' : 'do '}${dateCz(x.ends)}` : '')}
      ${tile('Nabídky', x.quotes_max == null ? cz0.format(x.quotes) : `${x.quotes_used} z ${x.quotes_max}`)}
      ${tile('AI dotazy', `${x.ai_used} z ${x.ai_max}`, `${x.ai_period === 'total' ? 'celkem' : 'tento měsíc'}${x.ai_extra ? `, navíc ${x.ai_extra}` : ''}, za měsíc ${usdTxt(x.ai_cost_month_uusd / 1e6)}`)}
      ${tile('Ceník', cz0.format(x.items), 'položek')}
      ${tile('Fotky', bytesTxt(x.file_bytes), `${cz0.format(x.files)} souborů`)}
      ${tile('Zaplatil', kc(x.paid_czk), `${x.paid_count} plateb`)}
    </div>
    <form class="section" data-form="accGrant">
      <h2>${free ? 'Prodloužit zkušební verzi' : 'Přidat AI dotazy'}</h2>
      <div class="grid">
        ${free ? '<label>Dní<input name="days" inputmode="numeric" value="14"></label><label>Nabídek navíc<input name="quotes" inputmode="numeric" value="3"></label>' : ''}
        <label>AI dotazů navíc<input name="ai" inputmode="numeric" value="${free ? 15 : 50}"></label>
      </div>
      <p class="muted small">${free ? 'Dny se přičtou k dnešku, nebo ke konci zkušební verze, pokud ještě běží. ' : ''}Dotazy navíc se čerpají až po vyčerpání limitu a nepropadají.</p>
      <div class="row"><button class="primary" type="submit">${free ? 'Prodloužit' : 'Přidat dotazy'}</button></div>
    </form>
    <section class="section">
      <h2>Tarif a limit</h2>
      <div class="grid">
        <label>Tarif<select id="accPlan">${Object.entries(r.plans).map(([k, p]) => `<option value="${k}" ${x.plan === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label>Vlastní limit AI dotazů<input id="accLimit" value="${x.ai_limit == null ? '' : esc(x.ai_limit)}" placeholder="podle tarifu (${x.ai_period === 'total' ? 'celkem' : 'měsíčně'} ${r.plans[x.effective].ai})" inputmode="numeric"></label>
      </div>
      <p class="muted small">Uloží se hned po změně. Ručně nastavený tarif nemá konec, zaplacený zadejte v části Předplatné. Tester má vše zdarma. Bezpečnostní strop je ${r.dailyAiLimit} dotazů denně na účet.</p>
    </section>
    ${x.is_admin ? '' : `<form class="section" data-form="accDelete">
      <h2>Smazat účet</h2>
      <p>Smaže ceník, nabídky, faktury řemeslníka, fotky i přihlášení. Nejde to vrátit. Zůstanou jen vystavené faktury za předplatné. Než účet smažete, ať si řemeslník stáhne data v Nastavení, správce k jejich obsahu přístup nemá.</p>
      <label>Pro potvrzení opište e-mail účtu<input name="email" type="email" autocomplete="off" placeholder="${esc(x.email || '')}"></label>
      <div class="row"><button class="danger" type="submit">Smazat účet natrvalo</button></div>
    </form>`}`);
}

async function adminUpdate(patch) {
  const x = S.acc;
  const body = { status: x.status, ai_limit: x.ai_limit, plan: x.plan, ...patch };
  try {
    await api('PUT', `/api/admin/tenants/${x.id}`, body);
    await viewAdminAccount(x.id);
    return true;
  } catch (e) { if (!(e instanceof Stale)) toast(e.message); return false; }
}

// ---------- Admin: komu se ozvat ----------
const OUTREACH = {
  plan: ['Končí nebo skončilo předplatné', 'Předplatné Krafta', (x) => `vaše předplatné Krafta ${daysTo(x.ends) < 0 ? 'skončilo' : 'končí'} ${dateCz(x.ends)}. Prodloužit ho můžete v aplikaci v části Předplatné. Kdyby vám v Kraftu něco chybělo, napište mi, rád to s vámi projdu.`],
  trial: ['Končí nebo skončila zkušební verze', 'Jak se vám pracuje s Kraftem?', (x) => `vaše zkušební verze Krafta ${daysTo(x.ends) < 0 ? 'skončila' : 'končí'} ${dateCz(x.ends)}. Jak se vám s ním pracovalo? Pokud jste nestihli všechno vyzkoušet, rád vám ji prodloužím, stačí odpovědět na tenhle e-mail.`],
  idle: ['Zaregistrovali se, ale nemají žádnou nabídku', 'Pomůžu vám s první nabídkou v Kraftu', (x) => `zaregistrovali jste se do Krafta, ale zatím jste nevytvořili žádnou nabídku. ${x.items ? 'Ceník už máte, takže stačí popsat zakázku a položky se navrhnou samy.' : 'Pokud máte ceník v PDF nebo v Excelu, pošlete mi ho a pomůžu vám ho nahrát.'} Zasekli jste se na něčem?`],
  tester: ['Testeři', 'Jak se vám zkouší Krafto?', (x) => `děkuju, že zkoušíte Krafto. ${x.quotes ? 'Co vám na něm sedí a co vás zdržuje?' : 'Vidím, že zatím nemáte žádnou nabídku. Zasekli jste se na něčem?'} Stačí pár vět jako odpověď na tenhle e-mail, podle toho Krafto upravím.`],
};

async function viewAdminOutreach() {
  const { people } = await fresh(api('GET', '/api/admin/outreach'));
  const when = (x) => { const d = daysTo(x.ends); return d < 0 ? `skončilo ${dateCz(x.ends)}` : d === 0 ? 'končí dnes' : d === 1 ? 'končí zítra' : `končí za ${d} ${d < 5 ? 'dny' : 'dní'}`; };
  render(`
    ${adminTabs('ozvat')}
    <div class="head"><div><h1>Komu se ozvat</h1><p class="muted">E-mail se otevře předvyplněný ve vaší poště, nic neodejde samo. Koho označíte jako hotového, ten se na 14 dní schová.</p></div></div>
    ${Object.entries(OUTREACH).map(([why, [title, subject, text]]) => {
      const list = people.filter((x) => x.why === why);
      return list.length ? `<section class="section"><h2>${title} (${list.length})</h2><ul class="list plain">${list.map((x) => {
        const body = `Dobrý den,\n\n${text(x)}\n\nDao, Krafto`;
        return `<li class="person"><div><a href="#/admin/ucet/${esc(x.id)}"><b>${esc(x.name)}</b></a> <span class="muted">${why === 'idle' || why === 'tester' ? `registrace ${dateCz(x.created)}` : when(x)}</span>
          <br><span class="muted small">${esc(x.email || '')}${x.phone ? `, ${esc(x.phone)}` : ''}. Nabídky ${x.quotes}, ceník ${polozek(x.items)}, naposledy přihlášen ${dateCz(x.last_login)}.</span></div>
          <div class="row"><a class="btn" href="mailto:${esc(encodeURIComponent(x.email || '').replace('%40', '@'))}?subject=${encodeURIComponent(subject)}&amp;body=${encodeURIComponent(body).replace(/'/g, '%27')}">Napsat e-mail</a>
          <button type="button" class="quiet" data-act="contacted" data-id="${esc(x.id)}">Hotovo</button></div></li>`;
      }).join('')}</ul></section>` : '';
    }).join('') || '<section class="section empty"><h2>Teď nikdo</h2><p>Nikomu brzy nekončí tarif ani zkušební verze a každý, kdo se zaregistroval, už má nabídku.</p></section>'}`);
}

// ---------- PDF a odeslání e-mailem ----------
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

async function openPdf(kind = 'quote') {
  const url = docUrl(kind);
  // Okno otevřeme hned při kliknutí, jinak by ho prohlížeč po uložení zablokoval.
  const w = window.open('about:blank', '_blank');
  try { await saveNow(); } catch (e) { if (w) w.close(); toast(e.message); return; }
  if (w) w.location.href = url; else location.href = url;
  // Na počítači PDF rovnou i stáhneme; v mobilu ho stáhnete z náhledu (Sdílet → Uložit).
  if (!isTouch()) {
    const a = document.createElement('a');
    a.href = docUrl(kind, true); a.download = ''; document.body.appendChild(a); a.click(); a.remove();
  }
}

function defaultMessage(kind) {
  const q = S.quote;
  const c = S.companies.find((x) => x.id === q.company_id) || {};
  const what = kind === 'invoice'
    ? `fakturu ${q.invoice_no}${q.title ? ` za zakázku ${q.title}` : ''}. ${invoiceDue(quoteTotals().total).left > 0 ? `Splatnost je ${dateCz(q.invoice_due)}${ibanOf(c) ? ', platit můžete i QR kódem na faktuře' : ''}` : 'Je už celá zaplacená, posílám ji pro vaši evidenci'}`
    : `cenovou nabídku${q.title ? ` na zakázku ${q.title}` : ''}`;
  return `Dobrý den,\nv příloze posílám ${what}.\nKdyby vám cokoli nebylo jasné, ozvěte se.\n\nS pozdravem\n${c.name || S.me.user.name || ''}${c.phone ? `\n${c.phone}` : ''}`;
}

// Co, komu a kdy odešlo. „Odesláno“ znamená, že zprávu převzala pošta. Jestli dorazila do schránky, Krafto neví.
function mailLine(m) {
  const what = { invoice: 'Faktura', reminder: 'Připomínka nabídky', quote: 'Cenová nabídka' }[m.doc];
  const to = m.to_addr ? ` ${esc(m.to_addr)}` : '';
  const how = m.status === 'failed' ? `Neodešlo${to && ` na${to}`}` : m.status === 'own' ? `Odesláno zákazníkovi z vašeho e-mailu${to && `,${to}`}`
    : m.self ? `Odesláno sobě,${to}` : `Odesláno zákazníkovi,${to}`;
  return `<li><b>${what}${m.number ? ` ${esc(m.number)}` : ''}</b>${m.version ? ` · verze ${m.version}` : m.draft ? ' · rozpracovaná podoba' : ''}<br><span class="muted${m.status === 'failed' ? ' err' : ''}">${how} · ${verWhen(m.created)}</span></li>`;
}
function mailLog(list) {
  if (!list.length) return '';
  const old = list.slice(2);
  return `<p class="small"><b>Historie odeslání</b></p><ul class="sent-log">${list.slice(0, 2).map(mailLine).join('')}</ul>${old.length ? `<details class="sent-more"><summary>Starší (${old.length})</summary><ul class="sent-log">${old.map(mailLine).join('')}</ul></details>` : ''}`;
}

async function openSendDialog(kind = 'quote') {
  try { await saveNow(); } catch (e) { toast(e.message); return; }
  const q = S.quote;
  S.sendKind = kind;
  if (!q.lines.length) { toast('Nabídka zatím nemá žádné položky.'); return; }
  let dlg = $('#sendDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'sendDlg'; dlg.className = 'dlg'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<form data-form="sendQuote" method="dialog">
    <h2>Odeslat ${kind === 'invoice' ? `fakturu ${esc(q.invoice_no)}` : `nabídku ${esc(q.number)}`}</h2>
    ${S.me.mail ? '' : '<p class="muted small">Odesílání e-mailů se ještě zapíná. Když to zatím nepůjde, stáhněte nabídku jako PDF.</p>'}
    <label>E-mail zákazníka<input name="to" type="email" inputmode="email" autocomplete="off" value="${esc(q.customer_email)}" placeholder="zakaznik@example.cz"></label>
    <label>Zpráva<textarea name="message" rows="7">${esc(defaultMessage(kind))}</textarea></label>
    <label class="check"><input type="checkbox" name="copy" checked> Poslat kopii i mně (${esc(S.me.user.email)})</label>
    ${kind === 'quote' ? '<label class="check"><input type="checkbox" name="link" checked> Přidat odkaz, kde zákazník nabídku přijme jedním tlačítkem</label>' : ''}
    <div class="verify-box" data-in="dlg">${verifyBox('dlg')}</div>
    <p class="muted small mails-left">${mailsLeft()}</p>
    ${kind === 'quote' && zeroLines().length ? `<p class="err">${zeroLines().length === 1 ? '1 položka má' : `${zeroLines().length} položek má`} cenu 0 Kč. Zákazník by je viděl jako zdarma.</p>` : ''}
    <p class="muted small">Odejde z adresy nabidky@krafto.cz pod vaším jménem, s ${kind === 'invoice' ? 'fakturou' : 'nabídkou'} v PDF. Když zákazník odpoví, odpověď přijde vám.</p>
    <div id="sentLog"></div>
    <div class="row">
      <button type="button" class="quiet" data-act="closeDlg">Zrušit</button>
      <button type="button" data-act="sendSelf">Poslat jen sobě</button>
      <button type="submit" class="primary">Odeslat zákazníkovi</button>
    </div>
    <div class="own-offer">
      <p class="muted small">Nebo ji pošlete ze svého e-mailu, bez zadávání hesla.</p>
      <button type="button" data-act="ownMail">Odeslat ze svého e-mailu</button>
    </div>
  </form><div id="ownBox" class="own-box" hidden></div>`;
  dlg.showModal();
  if (!q.customer_email) $('input[name=to]', dlg).focus();
  api('GET', `/api/quotes/${encodeURIComponent(q.id)}/emails`).then((r) => {
    const log = $('#sentLog');
    if (log) log.innerHTML = mailLog(r.emails);
  }).catch(() => {});
}

async function sendQuote(form, self) {
  const btn = self ? $('[data-act=sendSelf]', form) : $('button[type=submit]', form);
  const doc = S.sendKind || 'quote';
  const body = self ? { self: true, doc } : { to: form.to.value.trim(), message: form.message.value, copy: form.copy.checked, link: form.link ? form.link.checked : false, doc };
  if (!self && !body.to) { toast('Vyplňte e-mail zákazníka.'); form.to.focus(); return; }
  if (!self && doc === 'quote' && !zeroOk()) return;
  busy(btn, true, 'Odesílám…');
  try {
    if (S.me.user.verified === false) await refreshMe();
    if (S.me.user.verified === false) { toast('Nejdřív potvrďte svůj e-mail.'); $('.verify-box', form).scrollIntoView({ block: 'center' }); busy(btn, false); return; }
    const r = await api('POST', `/api/quotes/${encodeURIComponent(S.quote.id)}/send`, body);
    refreshMe();
    $('#sendDlg').close();
    toastOk(self ? `PDF odesláno na ${r.to}.` : `${doc === 'invoice' ? 'Faktura' : 'Nabídka'} odeslána na ${r.to}.`);
    if (!self) {
      if (!S.quote.customer_email) { S.quote.customer_email = body.to; const f = $('[data-q=customer_email]'); if (f) f.value = body.to; scheduleSave(); }
      if (r.status && r.status !== S.quote.status) { S.quote.status = r.status; const sel = $('[data-q=status]'); if (sel) sel.value = r.status; }
      if (r.share_token) S.quote.share_token = r.share_token;
      if (r.versions) { applySent(r); if (S.docView === 'quote') showDocView('quote'); }
    }
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

// ---------- Odeslání z vlastní pošty ----------
// V mobilu se otevře sdílení s připojeným PDF, na počítači poštovní program (mailto přílohu neumí, proto odkaz).
// Prohlížeč pustí sdílení jen hned po klepnutí, takže se PDF a odkaz připraví předem a sdílí se až dalším tlačítkem.
async function ownMail(btn) {
  const form = btn.closest('form');
  const kind = S.sendKind || 'quote';
  const q = S.quote;
  const to = form.to.value.trim();
  if (to && !form.to.reportValidity()) return;
  if (kind === 'quote' && !zeroOk()) return;
  busy(btn, true, 'Připravuji…');
  try {
    let url = '';
    if (form.link && form.link.checked) {
      await saveNow();
      const r = await api('POST', `/api/quotes/${encodeURIComponent(q.id)}/share`, { publish: true });
      Object.assign(q, { versions: r.versions, share_changed: r.share_changed });
      url = r.url;
      q.share_token = url.split('/n/')[1];
    }
    let file = null;
    if (isTouch() && navigator.canShare) {
      const res = await fetch(docUrl(kind));
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'PDF se nepodařilo připravit. Zkuste to znovu.');
      const name = `${kind === 'invoice' ? `Faktura-${q.invoice_no}` : `Nabidka-${q.number}`}`.replace(/[^\w-]/g, '');
      const f = new File([await res.blob()], `${name}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare({ files: [f] })) file = f;
    }
    const std = defaultMessage(kind).trim();
    let text = form.message.value.trim() || std;
    // Bez přílohy by výchozí věta „v příloze posílám“ nebyla pravda.
    if (!file && url && text === std) text = std.replace('v příloze posílám', 'posílám');
    if (url) text += `\n\nNabídku si můžete prohlédnout a přijmout tady:\n${url}`;
    const subject = `${kind === 'invoice' ? `Faktura ${q.invoice_no}` : `Cenová nabídka ${q.number}`}${q.title ? `: ${q.title}` : ''}`;
    S.own = { kind, to, text, subject, file, url };
    showOwnBox();
  } catch (e) { toast(e.message || 'Nepodařilo se to připravit. Zkuste to znovu.'); }
  busy(btn, false);
}

function showOwnBox() {
  const o = S.own;
  const what = o.kind === 'invoice' ? 'faktura' : 'nabídka';
  const enc = (t) => encodeURIComponent(t.replace(/\r?\n/g, '\r\n'));
  const base = `mailto:${encodeURIComponent(o.to).replace('%40', '@')}?subject=${enc(o.subject)}`;
  // Některé poštovní programy delší adresu než asi 2 000 znaků uříznou.
  const full = `${base}&body=${enc(o.text)}`;
  const long = full.length > 1900;
  const box = $('#ownBox');
  box.innerHTML = `<h2>Odeslat ze svého e-mailu</h2>
    ${o.file ? `<p>Vyberte svou poštu, třeba Gmail nebo Seznam. PDF bude připojené. ${o.to ? 'Adresu zákazníka si zkopírujte a vložte do e-mailu.' : 'Adresu zákazníka doplníte v e-mailu.'}</p>
      ${o.to ? `<div class="share-row"><input readonly value="${esc(o.to)}" aria-label="E-mail zákazníka"><button type="button" data-act="ownCopy" data-what="to">Kopírovat adresu</button></div>` : ''}
      <div class="row"><button type="button" class="primary" data-act="ownShare">Vybrat aplikaci</button><button type="button" data-act="ownCopy" data-what="text">Kopírovat text</button></div>`
    : `<p>Otevře se vaše pošta s připraveným e-mailem. ${o.url ? 'Zákazník v něm najde odkaz na nabídku i s PDF.' : 'PDF si stáhněte a do e-mailu ho připojte, samo se připojit neumí.'}</p>
      ${long ? '<p class="plan-note">Zpráva je na předvyplnění moc dlouhá. Zkopírujte text a vložte ho do e-mailu.</p>' : ''}
      <div class="row"><a class="btn primary" href="${esc(long ? base : full)}" target="_blank" rel="noopener" data-act="ownOpen">Otevřít poštu</a>
        <button type="button" data-act="ownCopy" data-what="text">Kopírovat text</button>
        <a class="btn" href="${esc(docUrl(o.kind, true))}" download data-act="ownOpen">Stáhnout PDF</a></div>
      <p class="muted small">Když se pošta neotevře, zkopírujte text a vložte ho do nového e-mailu.</p>`}
    ${o.kind === 'quote' && settings().remind === 'customer' ? '<p class="muted small">Automatická připomínka zákazníkovi chodí jen u nabídek odeslaných přes Krafto.</p>' : ''}
    <div class="own-ask" id="ownAsk" hidden><p><b>Je ${what} odeslaná?</b> Krafto to samo nepozná.</p>
      <div class="row"><button type="button" class="primary" data-act="ownDone">Ano, je odeslaná</button></div></div>
    <div class="row"><button type="button" class="quiet" data-act="ownBack">Zpět</button><button type="button" class="quiet" data-act="closeDlg">Zavřít</button></div>`;
  $('#sendDlg form').hidden = true;
  box.hidden = false;
}

const ownAsk = () => { const a = $('#ownAsk'); if (a) { a.hidden = false; a.scrollIntoView({ block: 'nearest' }); } };

async function ownShare() {
  const o = S.own;
  try {
    await navigator.share({ files: [o.file], title: o.subject, text: o.text });
    ownAsk();
  } catch (e) {
    if (e.name !== 'AbortError') toast('Sdílení se neotevřelo. Zkopírujte text a PDF stáhněte z náhledu.');
  }
}

async function ownDone(btn) {
  const o = S.own;
  busy(btn, true, 'Ukládám…');
  try {
    const r = await api('POST', `/api/quotes/${encodeURIComponent(S.quote.id)}/sent-own`, { to: o.to, doc: o.kind });
    $('#sendDlg').close();
    toast(o.kind === 'invoice' ? 'Uloženo, faktura je odeslaná.' : 'Uloženo, nabídka je odeslaná.');
    if (o.to && !S.quote.customer_email) { S.quote.customer_email = o.to; const f = $('[data-q=customer_email]'); if (f) f.value = o.to; scheduleSave(); }
    if (r.status && r.status !== S.quote.status) { S.quote.status = r.status; const sel = $('[data-q=status]'); if (sel) sel.value = r.status; }
    if (r.versions) applySent(r);
    if (r.versions && S.docView === 'quote') showDocView('quote');
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

// ---------- Předplatné ----------
const PERIODS = [[1, 'Měsíčně', ''], [3, '3 měsíce', 'asi −5 %'], [6, '6 měsíců', 'asi −10 %'], [12, 'Ročně', 'asi −20 %']];
const monthsCz = (m) => (m === 1 ? '1 měsíc' : m < 5 ? `${m} měsíce` : `${m} měsíců`);

function loadQrLib() {
  if (window.qrcode) return Promise.resolve();
  return new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = '/vendor/qrcode.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc);
  });
}

async function viewBilling() {
  // Limity i tarif ze stejné chvíle, ať po změně tarifu nezůstanou na obrazovce ty staré.
  const [bill, me] = await fresh(Promise.all([api('GET', '/api/billing'), api('GET', '/api/me')]));
  S.billing = bill; S.me = me; S.meAt = Date.now();
  S.billing.period = S.billing.period || 12;
  renderBilling();
}

function renderBilling() {
  const b = S.billing;
  const cur = b.current;
  const p = S.me.plan;
  const pend = b.pending;
  const status = cur.expired
    ? `<div class="plan-note"><p><b>Předplatné ${esc(PLAN_NAME(cur.stored))} skončilo ${dateCz(cur.until)}.</b> Účet teď běží ve zkušební verzi. Hotové nabídky zůstaly, nové vytvoříte po prodloužení.</p></div>`
    : cur.id === 'free'
      ? (S.me.plan.trialOver
        ? `<div class="plan-note"><p><b>Zkušební verze ${S.me.plan.trialUntil ? `skončila ${dateCz(S.me.plan.trialUntil)}` : 'skončila'}.</b> Hotové nabídky zůstaly. Vyberte si tarif níže a můžete pokračovat.</p></div>`
        : `<div class="plan-note"><p><b>Máte zkušební verzi${S.me.plan.trialUntil ? ` do ${dateCz(S.me.plan.trialUntil)}` : ''}:</b> ${pocet(p.quotes, 'nabídka', 'nabídky', 'nabídek')}, ${pocet(p.aiLimit, 'dotaz', 'dotazy', 'dotazů')} na AI a ${pocet(p.mails.limit, 'e-mail', 'e-maily', 'e-mailů')} odeslané z Krafta. Vyberte si tarif níže.</p></div>`)
      : cur.id === 'tester'
        ? '<div class="plan-note"><p><b>Máte testovací účet, vše je zdarma.</b> Děkujeme, že Krafto zkoušíte.</p></div>'
        : `<div class="plan-note"><p><b>Tarif ${esc(cur.name)}</b>${cur.until ? ` předplacený do ${dateCz(cur.until)}` : ''}${planThen(cur) ? `, ${planThen(cur)}` : ''}. Prodloužit můžete kdykoli, nové období navazuje na to stávající. O zaplacené dny nepřijdete ani při změně tarifu.</p></div>`;
  render(`
    <div class="head"><div><h1>Předplatné</h1><p class="muted">AI dotazy tento měsíc: ${p.aiPeriod === 'month' ? `${p.usage.aiMonth} z ${p.aiLimit}` : `${p.usage.aiTotal} z ${p.aiLimit} (zkušební)`}${cur.aiExtra ? `, k tomu ${cur.aiExtra} dokoupených` : ''}</p></div></div>
    ${status}
    ${inTeam() && cur.id === 'tym' && !cur.expired ? '<p class="muted small">Až tarif Tým skončí, kolegové se do účtu nedostanou. Jejich nabídky a faktury zůstanou vám.</p>' : ''}
    ${pend ? payBox(pend) : ''}
    <section class="section">
      <h2>${cur.id === 'free' || cur.id === 'tester' ? 'Vyberte tarif' : 'Prodloužit nebo změnit tarif'}</h2>
      <div class="period-tabs" role="group" aria-label="Délka předplatného">
        ${PERIODS.map(([m, l, d]) => `<button type="button" data-act="billPeriod" data-m="${m}" aria-pressed="${b.period === m}">${l}${d ? `<span>${d}</span>` : ''}</button>`).join('')}
      </div>
      <div class="plan-cards">
        ${b.plans.map((pl) => {
          const total = pl.prices[b.period];
          return `<div class="plan-card${cur.id === pl.id && !cur.expired ? ' current' : ''}">
            <h3>${esc(pl.name)}</h3>
            <div><span class="price">${kc(Math.round(total / b.period))}</span> <span class="muted">měsíčně</span></div>
            <span class="muted small">${b.period === 1 ? 'platba každý měsíc' : `${kc(total)} za ${monthsCz(b.period)}, ušetříte ${kc(pl.prices[1] * b.period - total)}`}</span>
            <ul><li>Neomezeně nabídek</li><li>Odesílání z Krafta, až 40 e-mailů denně</li><li>${pl.aiMonth} AI dotazů měsíčně</li><li>${pl.companies === 1 ? '1 firma' : `${pl.companies} ${pl.companies < 5 ? 'firmy' : 'firem'}`} na nabídkách</li>${pl.seats > 1 ? `<li>${pl.seats} lidí v týmu včetně vás, každý s vlastním přihlášením</li>` : ''}${pl.packs ? `<li>AI dotazy jdou dokoupit: ${b.packs.map((k) => `${k.calls} za ${kc(k.price)}`).join(', ')}</li>` : ''}</ul>
            <button type="button" data-act="orderPlan" data-plan="${pl.id}">${cur.id === pl.id && !cur.expired ? 'Prodloužit' : 'Objednat'} za ${kc(total)}</button>
          </div>`;
        }).join('')}
      </div>
      <p class="muted small">Platí se převodem nebo QR kódem z bankovní aplikace. Tarif zapneme, jakmile platba dorazí na účet. Platbu kartou, Apple Pay a Google Pay připravujeme. Dotazy na <a href="mailto:kontakt@krafto.cz">kontakt@krafto.cz</a>.</p>
    </section>
    <p class="muted small">Objednáním souhlasíte s ${LEGAL_LINK}. Předplatné se samo neobnovuje a první platbu za tarif na požádání do 14 dnů vrátíme.</p>
    ${b.canBuyPacks && !cur.expired ? `<section class="section">
      <h2>Dokoupit AI dotazy</h2>
      <p class="muted">Dokoupené dotazy se čerpají až po vyčerpání měsíčního limitu tarifu a nepropadají.${cur.aiExtra ? ` Teď máte ${cur.aiExtra} dokoupených.` : ''}</p>
      <div class="row">${b.packs.map((k) => `<button type="button" data-act="orderPack" data-pack="${esc(k.id)}">${k.calls} dotazů za ${kc(k.price)}</button>`).join('')}</div>
    </section>` : ''}
    ${b.orders.filter((o) => o.status === 'paid').length ? `<section class="section"><h2>Zaplacené platby</h2><ul class="list plain">
      ${b.orders.filter((o) => o.status === 'paid').map((o) => {
        const inv = o.invoice_id ? `, <a href="/api/billing/invoices/${esc(o.invoice_id)}/pdf" target="_blank" rel="noopener">faktura ${esc(o.invoice_no)}</a>` : '';
        return o.pack
          ? `<li>${esc(o.planName)}, zaplaceno ${dateCz(o.paid_at)}, ${kc(o.amount)}${inv}</li>`
          : `<li>${esc(o.planName)}, ${monthsCz(o.months)}: ${dateCz(o.period_from)} až ${dateCz(o.period_to)}, ${kc(o.amount)}${inv}</li>`;
      }).join('')}
    </ul></section>` : ''}
  `);
  if (pend && pend.payment.spayd) drawQr(pend.payment.spayd);
}

const PLAN_NAME = (k) => ({ start: 'Start', profi: 'Profi', tym: 'Tým' }[k] || k);

function payBox(o) {
  const pay = o.payment;
  return `<section class="section" id="payBox">
    <h2>Objednávka čeká na platbu</h2>
    ${IS_DEV ? '<div class="zero-note"><p><b>Testovací web: nic neplaťte.</b> Tarif zapne správce v adminu, části Předplatné.</p></div>' : ''}
    <p>${esc(o.planName)}${o.pack ? '' : ` na ${monthsCz(o.months)}`}${o.change === 'convert' ? ', zbytek současného tarifu přepočítáme na dny' : ''}. ${pay.configured ? 'Zaplaťte převodem nebo naskenujte QR kód v bankovní aplikaci.' : 'Platební údaje vám pošleme e-mailem, variabilní symbol je níže.'}</p>
    <div class="pay">
      <dl>
        <dt>Částka</dt><dd>${kc(o.amount)}</dd>
        ${pay.configured ? `<dt>Účet</dt><dd>${esc(pay.account)}</dd>` : ''}
        <dt>Variabilní symbol</dt><dd>${esc(o.vs)}</dd>
      </dl>
      ${pay.spayd && !IS_DEV ? '<div class="qr" id="qr" aria-label="QR kód pro platbu"></div>' : ''}
    </div>
    <div class="row" style="margin-top:14px"><button type="button" class="quiet" data-act="cancelOrder" data-id="${esc(o.id)}">Zrušit objednávku</button></div>
  </section>`;
}

async function drawQr(text) {
  try {
    await loadQrLib();
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const box = $('#qr');
    if (box) box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'QR platba' });
  } catch { const box = $('#qr'); if (box) box.remove(); }
}

async function orderPack(btn) {
  const k = S.billing.packs.find((x) => x.id === btn.dataset.pack);
  if (!confirm(`Dokoupit ${k.calls} AI dotazů za ${kc(k.price)}?`)) return;
  busy(btn, true, 'Objednávám…');
  try {
    await api('POST', '/api/billing/order', { pack: k.id });
    await viewBilling();
    const box = $('#payBox'); if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toastOk('Objednávka vytvořena. Dotazy přičteme, jakmile platba dorazí.');
  } catch (e) { toast(e.message); busy(btn, false); }
}

// Jiný tarif uprostřed zaplaceného období: řemeslník si vybere, co se zbytkem. Čísla počítá server.
function openChangeDialog(pl, m, opt) {
  let dlg = $('#planDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'planDlg'; dlg.className = 'dlg'; document.body.appendChild(dlg); }
  const dny = (n) => pocet(n, 'den', 'dny', 'dní');
  const rest = opt.rest.map((r) => `${dny(r.days)} tarifu ${PLAN_NAME(r.plan)}`).join(' a ');
  const names = opt.rest.map((r) => PLAN_NAME(r.plan)).join(' a ');
  const first = opt.keep[0].plan === pl.id;
  const plan = opt.keep.map((s, i) => `${i ? 'potom ' : ''}${PLAN_NAME(s.plan)} do ${dateCz(s.to)}`).join(', ');
  const c = opt.convert;
  dlg.innerHTML = `<form data-form="changePlan" method="dialog" novalidate data-plan="${esc(pl.id)}" data-m="${m}">
    <h2>${esc(pl.name)} na ${monthsCz(m)} za ${kc(pl.prices[m])}</h2>
    <p>Ještě máte zaplaceno ${esc(rest)}. Co s nimi?</p>
    <label class="pick"><input type="radio" name="change" value="keep" checked><span><b>${first ? `Pozastavit ${esc(names)} a nechat na potom` : `Nejdřív využít ${esc(names)}`}</b>
      ${esc(plan)}. O žádný den nepřijdete.</span></label>
    ${c ? `<label class="pick"><input type="radio" name="change" value="convert"><span><b>Přepočítat na dny tarifu ${esc(pl.name)}</b>
      Zbytek má hodnotu ${kc(c.credit)}, to je ${dny(c.creditDays)} tarifu ${esc(pl.name)} navíc. ${esc(pl.name)} poběží hned a do ${dateCz(c.until)}, ${esc(names)} tím skončí.</span></label>`
    : `<p class="muted small">Přepočítat zbytek na dny teď nejde, protože u něj nemáme zaplacenou částku.</p>`}
    <p class="muted small">Data platí, když platba dorazí dnes. Později se posunou o dny, které mezitím využijete. AI dotazy: ${pl.aiMonth} měsíčně, když poběží ${esc(pl.name)}. Tarif se sám neobnovuje.</p>
    <p class="err" id="planErr" role="alert"></p>
    <div class="row"><button type="button" class="quiet" data-act="closePlanDlg">Zrušit</button><button class="primary" type="submit">Objednat za ${kc(pl.prices[m])}</button></div>
  </form>`;
  dlg.showModal();
}

async function sendOrder(body) {
  await api('POST', '/api/billing/order', body);
  const period = S.billing.period;
  await viewBilling();
  S.billing.period = period;
  const box = $('#payBox'); if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  toastOk('Objednávka vytvořena. Platební údaje jsme poslali i e-mailem.');
}

async function submitChange(f) {
  const btn = $('button[type=submit]', f);
  busy(btn, true, 'Objednávám…');
  try {
    await sendOrder({ plan: f.dataset.plan, months: Number(f.dataset.m), change: new FormData(f).get('change') });
    $('#planDlg').close();
  } catch (e) { $('#planErr').textContent = e.message; busy(btn, false); }
}

async function orderPlan(btn) {
  const pl = S.billing.plans.find((x) => x.id === btn.dataset.plan);
  const m = S.billing.period;
  const opt = S.billing.change && S.billing.change[pl.id][m];
  if (opt) { openChangeDialog(pl, m, opt); return; }
  if (!confirm(`Objednat tarif ${pl.name}?\n\nDélka: ${monthsCz(m)}\nDotazy na AI: ${pl.aiMonth} měsíčně\nCelkem k úhradě: ${kc(pl.prices[m])}\n\nTarif zapneme po připsání platby. Sám se neobnovuje.\nPrvní platbu na požádání do 14 dnů vrátíme.`)) return;
  busy(btn, true, 'Objednávám…');
  try {
    await sendOrder({ plan: pl.id, months: m });
  } catch (e) { toast(e.message); busy(btn, false); }
}

// ---------- Oznámení o údržbě ----------
async function loadNotice() {
  if (S.noticeLoaded) return;
  S.noticeLoaded = true;
  try {
    const r = await fetch('/api/status', { credentials: 'same-origin' }).then((x) => x.json());
    // Tečka u odkazu „Stav služeb“ v liště: zelená = vše funguje, oranžová = údržba nebo omezení, červená = výpadek.
    const dot = $('#svcLink .dot'), txt = $('#svcText');
    if (dot) dot.className = `dot ${r.overall || ''}`;
    if (txt) txt.textContent = { ok: 'Vše funguje', degraded: 'Omezení', maintenance: 'Údržba', down: 'Výpadek' }[r.overall] || 'Stav služeb';
    const soon = Date.now() + 48 * 3600000;
    const n = r.notices.find((x) => x.phase === 'active' && x.kind !== 'info')
      || r.notices.find((x) => x.phase === 'upcoming' && x.kind === 'maintenance' && x.starts <= soon);
    const bar = $('#noticeBar');
    if (!n || !bar) return;
    const when = (t) => new Date(t).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
    bar.className = `notice-bar${n.kind === 'incident' ? ' incident' : ''}`;
    bar.innerHTML = `<b>${n.kind === 'maintenance' ? (n.phase === 'active' ? 'Probíhá údržba' : `Plánovaná údržba ${when(n.starts)}${n.ends ? `–${new Date(n.ends).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}` : ''}`) : 'Potíže se službou'}:</b>
      <span>${esc(n.title)}</span> <a href="/status" target="_blank" rel="noopener">Podrobnosti</a>`;
    bar.hidden = false;
  } catch { /* stav služby není kritický */ }
}

// ---------- Admin: záložky ----------
function adminTabs(active) {
  const pending = S.adminPending || 0;
  const tabs = [['ucty', 'Účty', '#/admin'], ['ozvat', 'Komu se ozvat', '#/admin/ozvat'], ['predplatne', 'Předplatné', '#/admin/predplatne'], ['fakturace', 'Fakturace', '#/admin/fakturace'], ['vydaje', 'Výdaje', '#/admin/vydaje'], ['podpora', 'Podpora', '#/admin/podpora'], ['grafy', 'Grafy', '#/admin/grafy'], ['stav', 'Stav služby', '#/admin/stav']];
  return `<nav class="subtabs" aria-label="Správa">${tabs.map(([k, l, h]) => `<a href="${h}" ${k === active ? 'aria-current="page"' : ''}>${l}${k === 'predplatne' && pending ? `<span class="count">${pending}</span>` : ''}${k === 'podpora' && S.me.openTickets ? `<span class="count">${S.me.openTickets}</span>` : ''}</a>`).join('')}</nav>`;
}

async function viewAdmin(sub, id) {
  if (sub === 'predplatne') return viewAdminBilling();
  if (sub === 'podpora') return id ? viewAdminTicket(id) : viewAdminTickets();
  if (sub === 'fakturace') return viewAdminInvoicing();
  if (sub === 'grafy') return viewAdminStats();
  if (sub === 'stav') return viewAdminStatus();
  if (sub === 'ozvat') return viewAdminOutreach();
  if (sub === 'vydaje') return viewExpenses(true);
  if (sub === 'ucet' && id) return viewAdminAccount(id);
  return viewAdminAccounts();
}

async function viewAdminBilling() {
  const [r, t] = await fresh(Promise.all([api('GET', '/api/admin/subscriptions'), api('GET', '/api/admin/tenant-names')]));
  S.adminSubs = r;
  S.adminPending = r.subscriptions.filter((x) => x.status === 'pending').length;
  const st = { pending: 'Čeká na platbu', paid: 'Zaplaceno', cancelled: 'Zrušeno' };
  render(`
    ${adminTabs('predplatne')}
    <div class="head"><div><h1>Předplatné</h1><p class="muted">Po připsání platby klikněte na Zaplaceno: tarif se zapne a prodlouží. Platbu mimo objednávku zadáte dole.</p></div></div>
    <section class="section"><div class="table-wrap"><table class="admin-table">
      <thead><tr><th>Účet</th><th>Tarif</th><th class="right">Částka</th><th>VS</th><th>Stav</th><th>Období</th><th></th></tr></thead>
      <tbody>${r.subscriptions.length ? r.subscriptions.map((x) => `<tr>
        <td><b>${esc(x.tenant_name)}</b><br><span class="muted small">${esc(x.email || '')}, ${dateCz(x.created)}</span></td>
        <td>${esc(x.planName)}${x.pack ? '' : `, ${monthsCz(x.months)}`}</td>
        <td class="right num">${kc(x.amount)}</td>
        <td class="num">${esc(x.vs)}</td>
        <td><span class="status ${x.status === 'paid' ? 'prijata' : x.status === 'cancelled' ? 'zamitnuta' : ''}">${st[x.status]}</span>${x.source === 'manual' ? '<br><span class="muted small">zadáno ručně</span>' : ''}</td>
        <td class="small">${x.period_from ? `${dateCz(x.period_from)} až ${dateCz(x.period_to)}` : '–'}</td>
        <td><div class="row">${x.status === 'pending' ? `<button data-act="subPaid" data-id="${esc(x.id)}">Zaplaceno</button><button class="quiet" data-act="subCancel" data-id="${esc(x.id)}">Zrušit</button>` : ''}</div></td>
      </tr>`).join('') : '<tr><td colspan="7" class="muted">Zatím žádné objednávky.</td></tr>'}</tbody></table></div></section>
    <form class="section" data-form="manualSub">
      <h2>Zadat platbu ručně</h2>
      <div class="grid">
        <label>Účet<select name="tenant_id">${t.tenants.map((x) => `<option value="${esc(x.id)}">${esc(x.name)} (${esc(x.email || '')})</option>`).join('')}</select></label>
        <label>Tarif<select name="plan">${Object.entries(r.plans).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}</select></label>
        <label>Délka<select name="months">${PERIODS.map(([m, l]) => `<option value="${m}">${l === 'Měsíčně' ? '1 měsíc' : l === 'Ročně' ? '12 měsíců' : l}</option>`).join('')}</select></label>
        <label>Částka v Kč<input name="amount" inputmode="numeric" placeholder="podle ceníku"></label>
      </div>
      <div class="row"><button class="primary" type="submit">Uložit platbu a zapnout tarif</button></div>
    </form>`);
}

// ---------- Admin: fakturace ----------
const MONTHS_CZ = ['led', 'úno', 'bře', 'dub', 'kvě', 'čer', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];

async function viewAdminInvoicing(year) {
  const r = await fresh(api('GET', `/api/admin/invoicing${year ? `?year=${encodeURIComponent(year)}` : ''}`));
  S.adminInv = r;
  const sup = r.supplier;
  const inc = r.income;
  const max = Math.max(1, ...inc.months);
  const ready = r.ready
    ? (r.unbilled ? `<div class="plan-note"><p><b>${r.unbilled} ${r.unbilled === 1 ? 'zaplacená platba nemá' : 'zaplacené platby nemají'} fakturu.</b> Vystavíte je jedním kliknutím, číslují se podle data vystavení.</p><div class="row"><button class="primary" data-act="invIssue">Vystavit faktury</button></div></div>` : '')
    : `<div class="plan-note"><p><b>Faktury se zatím nevystavují.</b> Doplňte dole údaje dodavatele včetně IČO. Pak se faktura vystaví sama při potvrzení platby a starší platby vystavíte jedním tlačítkem.${r.unbilled ? ` Bez faktury je teď ${r.unbilled} ${r.unbilled === 1 ? 'platba' : r.unbilled < 5 ? 'platby' : 'plateb'}.` : ''}</p></div>`;
  render(`
    ${adminTabs('fakturace')}
    <div class="head"><div><h1>Fakturace</h1><p class="muted">Kdo co předplatil, příjmy podle data platby a faktury Krafta pro účetní.</p></div>
      <div class="row"><label class="inline">Rok <select id="invYear">${r.years.map((y) => `<option ${y === r.year ? 'selected' : ''}>${esc(y)}</option>`).join('')}</select></label></div></div>
    ${ready}
    <section class="section">
      <h2>Příjmy ${esc(r.year)}: ${kc(inc.total)}</h2>
      <div class="inv-months">${inc.months.map((v, i) => `<div title="${MONTHS_CZ[i]}: ${kc(v)}"><i style="height:${(v / max * 100).toFixed(1)}%"></i><span>${MONTHS_CZ[i]}</span></div>`).join('')}</div>
      ${inc.byProduct.length ? `<p class="muted small">${inc.byProduct.map(([k, v]) => `${esc(k)}: ${kc(v)}`).join(' · ')}</p>` : '<p class="muted small">V tomto roce zatím žádná zaplacená platba.</p>'}
    </section>
    <section class="section">
      <h2>Kdo co předplatil</h2>
      <div class="table-wrap"><table class="admin-table">
        <thead><tr><th>Účet</th><th>Tarif teď</th><th class="right">Zaplaceno celkem</th><th>Poslední platba</th></tr></thead>
        <tbody>${r.customers.length ? r.customers.map((c) => `<tr>
          <td><b>${esc(c.name)}</b><br><span class="muted small">${esc(c.email || '')}</span>
            <details class="inv-pay"><summary>${c.count} ${c.count === 1 ? 'platba' : c.count < 5 ? 'platby' : 'plateb'}</summary><ul>${c.payments.map((p) => `<li>${dateCz(p.paid)}: ${esc(p.product)}${p.pack ? '' : `, ${monthsCz(p.months)}`} za ${kc(p.amount)}${p.source === 'manual' ? ' (zadáno ručně)' : ''}${p.invoice_id ? `, <a href="/api/admin/invoicing/${esc(p.invoice_id)}/pdf" target="_blank" rel="noopener">${esc(p.invoice_no)}</a>` : ', bez faktury'}</li>`).join('')}</ul></details></td>
          <td>${esc(c.planName)}${c.until ? `<br><span class="muted small">do ${dateCz(c.until)}${planThen(c) ? `, ${planThen(c)}` : ''}</span>` : ''}${c.aiExtra ? `<br><span class="muted small">+${c.aiExtra} AI dotazů</span>` : ''}</td>
          <td class="right num">${kc(c.total)}</td>
          <td>${dateCz(c.last)}</td>
        </tr>`).join('') : '<tr><td colspan="4" class="muted">Zatím nikdo nic nezaplatil.</td></tr>'}</tbody></table></div>
    </section>
    <section class="section">
      <div class="row between"><h2>Faktury ${esc(r.year)}</h2>${r.invoices.length ? `<a class="btn" href="/api/admin/invoicing/export?year=${esc(r.year)}" download>Stáhnout pro účetní (CSV)</a>` : ''}</div>
      <div class="table-wrap"><table class="admin-table">
        <thead><tr><th>Číslo</th><th>Vystaveno</th><th>Odběratel</th><th>Položka</th><th class="right">Částka</th><th></th></tr></thead>
        <tbody>${r.invoices.length ? r.invoices.map((x) => `<tr>
          <td class="num"><b>${esc(x.number)}</b></td><td>${dateCz(x.issued)}</td>
          <td>${esc(x.customer.name || '')}${x.customer.ico ? `<br><span class="muted small">IČO ${esc(x.customer.ico)}</span>` : ''}</td>
          <td class="small">${esc(x.item)}</td><td class="right num">${kc(x.amount)}</td>
          <td><a href="/api/admin/invoicing/${esc(x.id)}/pdf" target="_blank" rel="noopener">PDF</a></td>
        </tr>`).join('') : '<tr><td colspan="6" class="muted">V tomto roce zatím žádné faktury.</td></tr>'}</tbody></table></div>
    </section>
    <form class="section" data-form="invSupplier">
      <h2>Údaje dodavatele na fakturách</h2>
      <p class="muted small">Na faktuře se ukládají v okamžiku vystavení, pozdější změna starší faktury nepřepíše.</p>
      <div class="grid">
        <label>Jméno nebo název<input name="name" value="${esc(sup.name)}" autocomplete="off"></label>
        <label>IČO<input name="ico" value="${esc(sup.ico)}" inputmode="numeric" placeholder="8 číslic"></label>
        <label>Ulice a číslo<input name="street" value="${esc(sup.street)}"></label>
        <label>PSČ<input name="zip" value="${esc(sup.zip)}" inputmode="numeric"></label>
        <label>Obec<input name="city" value="${esc(sup.city)}"></label>
        <label>Číslo účtu<input name="account" value="${esc(sup.account)}"></label>
        <label>E-mail<input name="email" value="${esc(sup.email)}" placeholder="kontakt@krafto.cz"></label>
        <label>Poznámka pod fakturou<input name="note" value="${esc(sup.note)}"></label>
      </div>
      <div class="row"><button class="primary" type="submit">Uložit údaje</button></div>
    </form>`);
}



// ---------- Přihlášení telefonu QR kódem ----------
// Počítač ukáže QR s jednorázovým kódem (5 minut). Telefon ho otevře, přihlásí se do stejného účtu
// a rovnou ukáže danou nabídku.
async function openPhoneQr(quoteId) {
  let dlg = $('#qrDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'qrDlg'; dlg.className = 'dlg'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<form method="dialog" class="qr-dlg">
    <h2>${quoteId ? 'Otevřít nabídku v mobilu' : 'Přihlásit telefon'}</h2>
    <p>Naskenujte kód fotoaparátem telefonu. Telefon se přihlásí jako <b>${esc(S.me.user.email)}</b>${quoteId ? ' a otevře tuhle nabídku' : ''}.</p>
    <div class="qr-big" id="phoneQr" aria-label="QR kód pro přihlášení telefonu"><span class="spinner" aria-hidden="true"></span></div>
    <p class="muted small" id="phoneQrNote">Kód platí 5 minut a jde použít jen jednou. Neukazujte ho nikomu jinému, přihlásil by se do vašeho účtu.</p>
    <div class="row"><button type="button" data-act="phoneQr" data-id="${esc(quoteId)}">Nový kód</button><button type="button" class="primary" data-act="closeDlg">Hotovo</button></div>
  </form>`;
  if (!dlg.open) dlg.showModal();
  clearInterval(S.qrTimer);
  try {
    const [r] = await Promise.all([api('POST', '/api/auth/device-link'), loadQrLib()]);
    const url = `${location.origin}/app#/qr/${r.token}${quoteId ? `/${encodeURIComponent(quoteId)}` : ''}`;
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    $('#phoneQr').innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true, alt: 'QR kód pro přihlášení telefonu' });
    const end = Date.now() + r.expiresIn * 1000;
    const tick = () => {
      const left = Math.floor((end - Date.now()) / 1000);
      const note = $('#phoneQrNote');
      if (!note || !dlg.open) { clearInterval(S.qrTimer); return; }
      if (left <= 0) {
        clearInterval(S.qrTimer);
        $('#phoneQr').innerHTML = '<p class="muted">Kód vypršel. Klikněte na Nový kód.</p>';
        note.textContent = '';
      } else note.textContent = `Kód platí ještě ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} a jde použít jen jednou. Neukazujte ho nikomu jinému, přihlásil by se do vašeho účtu.`;
    };
    tick();
    S.qrTimer = setInterval(tick, 1000);
  } catch (e) {
    $('#phoneQr').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

async function deviceLogin(token, quoteId) {
  // Kód hned zmizí z adresy, aby nezůstal v historii prohlížeče.
  const next = quoteId && /^[\w-]{1,80}$/.test(quoteId) ? `#/nabidka/${quoteId}` : '#/nabidky';
  history.replaceState(null, '', `/app${next}`);
  try {
    await api('POST', '/api/auth/device', { token });
    S.me = null;
    toastOk('Telefon je přihlášený.');
  } catch (e) {
    toast(e.message);
  }
  router();
}

// ---------- Podpora (tikety) ----------
const TK_CLASS = { nova: 'wait', odpovezeno: 'answered', uzavreno: 'solved' };
const TK_CATS = [['dotaz', 'Dotaz', 'Nevím, jak něco udělat'], ['chyba', 'Něco nefunguje', 'Chyba nebo divné chování'], ['platby', 'Platby a faktury', 'Tarif, platba, doklad'], ['napad', 'Nápad', 'Co by se v Kraftu hodilo']];
const tkStatus = (st, statuses) => `<span class="tk-status ${TK_CLASS[st] || ''}">${esc((statuses && statuses[st]) || st)}</span>`;
const tkWhen = (ms) => new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const tkCount = (n) => `${n} ${n === 1 ? 'zpráva' : n > 1 && n < 5 ? 'zprávy' : 'zpráv'}`;

// Počet nepřečtených odpovědí u tlačítka Podpora v liště.
function helpCount() {
  const a = $('.bar .help');
  if (!a) return;
  const n = (S.me && S.me.unreadTickets) || 0;
  let c = $('.count', a);
  if (n && !c) { c = document.createElement('span'); c.className = 'count'; a.append(c); }
  if (c) { if (n) c.textContent = n; else c.remove(); }
  a.setAttribute('aria-label', n ? `Podpora, nové odpovědi: ${n}` : 'Podpora');
}

function tkThread(messages, fileUrl, me, initials) {
  return `<div class="thread">${messages.map((m) => {
    const adm = m.author === 'admin';
    return `<article class="msg ${adm ? 'admin' : 'user'}">
      <span class="ava" aria-hidden="true">${adm ? 'K' : esc(initials)}</span>
      <div class="msg-body"><header><b>${adm ? 'Krafto podpora' : esc(me)}</b><time>${tkWhen(m.created)}</time></header>
      <p>${esc(m.body)}</p>
      ${m.file_id ? `<a class="shot" href="${fileUrl(m.file_id)}" target="_blank" rel="noopener"><img src="${fileUrl(m.file_id)}" alt="Přiložený obrázek" loading="lazy"></a>` : ''}</div>
    </article>`;
  }).join('')}</div>`;
}

// Boční panel s údaji o požadavku (stejný pro řemeslníka i správce).
const tkInfo = (rows, extra = '') => `<aside class="section tk-info"><h2>Údaje</h2><dl>${rows.filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>${extra}</aside>`;

// ---------- Postup: jak s Kraftem pracovat (texty a snímky jen pro přihlášené, src/guide.js) ----------
async function viewGuide(id) {
  if (!S.guide) S.guide = (await fresh(api('GET', '/api/guide'))).steps;
  const steps = S.guide.filter((x) => !x.need || may(x.need));
  const src = (n) => (n.startsWith('/') ? n : `/api/guide/img/${encodeURIComponent(n)}`);
  render(`<div class="guide">
    <h1>Postup</h1>
    <p class="lead">Od prázdného účtu k zaplacené faktuře. Snímky jsou z telefonu. Na počítači je to stejné, jen menu je nahoře.</p>
    <nav class="guide-nav" aria-label="Kroky postupu"><ol>${steps.map((x) => `<li><a href="#/postup/${esc(x.id)}">${esc(x.title)}</a></li>`).join('')}</ol></nav>
    <ol class="guide-steps">${steps.map((x) => `<li id="postup-${esc(x.id)}" class="n${x.images.length}">
      <div class="guide-text"><h2 tabindex="-1">${esc(x.title)}</h2>
        <ul>${x.text.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
        ${x.tip ? `<p class="guide-tip">${esc(x.tip)}</p>` : ''}
        ${x.link ? `<a class="btn" href="${esc(x.link[0])}">${esc(x.link[1])}</a>` : ''}</div>
      ${x.images.length ? `<div class="guide-shots" ${x.images.length > 1 ? `tabindex="0" role="region" aria-label="Snímky: ${esc(x.title)}"` : ''}>${x.images.map(([n, alt]) => `<figure><img src="${esc(src(n))}" width="280" height="606" loading="lazy" alt="${esc(alt)}"></figure>`).join('')}</div>` : ''}
    </li>`).join('')}</ol>
  </div>`);
  const el = id && document.getElementById(`postup-${id}`);
  if (el) { el.scrollIntoView(); $('h2', el).focus({ preventScroll: true }); }
}

async function viewSupport(id) {
  if (id === 'novy') return viewNewTicket();
  if (id) return viewTicket(id);
  S.tk = await fresh(api('GET', '/api/tickets'));
  S.tkFilter = 'open';
  S.me.unreadTickets = S.tk.tickets.filter((t) => t.unread).length;
  helpCount();
  render(`
    <div class="head"><div><h1>Podpora</h1><p class="muted">Napište nám, když něco nefunguje nebo nevíte, jak dál. Odpověď přijde na e-mail a najdete ji i tady. Jak s Kraftem pracovat krok za krokem, ukazuje <a href="#/postup">Postup</a>.</p></div>
      <a class="btn primary" href="#/podpora/novy">Nový požadavek</a></div>
    <div id="tkList"></div>
    <section class="section faq">
      <h2>Časté otázky</h2>
      <details id="eet">
        <summary>Musím platby z Krafta evidovat v EET 2.0?</summary>
        <p>Od 1. 1. 2027 se v EET 2.0 evidují platby, které zákazník zaplatí při osobním kontaktu: hotově, kartou nebo QR kódem přímo na místě. Fakturu, kterou zákazník zaplatí převodem později, třeba z domova, evidovat nemusíte. Když ale QR kód z faktury naskenuje přímo u vás na zakázce, jde o evidovanou tržbu. Krafto tržby do EET neposílá, zaevidujete je pokladnou nebo státní aplikací MOJE EET. Živnostníci v 1. pásmu paušální daně s příjmy do 1 milionu Kč si mohou zvolit režim EET OFF a tržby neevidovat. Leden 2027 je zkušební měsíc. Zda se vás EET týká, ověřte s účetní nebo na <a href="https://eet.gov.cz" target="_blank" rel="noopener">eet.gov.cz</a>.</p>
      </details>
    </section>`);
  tkRenderList();
}

function tkRenderList() {
  const box = $('#tkList');
  if (!box) return;
  const { tickets, statuses, categories } = S.tk;
  const open = tickets.filter((t) => t.status !== 'uzavreno' || t.unread), done = tickets.filter((t) => !open.includes(t));
  const list = S.tkFilter === 'done' ? done : open;
  if (!tickets.length) {
    box.innerHTML = `<section class="section tk-empty"><h2>Zatím jste nám nepsali</h2><p class="muted">Vaše požadavky a naše odpovědi budou pohromadě tady.</p></section>`;
    return;
  }
  const tab = (k, l, n) => `<button type="button" data-act="tkFilter" data-k="${k}" aria-pressed="${S.tkFilter === k}">${l} <span>${n}</span></button>`;
  box.innerHTML = `<section class="section tk-box">
    <div class="tk-filter" role="group" aria-label="Které požadavky zobrazit">${tab('open', 'Otevřené', open.length)}${tab('done', 'Vyřešené', done.length)}</div>
    ${list.length ? `<ul class="tk-list">${list.map((t) => `<li><a href="#/podpora/${esc(t.id)}" class="${t.unread ? 'unread' : ''}">
      <span class="t"><b>${esc(t.subject)}</b><small>#${t.number}, ${esc(categories[t.category] || '')}</small></span>
      <span class="s">${t.unread ? '<span class="tk-new">Nová odpověď</span>' : tkStatus(t.status, statuses)}</span>
      <time>${tkWhen(t.updated)}</time></a></li>`).join('')}</ul>`
      : `<p class="muted tk-none">${S.tkFilter === 'done' ? 'Zatím nic vyřešeného.' : 'Nic otevřeného. Všechno je vyřešené.'}</p>`}
  </section>`;
}

function viewNewTicket() {
  render(`
    <p><a href="#/podpora">← Podpora</a></p>
    <div class="head"><div><h1>Nový požadavek</h1><p class="muted">Popište, co potřebujete. Čím víc podrobností, tím rychleji pomůžeme.</p></div></div>
    <form class="section tk-form" data-form="ticket" novalidate>
      <fieldset class="tk-cats"><legend>Čeho se to týká</legend>${TK_CATS.map(([k, l, d], i) => `<label><input type="radio" name="category" value="${k}" ${i === 0 ? 'checked' : ''}><span><b>${l}</b><small>${d}</small></span></label>`).join('')}</fieldset>
      <label>Předmět<input id="tkSubject" name="subject" maxlength="150" placeholder="Např. nejde nahrát ceník" required></label>
      <label>Popis<textarea id="tkBody" name="body" rows="7" maxlength="5000" placeholder="Co jste dělali, co se stalo a co jste čekali."></textarea></label>
      <div class="grid">
        ${filePick({ id: 'tkFile', label: 'Snímek obrazovky (nepovinné)', title: 'Přidat snímek', hint: 'Klikněte sem, nebo obrázek přetáhněte.', accept: 'image/*' })}
        <label>E-mail pro odpověď<input id="tkEmail" name="email" type="email" autocomplete="email" value="${esc(S.me.user.email)}" required></label>
      </div>
      <div class="row"><button class="primary" type="submit">Odeslat požadavek</button><a class="btn quiet" href="#/podpora">Zrušit</a></div>
    </form>`);
}

async function viewTicket(id) {
  const r = await fresh(api('GET', `/api/tickets/${encodeURIComponent(id)}`));
  const t = r.ticket;
  if (t.unread) { S.me.unreadTickets = Math.max(0, (S.me.unreadTickets || 0) - 1); helpCount(); }
  const done = t.status === 'uzavreno';
  const waiting = t.status === 'nova';
  render(`
    <p><a href="#/podpora">← Podpora</a></p>
    <div class="head"><div><h1>${esc(t.subject)}</h1><p class="muted">${waiting ? `Zprávu máme. Odpověď pošleme na ${esc(t.email)} a uvidíte ji i tady.` : done ? 'Požadavek je vyřešený. Když napíšete znovu, zase ho otevřeme.' : 'Odpověděli jsme vám. Když to nestačí, napište nám dál.'}</p></div></div>
    <div class="tk-detail">
      <div>
        <section class="section">${tkThread(r.messages, (f) => `/api/files/${esc(f)}`, 'Vy', (S.me.user.email[0] || '?').toUpperCase())}</section>
        <form class="section tk-form" data-form="ticketMsg" data-id="${esc(t.id)}" novalidate>
          <label>${done ? 'Napsat znovu' : waiting ? 'Doplnit zprávu' : 'Odpovědět'}<textarea id="tkMsg" name="body" rows="4" maxlength="5000"></textarea></label>
          ${filePick({ id: 'tkMsgFile', label: 'Snímek obrazovky (nepovinné)', title: 'Přidat snímek', hint: 'Klikněte sem, nebo obrázek přetáhněte.', accept: 'image/*' })}
          <div class="row"><button class="primary" type="submit">Odeslat</button></div>
        </form>
      </div>
      ${tkInfo([['Stav', tkStatus(t.status, r.statuses)], ['Číslo', `#${t.number}`], ['Týká se', esc(r.categories[t.category] || '')], ['Založeno', tkWhen(t.created)], ['Poslední změna', tkWhen(t.updated)], ['Odpověď na', esc(t.email)]],
        done ? '' : `<button type="button" data-act="tkResolve" data-id="${esc(t.id)}">Označit za vyřešené</button>`)}
    </div>`);
}

// Formulář tiketu: obrázek se zmenší v prohlížeči, přidá se stránka, ze které řemeslník přišel, a prohlížeč.
async function ticketData(f) {
  const fd = new FormData();
  for (const k of ['subject', 'email', 'body']) { const el = f.elements[k]; if (el) fd.append(k, el.value); }
  if (f.elements.category) fd.append('category', f.elements.category.value);
  const file = f.elements.file && f.elements.file.files[0];
  if (file) {
    const cv = await loadCanvas(file, 2000);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    fd.append('file', blob, (file.name || 'snimek').replace(/\.\w+$/, '') + '.jpg');
  }
  fd.append('context', `stránka ${S.lastPage || '-'}; ${innerWidth}×${innerHeight}; ${navigator.userAgent}`.slice(0, 500));
  return fd;
}

async function submitTicket(f, kind) {
  const btn = $('button[type=submit]', f);
  busy(btn, true, 'Odesílám…');
  try {
    if (kind === 'ticket') {
      const r = await api('POST', '/api/tickets', await ticketData(f));
      toastOk(`Požadavek #${r.ticket.number} je odeslaný. Odpovíme e-mailem.`);
      location.hash = `#/podpora/${r.ticket.id}`;
    } else {
      await api('POST', `/api/tickets/${f.dataset.id}/messages`, await ticketData(f));
      toastOk('Zpráva odeslaná.');
      viewTicket(f.dataset.id);
    }
  } catch (e) { toast(e.message); busy(btn, false); }
}

// ---------- Admin: podpora ----------
async function viewAdminTickets() {
  const r = await fresh(api('GET', '/api/admin/tickets'));
  S.me.openTickets = r.tickets.filter((t) => t.status === 'nova').length;
  render(`
    ${adminTabs('podpora')}
    <div class="head"><div><h1>Podpora</h1><p class="muted">Nahoře tikety, které čekají na odpověď. Odpověď odejde e-mailem na adresu z tiketu a řemeslník ji uvidí i v aplikaci.</p></div></div>
    <section class="section">${r.tickets.length ? `<ul class="list">${r.tickets.map((t) => `<li><a class="item" href="#/admin/podpora/${esc(t.id)}">
      <span class="no">#${t.number}</span><span class="who">${esc(t.subject)}</span><span class="sum">${tkStatus(t.status, r.statuses)}</span>
      <span class="meta">${esc(t.tenant_name)}, ${esc(t.email)}, ${esc(r.categories[t.category] || '')}, ${tkCount(t.messages)}, ${tkWhen(t.updated)}</span></a></li>`).join('')}</ul>`
      : '<p class="muted">Zatím žádné tikety.</p>'}</section>`);
}

async function viewAdminTicket(id) {
  const r = await fresh(api('GET', `/api/admin/tickets/${encodeURIComponent(id)}`));
  const t = r.ticket;
  render(`
    ${adminTabs('podpora')}
    <p><a href="#/admin/podpora">← Všechny tikety</a></p>
    <div class="head"><div><h1>${esc(t.subject)}</h1></div></div>
    <div class="tk-detail">
      <div>
        <section class="section">${tkThread(r.messages, (f) => `/api/admin/ticket-files/${esc(f)}`, t.tenant_name, (t.email[0] || '?').toUpperCase())}</section>
        <form class="section tk-form" data-form="tkReply" data-id="${esc(t.id)}" novalidate>
          <label>Text odpovědi<textarea id="tkReply" name="body" rows="6" placeholder="Dobrý den, …"></textarea></label>
          <label class="check"><input id="tkClose" type="checkbox" name="close"> Po odeslání označit za vyřešené</label>
          <div class="row"><button class="primary" type="submit">Odeslat odpověď e-mailem</button></div>
        </form>
      </div>
      ${tkInfo([['Stav', tkStatus(t.status, r.statuses)], ['Číslo', `#${t.number}`], ['Týká se', esc(r.categories[t.category] || '')], ['Účet', esc(t.tenant_name)], ['Tarif', esc(({ free: 'Zkušební', tester: 'Tester' })[t.plan] || PLAN_NAME(t.plan))],
        ['Odpověď na', esc(t.email)], ['Založeno', tkWhen(t.created)], ['Poslední změna', tkWhen(t.updated)], t.context && ['Odkud psal', `<span class="small">${esc(t.context)}</span>`]],
        t.status !== 'uzavreno' ? `<button type="button" data-act="tkStatus" data-id="${esc(t.id)}" data-status="uzavreno">Vyřešit bez odpovědi</button>` : `<button type="button" data-act="tkStatus" data-id="${esc(t.id)}" data-status="nova">Znovu otevřít</button>`)}
    </div>`);
}

// ---------- Admin: grafy ----------
const cz0 = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 });
// Čisté hodnoty osy: krok 1, 2 nebo 5 × 10^n, nejvýš 5 čar.
function axisTicks(max) {
  const raw = Math.max(1, max) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  // Počty i korunové částky jsou celá čísla, takže krok osy je aspoň 1.
  const step = Math.max(1, [1, 2, 5, 10].map((k) => k * p).find((k) => k >= raw));
  const top = step * Math.ceil(Math.max(1, max) / step);
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  return { top, ticks };
}

// Sloupcový graf v SVG: jedna nebo dvě řady, mřížka, popisky os, tooltip přes data-tip.
function barChart({ labels, series, unit = '', fmt = (v) => cz0.format(v) }) {
  const W = 440, H = 200, L = 46, R = 6, T = 14, B = 26;
  const pw = W - L - R, ph = H - T - B;
  const { top: max, ticks } = axisTicks(Math.max(...series.flatMap((s) => s.values)));
  const band = pw / labels.length;
  const n = series.length;
  const gap = 2;
  const bw = Math.min(24, (band * 0.7 - gap * (n - 1)) / n);
  const y = (v) => T + ph - (v / max) * ph;
  const bar = (x, v, cls) => {
    const h = Math.max(0, ph - (y(v) - T));
    if (h <= 0) return '';
    const r = Math.min(4, h, bw / 2), top = y(v), b = T + ph;
    return `<path class="mk ${cls}" d="M${x},${b} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + bw - r},${top} Q${x + bw},${top} ${x + bw},${top + r} L${x + bw},${b} Z"/>`;
  };
  const every = Math.ceil(labels.length / 5);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.name).join(', '))}">`;
  svg += `<g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>`;
  svg += ticks.map((v) => `<text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`).join('');
  labels.forEach((lab, i) => {
    const x0 = L + i * band + (band - (bw * n + gap * (n - 1))) / 2;
    const tip = series.map((s) => `${s.name}: ${fmt(s.values[i])}${unit}`).join('|');
    svg += `<g data-tip="${esc(lab)}|${esc(tip)}" tabindex="0"><rect class="hit" x="${L + i * band}" y="${T}" width="${band}" height="${ph}"/>`;
    series.forEach((s, k) => { svg += bar(x0 + k * (bw + gap), s.values[i], s.cls); });
    svg += '</g>';
    if (i % every === 0 || i === labels.length - 1) svg += `<text x="${L + i * band + band / 2}" y="${H - 8}" text-anchor="middle">${esc(lab)}</text>`;
  });
  // Popisek jen u poslední hodnoty první řady (aktuální období).
  const last = series[0].values[labels.length - 1];
  if (last > 0) {
    const x0 = L + (labels.length - 1) * band + (band - (bw * n + gap * (n - 1))) / 2;
    svg += `<text class="val" x="${x0 + bw / 2}" y="${y(last) - 5}" text-anchor="middle">${esc(fmt(last))}</text>`;
  }
  svg += '</svg>';
  const legend = n > 1 ? `<ul class="legend">${series.map((s, k) => `<li><i class="k${k + 1}"></i>${esc(s.name)}</li>`).join('')}</ul>` : '';
  const table = `<details><summary>Zobrazit jako tabulku</summary><div class="table-wrap"><table><thead><tr><th>Období</th>${series.map((s) => `<th class="right">${esc(s.name)}</th>`).join('')}</tr></thead>
    <tbody>${labels.map((lab, i) => `<tr><td>${esc(lab)}</td>${series.map((s) => `<td class="right num">${esc(fmt(s.values[i]))}${unit}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  return legend + svg + table;
}

async function viewAdminStats() {
  const r = await fresh(api('GET', '/api/admin/stats'));
  const t = r.totals;
  S.adminPending = t.pendingOrders;
  const wk = r.weeks.map((d) => { const x = new Date(`${d}T12:00:00`); return `${x.getDate()}. ${x.getMonth() + 1}.`; });
  const mo = r.months.map((m) => { const [yy, mm] = m.split('-'); return `${Number(mm)}/${yy.slice(2)}`; });
  const tile = (label, value, note) => `<div class="tile"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;
  const planRows = Object.entries(r.plans);
  render(`
    ${adminTabs('grafy')}
    <div class="head"><div><h1>Grafy</h1><p class="muted">Náklady na AI přepočtené kurzem ${nf.format(r.usdCzk)} Kč za dolar.</p></div></div>
    <div class="tiles">
      ${tile('Účty celkem', cz0.format(t.accounts), `${cz0.format(t.newMonth)} nových tento měsíc`)}
      ${tile('Platící', cz0.format(t.paying), `${cz0.format(t.testers)} testerů`)}
      ${tile('Tržby tento měsíc', kc(t.revenueMonth), `celkem ${kc(t.revenueTotal)}`)}
      ${tile('Náklady AI tento měsíc', kc(t.aiCostMonthCzk))}
      ${tile('Odeslané e-maily', cz0.format(t.mailsMonth), 'tento měsíc')}
      ${tile('Chyby serveru', cz0.format(t.errorsDay), 'za 24 hodin')}
    </div>
    ${t.pendingOrders ? `<p class="plan-note"><a href="#/admin/predplatne">${t.pendingOrders} ${t.pendingOrders === 1 ? 'objednávka čeká' : 'objednávky čekají'} na potvrzení platby</a></p>` : ''}
    <div class="charts">
      <section class="section chart"><h2>Tržby a náklady na AI</h2><p class="sub">Kč po měsících</p>
        ${barChart({ labels: mo, series: [{ name: 'Tržby', values: r.revenue, cls: 's1' }, { name: 'Náklady AI', values: r.aiCostCzk, cls: 's2' }], unit: ' Kč' })}</section>
      <section class="section chart"><h2>Nové účty</h2><p class="sub">Registrace po týdnech</p>
        ${barChart({ labels: wk, series: [{ name: 'Nové účty', values: r.registrations, cls: 's1' }] })}</section>
      <section class="section chart"><h2>Vytvořené nabídky</h2><p class="sub">Všechny účty po týdnech</p>
        ${barChart({ labels: wk, series: [{ name: 'Nabídky', values: r.quotes, cls: 's1' }] })}</section>
      <section class="section chart"><h2>Účty podle tarifu</h2><p class="sub">Aktuální stav</p>
        ${barChart({ labels: planRows.map(([k]) => r.planNames[k].replace(' (zdarma)', '')), series: [{ name: 'Účty', values: planRows.map(([, v]) => v), cls: 's1' }] })}</section>
    </div>`);
}

// Tooltip grafů (myš i klávesnice); text vkládáme přes textContent.
function showTip(el, x, y) {
  const tip = $('#tip');
  const [head, ...rows] = el.dataset.tip.split('|');
  tip.textContent = '';
  rows.forEach((row) => {
    const i = row.lastIndexOf(': ');
    const b = document.createElement('b'); b.textContent = row.slice(i + 2);
    const sp = document.createElement('span'); sp.textContent = `${row.slice(0, i)}, ${head}`;
    tip.append(b, sp);
  });
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - r.width - 8, x + 12)}px`;
  tip.style.top = `${Math.max(8, y - r.height - 12)}px`;
}
document.addEventListener('pointermove', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (el) showTip(el, e.clientX, e.clientY); else if (!$('#tip').hidden) $('#tip').hidden = true;
});
document.addEventListener('focusin', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (el) { const b = el.getBoundingClientRect(); showTip(el, b.left + b.width / 2, b.top + 20); }
});
document.addEventListener('focusout', () => { const t = $('#tip'); if (t) t.hidden = true; });

// ---------- Admin: stav služby ----------
const NOTICE_KIND = { maintenance: 'Plánovaná údržba', incident: 'Výpadek nebo potíže', info: 'Informace' };
const STATE_TXT = { ok: 'Funguje', degraded: 'Potíže', down: 'Nefunguje', off: 'Vypnuto', maintenance: 'Údržba' };

// Velikost databáze a fotek, zálohy a kolik z toho je v ceně Workers Paid.
const bytesTxt = (b) => (b == null ? '–' : b < 1048576 ? `${nf.format(Math.round(b / 102.4) / 10)} kB` : b < 1073741824 ? `${nf.format(Math.round(b / 104857.6) / 10)} MB` : `${nf.format(Math.round(b / 107374182.4) / 10)} GB`);
function storageSection(s, when) {
  const pct = (a, b) => (a == null || !b ? 0 : Math.max(1, Math.round((a / b) * 100)));
  const bk = { daily: 'Denní záloha', weekly: 'Týdenní záloha' };
  return `<section class="section">
    <h2>Úložiště a zálohy</h2>
    <div class="usage">
      <div><span class="muted small">Databáze (D1), v ceně 5 GB</span><b>${bytesTxt(s.dbBytes)}</b><div class="meter"><i style="width:${pct(s.dbBytes, s.included.dbBytes)}%"></i></div></div>
      <div><span class="muted small">Fotky (R2), ${s.filesCount} souborů, v ceně 10 GB</span><b>${bytesTxt(s.filesBytes)}</b><div class="meter"><i style="width:${pct(s.filesBytes, s.included.r2Bytes)}%"></i></div></div>
    </div>
    <ul class="list plain">${s.backups.map((b) => `<li><b>${bk[b.kind]}</b> <span class="muted">${b.size == null ? 'zatím není' : `${when(b.uploaded)}, ${bytesTxt(b.size)} (${esc(b.meta.rows || '?')} řádků)`}</span></li>`).join('')}</ul>
    <p class="muted small">Zálohy běží každou noc. Denní se přepíše každý den, týdenní jednou za 7 dní. D1 navíc umí vrátit databázi k libovolnému okamžiku za posledních 30 dní.</p>
    <div class="row"><button type="button" data-act="runBackup">Zálohovat teď</button></div>
  </section>`;
}

async function viewAdminStatus() {
  const [st, n, er, sto] = await fresh(Promise.all([fetch('/api/status').then((x) => x.json()), api('GET', '/api/admin/notices'), api('GET', '/api/admin/errors'), api('GET', '/api/admin/storage').catch(() => null)]));
  const when = (t) => new Date(t).toLocaleString('cs-CZ', { dateStyle: 'short', timeStyle: 'short' });
  const local = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };
  render(`
    ${adminTabs('stav')}
    <div class="head"><div><h1>Stav služby</h1><p class="muted">Veřejně na <a href="/status" target="_blank" rel="noopener">krafto.cz/status</a>. Probíhající údržba a výpadky se zobrazí i v aplikaci.</p></div></div>
    <section class="section">
      <h2>Teď</h2>
      <ul class="list plain">${st.components.map((c) => `<li><span class="state ${c.state}">${esc(c.name)}</span> <span class="muted">${STATE_TXT[c.state]}${c.note ? `, ${esc(c.note)}` : ''}</span></li>`).join('')}</ul>
    </section>
    ${sto ? aiBudget(sto.aiToday) + storageSection(sto, when) : ''}
    <section class="section">
      <h2>Poslední chyby serveru</h2>
      ${er.errors.length ? `<div class="table-wrap"><table><thead><tr><th>Kdy</th><th>Kde</th><th>Kód</th><th>Popis</th></tr></thead><tbody>
        ${er.errors.map((x) => `<tr><td class="small">${when(x.created)}</td><td class="small">${esc(x.path)}</td><td class="num">${x.status}</td><td class="small">${esc(x.message)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Žádné chyby.</p>'}
    </section>
    <form class="section" data-form="notice">
      <h2>Nové oznámení</h2>
      <div class="grid">
        <label>Typ<select name="kind">${Object.entries(NOTICE_KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label>Nadpis<input name="title" required placeholder="např. Aktualizace databáze"></label>
        <label>Začátek<input name="starts" type="datetime-local" value="${local(new Date(Date.now() + 86400000))}"></label>
        <label>Konec (nepovinné)<input name="ends" type="datetime-local"></label>
        <label class="wide">Popis pro zákazníky<textarea name="body" placeholder="Co se bude dít a co to pro zákazníky znamená."></textarea></label>
      </div>
      <div class="row"><button class="primary" type="submit">Zveřejnit oznámení</button></div>
    </form>
    <section class="section">
      <h2>Oznámení</h2>
      ${n.notices.length ? `<ul class="list plain">${n.notices.map((x) => `<li>
        <b>${esc(x.title)}</b> <span class="muted">${NOTICE_KIND[x.kind]}, ${when(x.starts)}${x.ends ? ` až ${when(x.ends)}` : ''}${x.resolved_at ? `, vyřešeno ${when(x.resolved_at)}` : ''}</span>
        ${x.body ? `<br><span class="small">${esc(x.body)}</span>` : ''}
        <div class="row">${x.resolved_at ? '' : `<button data-act="noticeResolve" data-id="${esc(x.id)}">Označit jako vyřešené</button>`}<button class="quiet" data-act="noticeDelete" data-id="${esc(x.id)}">Smazat</button></div>
      </li>`).join('')}</ul>` : '<p class="muted">Zatím žádná oznámení.</p>'}
    </section>`);
}

// ---------- Události (delegace, bez inline skriptů kvůli CSP) ----------
const actions = {
  reload: () => { S.me = null; $('#tabs').hidden = false; router(); },
  authMode: (el, e) => { e.preventDefault(); showAuth(el.dataset.mode); },
  newQuote: (el) => newQuote(el),
  delQuote: async () => {
    if (!confirm(`Opravdu smazat nabídku ${S.quote.number}? Smažou se i její fotky.`)) return;
    clearTimeout(S.save.timer); S.save.timer = null;
    try { await api('DELETE', `/api/quotes/${S.quote.id}`); S.quote = null; toast('Nabídka smazána.'); location.hash = '#/nabidky'; } catch (e) { toast(e.message); }
  },
  printDoc: (el) => printDoc(el.dataset.kind),
  openPdf: (el) => openPdf(el.dataset.kind),
  sendNow: () => openSendDialog('quote'),
  sendDialog: (el) => openSendDialog(el.dataset.kind || 'quote'),
  docView: (el) => showDocView(el.dataset.view),
  issueInvoice: (el) => issueInvoice(el),
  sendSelf: (el) => sendQuote(el.closest('form'), true),
  closeDlg: (el) => el.closest('dialog').close(),
  ownMail,
  ownShare,
  ownDone,
  ownOpen: ownAsk,
  ownBack: () => { $('#ownBox').hidden = true; $('#sendDlg form').hidden = false; },
  ownCopy: async (el) => {
    const addr = el.dataset.what === 'to';
    try { await navigator.clipboard.writeText(addr ? S.own.to : S.own.text); toastOk(addr ? 'Adresa zkopírována.' : 'Text zkopírován.'); } catch { toast('Kopírování prohlížeč nepovolil.'); return; }
    if (!addr) ownAsk();
  },
  orderPack: (el) => orderPack(el),
  addItemOpen: () => { S.addOpen = true; renderItemsPanel(); $('form[data-form=addItem] [name=name]').focus(); },
  addItemClose: () => { S.addOpen = false; S.addDefaults = null; renderItemsPanel(); },
  moreItems: (el) => { const k = el.dataset.key; S.rowsShown = { ...S.rowsShown, [k]: shownRows(k) + ROWS_STEP }; renderItemsTable(); },
  useKit: (el) => useKit(el.dataset.id),
  delKit: async (el) => {
    const k = S.kits.find((x) => x.id === el.dataset.id);
    if (!k || !confirm(`Smazat sadu ${k.code}? Položky v ceníku i hotové nabídky zůstanou beze změny.`)) return;
    try { await api('DELETE', `/api/kits/${encodeURIComponent(k.id)}`); toast('Sada smazána.'); await viewItems(); } catch (e) { toast(e.message); }
  },
  kitAdd: (el) => {
    S.kit.rows.push({ item: S.items.find((i) => i.id === el.dataset.id), per: '', fixed: '', up: false, q: '' });
    $('#kitq').value = ''; $('#kitres').hidden = true;
    renderKitRows();
    $$('[data-kf=per]').pop().focus();
  },
  kitPick: (el) => { const r = S.kit.rows[Number(el.dataset.i)]; r.item = S.items.find((i) => i.id === el.dataset.id); r.edit = false; renderKitRows(); },
  kitChange: (el) => { const r = S.kit.rows[Number(el.dataset.i)]; r.edit = true; renderKitRows(); $(`[data-kq="${el.dataset.i}"]`).focus(); },
  kitDelRow: (el) => { S.kit.rows.splice(Number(el.dataset.i), 1); renderKitRows(); },
  itemKind: (el) => { S.itemKind = el.dataset.kind || ''; $('#kindTabs').innerHTML = kindTabs(); renderItemsTable(); },
  delSource: async (el) => {
    const x = S.sources.find((y) => y.id === el.dataset.id);
    if (!x || !confirm(`Smazat ceník „${x.name}“ a všech jeho ${x.items} položek? Hotové nabídky zůstanou beze změny.`)) return;
    try { const r = await api('DELETE', `/api/items/source/${encodeURIComponent(x.id)}`); toast(`Smazáno ${r.deleted} položek.`); await viewItems(); } catch (e) { toast(e.message); }
  },
  impAll: (el) => {
    const on = el.dataset.on === '1';
    S.imp.result.items.forEach((i) => { i.checked = on; });
    $$('[data-impf=checked]').forEach((c) => { c.checked = on; });
    const c = $('#impCount'); if (c) c.innerHTML = impCountText();
  },
  share: async (el) => {
    if (!zeroOk()) return;
    busy(el, true, 'Vytvářím…');
    // Nový odkaz ukáže nabídku tak, jak je teď.
    try { await shareQuote(true); showDocView('quote'); } catch (e) { toast(e.message); busy(el, false); }
  },
  publishVer: async (el) => {
    const v = S.quote.versions[0];
    if (!zeroOk()) return;
    if (v.accepted_at && !confirm(`Zákazník už verzi ${v.version} přijal. Zveřejnit novou verzi? Přijetí zůstane v historii a zákazník bude muset novou verzi potvrdit znovu.`)) return;
    busy(el, true, 'Zveřejňuji…');
    try {
      const r = await shareQuote(true);
      toastOk(`Zákazník teď na odkazu uvidí verzi ${r.version}. Dejte mu o změně vědět.`);
      if (S.docView === 'quote') showDocView('quote');
    } catch (e) { toast(e.message); busy(el, false); }
  },
  restoreVer: async (el) => {
    const v = Number(el.dataset.v), id = S.quote.id;
    if (!confirm(`Vrátit rozpracovanou nabídku do podoby verze ${v}? Pozdější úpravy se ztratí.`)) return;
    clearTimeout(S.save.timer); S.save.timer = null;
    try { await saveNow(); await api('POST', `/api/quotes/${encodeURIComponent(id)}/versions/${v}/restore`); toastOk(`Nabídka je zpátky ve verzi ${v}.`); await viewQuote(id); } catch (e) { toast(e.message); }
  },
  depTerms: () => {
    const q = S.quote;
    q.payment_terms = termsFor(q.deposit_type, q.deposit_value);
    const t = $('[data-q=payment_terms]'); if (t) t.value = q.payment_terms;
    renderDep(); scheduleSave();
  },
  copyShare: async () => {
    const v = $('#shareUrl').value;
    try { await navigator.clipboard.writeText(v); toastOk('Odkaz zkopírován.'); } catch { $('#shareUrl').select(); toast('Odkaz označen, zkopírujte ho.'); }
  },
  unshare: async () => {
    if (!confirm('Zrušit odkaz? Zákazník, který ho má, nabídku už neotevře. Nový odkaz můžete kdykoli vytvořit.')) return;
    try { await api('DELETE', `/api/quotes/${encodeURIComponent(S.quote.id)}/share`); S.quote.share_token = null; renderShareNote(); showDocView('quote'); toast('Odkaz zrušen.'); } catch (e) { toast(e.message); }
  },
  installApp: async () => {
    if (!S.installPrompt) return;
    S.installPrompt.prompt();
    try { await S.installPrompt.userChoice; } catch { /* zrušeno */ }
    S.installPrompt = null;
    const box = $('#install'); if (box) box.innerHTML = installSection();
    const h = $('#installHint'); if (h) h.remove();
  },
  hideSetup: () => { try { localStorage.setItem('krafto-setup-hidden', '1'); } catch { /* nic */ } $$('.setup').forEach((x) => x.remove()); hideSetupBar(); toast('Průvodce je skrytý. Znovu ho zapnete dole v Nastavení.'); },
  showSetup: () => { try { localStorage.removeItem('krafto-setup-hidden'); } catch { /* nic */ } location.hash = '#/nabidky'; },
  hideInstall: () => { try { localStorage.setItem('krafto-install-hint', '0'); } catch { /* nic */ } const h = $('#installHint'); if (h) h.remove(); },
  resendVerify: async (el) => {
    busy(el, true, 'Posílám…');
    try {
      const r = await api('POST', '/api/auth/resend-verify');
      if (r.verified) { S.me.user.verified = true; toastOk('E-mail už je potvrzený.'); } else {
        S.verifySent = Date.now(); toastOk(`Odkaz jsme poslali na ${S.me.user.email}.`);
        setTimeout(renderVerify, 61000);
      }
    } catch (e) { toast(e.message); }
    busy(el, false); renderVerify();
  },
  checkVerify: async (el) => {
    busy(el, true, 'Ověřuji…');
    await refreshMe();
    if (S.me.user.verified === false) toast('Potvrzení zatím nevidíme. Otevřete odkaz z posledního e-mailu, nebo si pošlete nový.');
  },
  tradeItems: async (el) => {
    const key = settings().tradeKey;
    if (!key) return;
    busy(el, true, 'Vkládám…');
    try {
      const t = await api('GET', `/api/trades/${encodeURIComponent(key)}`);
      const have = new Set(S.items.map((i) => fold(i.name)));
      const items = t.items.filter((i) => !have.has(fold(i.name))).map((i) => ({ ...i, price: 0 }));
      if (items.length) await api('POST', '/api/items/bulk', { items });
      toastOk(`Vloženo ${items.length} vzorových položek. Doplňte k nim ceny.`);
      await gotoItems();
    } catch (e) { toast(e.message); busy(el, false); }
  },
  runBackup: async (el) => {
    busy(el, true, 'Zálohuji…');
    try { const r = await api('POST', '/api/admin/backup'); toastOk(`Záloha hotová: ${r.rows} řádků, ${bytesTxt(r.gzBytes)}.`); viewAdminStatus(); } catch (e) { toast(e.message); busy(el, false); }
  },
  twofaSetup: async () => { try { renderTwofa(await api('POST', '/api/2fa/setup')); } catch (e) { toast(e.message); } },
  twofaDone: () => renderTwofa(),
  billPeriod: (el) => { S.billing.period = Number(el.dataset.m); renderBilling(); },
  orderPlan: (el) => orderPlan(el),
  closePlanDlg: () => $('#planDlg').close(),
  cancelOrder: async (el) => {
    if (!confirm('Zrušit objednávku? Pokud jste už zaplatili, napište nám raději na kontakt@krafto.cz.')) return;
    try { await api('DELETE', `/api/billing/order/${el.dataset.id}`); toast('Objednávka zrušena.'); viewBilling(); } catch (e) { toast(e.message); }
  },
  subPaid: async (el) => {
    if (!confirm('Platba dorazila? Tarif se zapne a prodlouží.')) return;
    try {
      const r = await api('POST', `/api/admin/subscriptions/${el.dataset.id}/paid`);
      toastOk(`${r.to ? `Zaplaceno, tarif platí do ${dateCz(r.to)}.` : 'Zaplaceno, AI dotazy připsány.'}${r.invoice ? ` Faktura ${r.invoice}.` : ''}`);
      viewAdminBilling();
    } catch (e) { toast(e.message); }
  },
  vatToCompany: async (el) => {
    const c = quoteTotals().company;
    if (!c) return;
    busy(el, true, 'Ukládám…');
    try {
      await api('PUT', `/api/companies/${encodeURIComponent(c.id)}`, { ...c, vat_payer: !!S.quote.vat_payer, is_default: !!c.is_default });
      c.vat_payer = S.quote.vat_payer ? 1 : 0;
      const o = $(`[data-q=company_id] option[value="${c.id}"]`);
      if (o) o.textContent = `${c.name}${c.vat_payer ? ' (plátce DPH)' : ''}`;
      renderVat();
      toastOk('Uloženo k firmě, nové nabídky to budou mít stejně.');
    } catch (e) { toast(e.message); busy(el, false); }
  },
  tkFilter: (el) => { S.tkFilter = el.dataset.k; tkRenderList(); },
  tkResolve: async (el) => {
    try { await api('POST', `/api/tickets/${encodeURIComponent(el.dataset.id)}/resolve`); toastOk('Požadavek je vyřešený.'); viewTicket(el.dataset.id); } catch (e) { toast(e.message); }
  },
  instTab: (el) => { S.instTab = el.dataset.k; const box = $('#install'); if (box) box.innerHTML = installSection(); },
  phoneQr: (el) => openPhoneQr(el.dataset.id || ''),
  tkStatus: async (el) => {
    try { await api('POST', `/api/admin/tickets/${el.dataset.id}/status`, { status: el.dataset.status }); viewAdminTicket(el.dataset.id); } catch (e) { toast(e.message); }
  },
  invIssue: async (el) => {
    busy(el, true, 'Vystavuji…');
    try {
      const r = await api('POST', '/api/admin/invoicing/issue');
      toast(r.issued.length ? `Vystaveno ${r.issued.length}: ${r.issued[0]}${r.issued.length > 1 ? ` až ${r.issued[r.issued.length - 1]}` : ''}.` : 'Nebylo co vystavit.');
      viewAdminInvoicing(S.adminInv && S.adminInv.year);
    } catch (e) { toast(e.message); busy(el, false); }
  },
  subCancel: async (el) => {
    if (!confirm('Zrušit objednávku?')) return;
    try { await api('POST', `/api/admin/subscriptions/${el.dataset.id}/cancel`); viewAdminBilling(); } catch (e) { toast(e.message); }
  },
  noticeResolve: async (el) => { try { await api('POST', `/api/admin/notices/${el.dataset.id}/resolve`); viewAdminStatus(); } catch (e) { toast(e.message); } },
  noticeDelete: async (el) => {
    if (!confirm('Smazat oznámení?')) return;
    try { await api('DELETE', `/api/admin/notices/${el.dataset.id}`); viewAdminStatus(); } catch (e) { toast(e.message); }
  },
  addItem: (el) => {
    const i = S.items.find((x) => x.id === el.dataset.id);
    if (!i) return;
    addLine({ item_id: i.id, kind: i.kind, name: i.name, unit: i.unit, qty: 1, unit_price: i.final_price });
    const pick = $('#pickq'); pick.value = ''; $('#pickres').hidden = true;
    const qtys = $$('[data-l=qty]'); const last = qtys[qtys.length - 1]; if (last) { last.focus(); last.select(); }
  },
  addCustom: () => { addLine({ item_id: null, kind: 'prace', name: '', unit: 'ks', qty: 1, unit_price: 0 }); const n = $$('[data-l=name]'); n[n.length - 1].focus(); },
  delLine: (el) => { S.quote.lines.splice(Number(el.dataset.i), 1); renderLines(); updateTotals(); scheduleSave(); },
  dictate: () => toggleDictation(),
  runIntake: (el) => runIntake(el),
  reIntake: (el) => runIntake(el, true),
  takeTheirs: () => { S.save.conflict = false; return viewQuote(S.quote.id); },
  keepMine: async (el) => {
    if (!confirm('Přepsat novější úpravy tím, co vidíte tady?')) return;
    busy(el, true);
    try {
      S.quote.rev = (await api('GET', `/api/quotes/${encodeURIComponent(S.quote.id)}`)).quote.rev;
      S.save.conflict = false; renderConflict(); await saveQuote();
    } catch (e) { toast(e.message); busy(el, false); }
  },
  freeLine: (el) => { const l = S.quote.lines[Number(el.dataset.i)]; if (l) { l.free = 1; l.unit_price = 0; renderLines(); scheduleSave(); } },
  applyIntake: (el) => applyIntake(el),
  usePrev: (el) => {
    const l = S.intake.result.lines[Number(el.dataset.i)];
    if (!l || !l.prev) return;
    l.unit_price = l.prev.unit_price; l.save = l.save || l.prev.save; l.prev = null;
    renderIntake();
  },
  clearIntake: () => { S.intake.result = null; renderIntake(); },
  delIntakeImg: (el) => { S.intake.images.splice(Number(el.dataset.i), 1); renderIntake(); },
  delFile: async (el) => {
    if (!confirm('Smazat fotku?')) return;
    try { await api('DELETE', `/api/files/${el.dataset.id}`); S.quote.files = S.quote.files.filter((f) => f.id !== el.dataset.id); renderFiles(); } catch (e) { toast(e.message); }
  },
  runImport: (el) => runImport(el),
  saveImport: (el) => saveImport(el),
  clearImport: () => { S.imp.result = null; renderImport(); },
  removeImportFile: (el, e) => { e.preventDefault(); S.imp.files.splice(Number(el.dataset.k), 1); renderImportKeepText(); },
  delItem: async (el) => {
    const i = S.items.find((x) => x.id === el.dataset.id);
    if (!i || !confirm(`Smazat z ceníku „${i.name}“? Hotové nabídky se nezmění.`)) return;
    try { await api('DELETE', `/api/items/${i.id}`); S.items = S.items.filter((x) => x.id !== i.id); renderItemsTable(); } catch (e) { toast(e.message); }
  },
  ares: (el) => aresLookup(el),
  delCompany: async () => {
    const id = $('form[data-form=company]').dataset.id;
    if (!confirm('Smazat firmu? Na hotových nabídkách zůstane prázdný dodavatel.')) return;
    try { await api('DELETE', `/api/companies/${id}`); location.hash = '#/firmy'; } catch (e) { toast(e.message); }
  },
  adminStatus: async (el) => {
    if (el.dataset.status === 'blocked' && !confirm(`Zablokovat účet ${S.acc.name}? Uživatel se hned odhlásí.`)) return;
    if (await adminUpdate({ status: el.dataset.status })) toastOk('Účet upraven.');
  },
  expNew: () => openExpense(null),
  expEdit: (el) => openExpense(S.exp.expenses.find((x) => x.id === el.dataset.id)),
  unpick: (el) => { const i = $('input', el.closest('.file-pick')); i.value = ''; showPicked(i); i.focus(); },
  expClose: () => { $('#expForm').innerHTML = ''; },
  expMore: () => { S.exp.n += 100; renderExpenses(); },
  expDel: async (el) => {
    const x = S.exp.expenses.find((e) => e.id === el.dataset.id);
    if (!x || !confirm(`Smazat výdaj ${x.supplier || x.note} za ${kc(x.amount)}${x.has_file ? ' i s účtenkou' : ''}?`)) return;
    try { await api('DELETE', `${S.exp.base}/${encodeURIComponent(x.id)}`); toast('Výdaj smazaný.'); await viewExpenses(S.exp.admin); } catch (e) { if (!(e instanceof Stale)) toast(e.message); }
  },
  invShow: (el) => { S.inv.show = el.dataset.k; S.inv.n = 100; renderInvoices(); },
  invMore: () => { S.inv.n += 100; renderInvoices(); },
  // Z přehledu faktur se nabídka otevře rovnou na faktuře.
  fixCompany: () => { S.backTo = { id: S.quote.id, number: S.quote.number, view: S.docView || 'edit' }; },
  backToDoc: () => { S.openDoc = S.backTo; },
  openInvoice: (el) => { S.openDoc = { id: el.dataset.id, view: 'invoice' }; },
  delPayment: async (el) => {
    if (!confirm('Smazat tuhle platbu? Faktura bude zase nezaplacená.')) return;
    try { refreshPayBox((await api('DELETE', `/api/payments/${encodeURIComponent(el.dataset.id)}`)).payments); toast('Platba smazaná.'); } catch (e) { toast(e.message); }
  },
  accGroup: (el) => refreshAccounts({ group: el.dataset.g }),
  accPage: async (el) => { await refreshAccounts({ page: Number(el.dataset.p) }); window.scrollTo(0, 0); },
  contacted: async (el) => {
    const li = el.closest('li');
    try { await api('POST', `/api/admin/tenants/${el.dataset.id}/contacted`, {}); li.remove(); toast('Hotovo, na 14 dní schováno.'); } catch (e) { toast(e.message); }
  },
  teamInvite: () => openInvite(),
  teamCompany: () => { S.backTo = { team: true }; },
  teamAccess: (el) => openAccess(el.dataset.id),
  teamClose: () => { $('#teamForm').innerHTML = ''; },
  teamRemove: async (el) => {
    const m = S.team.members.find((x) => x.id === el.dataset.id);
    if (!m || !confirm(`Odebrat z týmu: ${m.name || m.email}? Hned se odhlásí ze všech zařízení a znovu se nepřihlásí. Nabídky a faktury v účtu zůstanou.`)) return;
    try { await api('DELETE', `/api/team/members/${encodeURIComponent(m.id)}`); toast('Člen je odebraný a odhlášený.'); await viewTeam(); } catch (e) { if (!(e instanceof Stale)) toast(e.message); }
  },
  inviteResend: async (el) => {
    busy(el, true, 'Posílám…');
    try { const r = await api('POST', `/api/team/invites/${encodeURIComponent(el.dataset.id)}/resend`); toastOk(`Nový odkaz odešel na ${r.invite.email}. Ten dřívější už neplatí.`); await viewTeam(); } catch (e) { if (!(e instanceof Stale)) { toast(e.message); busy(el, false); } }
  },
  inviteRevoke: async (el) => {
    const i = S.team.invites.find((x) => x.id === el.dataset.id);
    if (!i || (!i.expired && !confirm(`Odvolat pozvánku pro ${i.email}? Odkaz v e-mailu přestane platit.`))) return;
    try { await api('DELETE', `/api/team/invites/${encodeURIComponent(i.id)}`); toast(i.expired ? 'Pozvánka smazaná.' : 'Pozvánka je odvolaná.'); await viewTeam(); } catch (e) { if (!(e instanceof Stale)) toast(e.message); }
  },
  deleteAccount: () => openDeleteDialog(),
  closeDel: () => $('#delDlg').close(),
  logout: async () => { await api('POST', '/api/auth/logout'); forget(); location.hash = ''; showAuth('login'); },
  logoutRegister: async () => { await api('POST', '/api/auth/logout'); forget(); location.hash = '#/registrace'; showAuth('register'); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) actions[el.dataset.act](el, e);
  const inPick = e.target.closest('.picker');
  $$('.picker-results').forEach((b) => { if (!inPick || !inPick.contains(b)) b.hidden = true; });
});

document.addEventListener('submit', (e) => {
  const f = e.target;
  const kind = f.dataset.form;
  if (!kind) return;
  e.preventDefault();
  if (kind === 'login' || kind === 'register') return submitAuth(f, kind);
  if (kind === 'deleteAccount') return submitDelete(f);
  if (kind === 'teamInvite' || kind === 'teamAccess') return submitTeam(f);
  if (kind === 'inviteAccept') return submitInviteAccept(f);
  if (kind === 'accountant') return downloadAccountant(f);
  if (kind === 'expense') return submitExpense(f);
  if (kind === 'payment') {
    const btn = $('button[type=submit]', f), quoteId = S.quote.id;
    busy(btn, true, 'Zapisuji…');
    return api('POST', `/api/quotes/${encodeURIComponent(quoteId)}/payments`, Object.fromEntries(new FormData(f)))
      .then((r) => { if (S.quote && S.quote.id === quoteId) refreshPayBox(r.payments); toastOk('Platba zapsaná.'); })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'accGrant') {
    const btn = $('button[type=submit]', f);
    busy(btn, true, 'Ukládám…');
    return api('POST', `/api/admin/tenants/${S.acc.id}/grant`, Object.fromEntries(new FormData(f)))
      .then(async (r) => { toast(f.elements.days ? `Hotovo, zkušební verze běží do ${dateCz(r.trial_until)}.` : 'Dotazy přidány.'); await viewAdminAccount(S.acc.id); })
      .catch((err) => { if (!(err instanceof Stale)) { toast(err.message); busy(btn, false); } });
  }
  if (kind === 'accDelete') {
    const btn = $('button[type=submit]', f);
    if (!confirm(`Opravdu smazat účet ${S.acc.name}? Nejde to vrátit.`)) return;
    busy(btn, true, 'Mažu…');
    return api('POST', `/api/admin/tenants/${S.acc.id}/delete`, { email: f.elements.email.value.trim() })
      .then(() => { toast('Účet je smazaný.'); location.hash = '#/admin'; })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'forgot' || kind === 'reset') {
    const btn = $('button[type=submit]', f);
    const data = Object.fromEntries(new FormData(f));
    busy(btn, true, 'Odesílám…');
    return api('POST', `/api/auth/${kind}`, data).then(() => {
      if (kind === 'forgot') {
        authShell(`<h2>Zkontrolujte e-mail</h2><p>Pokud k adrese <b>${esc(data.email)}</b> existuje účet, poslali jsme na ni odkaz na nové heslo. Platí hodinu. Nevidíte ho? Podívejte se i do spamu.</p>
          <p class="switch"><a href="#" data-act="authMode" data-mode="login">Zpět na přihlášení</a></p>`);
      } else {
        toastOk('Heslo je změněné. Přihlaste se novým heslem.');
        location.hash = '';
        S.me = null;
        showAuth('login');
      }
    }).catch((err) => { $('#authErr').textContent = err.message; busy(btn, false); });
  }
  if (kind === 'company') return submitCompany(f);
  if (kind === 'setupIco') return submitSetupIco(f);
  if (kind === 'changePlan') return submitChange(f);
  if (kind === 'settings') return submitSettings(f);
  if (kind === 'sendQuote') return sendQuote(f, false);
  if (kind === 'twofaOn' || kind === 'twofaOff') {
    const btn = $('button[type=submit]', f);
    busy(btn, true, 'Ověřuji…');
    return api('POST', kind === 'twofaOn' ? '/api/2fa/enable' : '/api/2fa/disable', Object.fromEntries(new FormData(f)))
      .then((r) => { toast(kind === 'twofaOn' ? 'Dvoufázové ověření je zapnuté.' : 'Dvoufázové ověření je vypnuté.'); renderTwofa(null, r.recovery); })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'ticket' || kind === 'ticketMsg') return submitTicket(f, kind);
  if (kind === 'tkReply') {
    const btn = $('button[type=submit]', f);
    const body = f.elements.body.value.trim();
    if (!body) { toast('Napište odpověď.'); return; }
    busy(btn, true, 'Odesílám…');
    return api('POST', `/api/admin/tickets/${f.dataset.id}/reply`, { body, close: f.elements.close.checked })
      .then((r) => { toast(r.sent ? 'Odpověď odeslaná e-mailem.' : 'Odpověď uložená, ale e-mail se nepodařilo odeslat. Zkontrolujte stav e-mailů.'); viewAdminTicket(f.dataset.id); })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'invSupplier') {
    const btn = $('button[type=submit]', f);
    busy(btn, true, 'Ukládám…');
    return api('PUT', '/api/admin/invoicing/supplier', Object.fromEntries(new FormData(f)))
      .then((r) => { toast(r.ready ? 'Údaje uložené, faktury se budou vystavovat.' : 'Uloženo. Pro vystavování faktur chybí jméno, IČO nebo adresa.'); viewAdminInvoicing(S.adminInv && S.adminInv.year); })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'manualSub') {
    const btn = $('button[type=submit]', f);
    busy(btn, true, 'Ukládám…');
    return api('POST', '/api/admin/subscriptions', Object.fromEntries(new FormData(f)))
      .then((r) => { toastOk(`Uloženo, tarif platí do ${dateCz(r.to)}.${r.invoice ? ` Faktura ${r.invoice}.` : ''}`); viewAdminBilling(); })
      .catch((err) => { toast(err.message); busy(btn, false); });
  }
  if (kind === 'notice') {
    const d = Object.fromEntries(new FormData(f));
    const iso = (v) => (v ? new Date(v).toISOString() : '');
    return api('POST', '/api/admin/notices', { ...d, starts: iso(d.starts), ends: iso(d.ends) })
      .then(() => { toastOk('Oznámení zveřejněno.'); viewAdminStatus(); })
      .catch((err) => toast(err.message));
  }
  if (kind === 'kit') return submitKit(f);
  if (kind === 'addItem') {
    const data = Object.fromEntries(new FormData(f));
    api('POST', '/api/items', data).then(async () => {
      toastOk('Položka přidána.');
      S.itemFilter = '';
      // Formulář zůstane otevřený pro další položku, kategorie, jednotka a druh se předvyplní.
      S.addDefaults = { category: data.category, unit: data.unit, kind: data.kind };
      S.catOpen = { ...S.catOpen, [`${data.kind}|${data.category.trim()}`]: true };
      if (cenikPanel() !== 'polozky') return gotoItems();
      await viewItems();
      const n = $('form[data-form=addItem] [name=name]'); if (n) n.focus();
    }).catch((err) => toast(err.message));
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'accQ') { clearTimeout(S.accTimer); S.accTimer = setTimeout(() => refreshAccounts({ q: el.value.trim() }), 250); return; }
  if (el.dataset.allfirms !== undefined) { $$('[name=company]', el.form).forEach((c) => { c.disabled = el.checked; if (el.checked) c.checked = true; }); return; }
  if (el.form && el.form.dataset.form === 'accountant') { renderAccSum(el.form); return; }
  if (el.dataset.co === 'quoteCo') { S.quoteCo = el.value; return renderQuoteList(); }
  if (el.dataset.co === 'inv') { viewInvoices(el.value).catch((err) => { if (!(err instanceof Stale)) toast(err.message); }); return; }
  if (el.dataset.q && S.quote) {
    S.quote[el.dataset.q] = el.dataset.q === 'discount_pct' ? Math.min(100, Math.max(0, toNum(el.value))) : el.value;
    if (el.dataset.q === 'company_id') { const c = S.companies.find((x) => x.id === el.value); S.quote.vat_payer = c && c.vat_payer ? 1 : 0; renderVat(); }
    if (el.dataset.q === 'company_id' || el.dataset.q === 'discount_pct') updateTotals();
    if (el.dataset.q === 'payment_terms') renderDep();
    renderFolds();
    scheduleSave();
    if (el.dataset.q === 'company_id' && S.docView && S.docView !== 'edit') showDocView(S.docView);
    if (S.docView === 'invoice' && el.dataset.q.startsWith('invoice_') && $('.paper')) $('.paper').innerHTML = docHtml('invoice');
  } else if (el.dataset.dep && S.quote) {
    onDepInput(el);
  } else if (el.dataset.dk && S.quote) {
    const kinds = discountKinds(S.quote.discount_kinds);
    const p = pct100(el.value);
    if (p > 0) kinds[el.dataset.dk] = p; else delete kinds[el.dataset.dk];
    S.quote.discount_kinds = kinds;
    updateTotals();
    scheduleSave();
  } else if (el.dataset.l && S.quote) {
    const tr = el.closest('tr');
    const line = S.quote.lines[Number(tr.dataset.i)];
    const f = el.dataset.l;
    line[f] = f === 'qty' || f === 'unit_price' ? toNum(el.value) : el.value;
    $('[data-total]', tr).textContent = kc(toNum(line.qty) * toNum(line.unit_price));
    if (f === 'unit_price') {
      line.free = 0;
      tr.classList.toggle('zero', !(toNum(line.unit_price) > 0));
      const note = $('#zeroNote'), html = zeroNote();
      if (note) { if (html) note.outerHTML = html; else note.remove(); } else if (html) $('#lines').insertAdjacentHTML('beforeend', html);
    }
    updateTotals();
    scheduleSave();
  } else if (el.dataset.draft && S.invDraft) {
    S.invDraft[el.dataset.draft] = el.value;
    S.invEdits[S.quote.id] = { ...S.invEdits[S.quote.id], [el.dataset.draft]: el.value };
    const over = $('#depOver');
    if (over) over.textContent = depOverTxt();
    renderTotalBar();
    if ($('.paper')) $('.paper').innerHTML = docHtml('invoice');
  } else if (el.dataset.intake === 'text') {
    S.intake.text = el.value;
  } else if (el.id === 'pickq') {
    renderPicker(el.value);
  } else if (el.id === 'kitq') {
    kitHits(el, $('#kitres'), 'kitAdd');
  } else if (el.dataset.kq) {
    S.kit.rows[Number(el.dataset.kq)].q = el.value;
    kitHits(el, el.nextElementSibling, 'kitPick', el.dataset.kq);
  } else if (el.id === 'kitAmount') {
    S.kit.amount = el.value; scheduleKitPreview();
  } else if (el.dataset.kit) {
    S.kit[el.dataset.kit] = el.value;
    if (el.dataset.kit === 'unit') { $$('[data-unit]').forEach((x) => { x.textContent = el.value || 'jednotku'; }); $('#kitUnitLbl').textContent = el.value; }
  } else if (el.dataset.kf) {
    S.kit.rows[Number(el.closest('[data-kr]').dataset.kr)][el.dataset.kf] = el.type === 'checkbox' ? el.checked : el.value;
    scheduleKitPreview();
  } else if (el.id === 'itemFilter') {
    S.itemFilter = el.value;
    if (S.rowsShown) delete S.rowsShown.hledani;
    renderItemsTable();
  } else if (el.dataset.impf) {
    const i = S.imp.result.items[Number(el.closest('tr').dataset.imp)];
    i[el.dataset.impf] = el.type === 'checkbox' ? el.checked : el.dataset.impf === 'price' ? toNum(el.value) : el.value;
    if (el.type === 'checkbox') { const c = $('#impCount'); if (c) c.innerHTML = impCountText(); }
  } else if (el.dataset.keepphotos !== undefined) {
    S.intake.keepPhotos = el.checked;
  } else if (el.dataset.ans !== undefined && S.intake.result) {
    const it = S.intake, q = it.result.ask ? it.result.ask[Number(el.dataset.ans)] : { text: it.result.questions[Number(el.dataset.ans)] };
    it.answers[q.text] = el.value;
  } else if (el.dataset.pf && S.intake.result) {
    const l = S.intake.result.lines[Number(el.dataset.i)], f = el.dataset.pf;
    l[f] = f === 'save' ? el.checked : f === 'unit_price' ? toNum(el.value) : el.value;
    if (f === 'kind') l.kindSet = true;
  } else if (el.dataset.prop) {
    Object.assign(S.intake.result.lines[Number(el.dataset.prop)], { checked: el.checked, touched: true });
  }
});

// Políčko pro výběr položky v sadě ukáže možnosti hned po kliknutí. Enter v hledání nic neodesílá, jen vloží sadu.
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.kq && el.value) kitHits(el, el.nextElementSibling, 'kitPick', el.dataset.kq);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.dataset) return;
  if (e.target.id === 'kitq' || e.target.dataset.kq) { e.preventDefault(); return; }
  if (e.target.id !== 'pickq') return;
  const { hits, exact } = kitQuery(e.target.value);
  if (hits.length && (exact || hits.length === 1)) { e.preventDefault(); useKit(hits[0].id); }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.type === 'file' && el.closest('.file-pick')) { showPicked(el); return; }
  if (el.id === 'regTrade') { $('#regTradeOther').hidden = el.value !== 'jine'; return; }
  if ('vat' in el.dataset && S.quote) { setVat(el.value === '1'); return; }
  if (el.id === 'intakePhotos') { addIntakePhotos([...el.files]); el.value = ''; }
  else if (el.id === 'importFile') {
    const picked = [...el.files];
    const big = picked.filter((f) => f.size > 15 * 1024 * 1024);
    if (big.length) toast(`${big.map((f) => f.name).join(', ')}: soubor je větší než 15 MB.`);
    const have = new Set((S.imp.files || []).map((f) => `${f.name}|${f.size}`));
    S.imp.files = [...(S.imp.files || []), ...picked.filter((f) => f.size <= 15 * 1024 * 1024 && !have.has(`${f.name}|${f.size}`))].slice(0, 10);
    if (picked.length && (S.imp.files || []).length >= 10) toast('Najednou jde nahrát nejvýš 10 souborů.');
    S.imp.from = ''; S.imp.to = '';
    el.value = '';
    renderImportKeepText();
  }
  else if (el.id === 'quotePhotos') { uploadQuotePhotos([...el.files]); el.value = ''; }
  else if (el.id === 'invYear') viewAdminInvoicing(el.value);
  else if (el.dataset.f && el.closest('tr[data-item]')) saveItemRow(el.closest('tr[data-item]'));
  else if (el.id === 'accSort') refreshAccounts({ sort: el.value });
  else if (el.id === 'accPlan') adminUpdate({ plan: el.value }).then((ok) => ok && toastOk('Tarif změněn.'));
  else if (el.id === 'accLimit') {
    const v = el.value.trim();
    adminUpdate({ ai_limit: v === '' ? null : toNum(v) }).then((ok) => ok && toastOk('AI limit uložen.'));
  }
});

window.addEventListener('beforeunload', (e) => { if (S.save.timer || S.save.running || S.save.failed || S.save.conflict) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Aplikace v mobilu (PWA) ----------
// Service worker drží poslední verzi aplikace pro chvíle bez signálu; data se vždy berou ze serveru.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); S.installPrompt = e;
  const box = $('#install'); if (box) box.innerHTML = installSection();
  const slot = $('#installSlot'); if (slot && !$('#installHint')) slot.innerHTML = installHint();
});
window.addEventListener('appinstalled', () => { S.installPrompt = null; toastOk('Krafto je nainstalované na ploše.'); });
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMobile = () => window.matchMedia('(max-width: 720px)').matches || isIos();

// Instalace jako aplikace (PWA): návod pro iPhone, Android a počítač. Karta podle zařízení se vybere sama.
const INSTALL = {
  ios: ['iPhone a iPad', [
    'Otevřete krafto.cz v Safari.',
    'Klepněte na tlačítko Sdílet (čtvereček se šipkou nahoru). Na novějších iPhonech je v nabídce se třemi tečkami.',
    'Sjeďte níž a vyberte „Přidat na plochu“.',
    'Potvrďte tlačítkem Přidat. Krafto se pak otevírá z plochy přes celou obrazovku.',
  ]],
  android: ['Android', [
    'Otevřete krafto.cz v Chrome.',
    'Klepněte na menu se třemi tečkami vpravo nahoře.',
    'Vyberte „Nainstalovat aplikaci“ nebo „Přidat na plochu“ a potvrďte.',
  ]],
  pc: ['Počítač', [
    'Windows a Mac v Chrome nebo Edge: v adresním řádku vpravo klikněte na ikonu instalace (obrazovka se šipkou), případně v menu vyberte „Nainstalovat Krafto“ nebo „Aplikace → Nainstalovat tento web jako aplikaci“.',
    'Mac v Safari: v menu Soubor vyberte „Přidat do Docku“.',
    'Krafto se pak otevírá ve vlastním okně, s ikonou na liště nebo v Docku.',
  ]],
};
const installKey = () => (isIos() ? 'ios' : /android/i.test(navigator.userAgent) ? 'android' : 'pc');

function installSection() {
  if (isStandalone()) return '<h2>Krafto jako aplikace</h2><p>Krafto máte nainstalované jako aplikaci. Aktualizace se stáhnou samy.</p>';
  const k = S.instTab || installKey();
  return `<h2>Krafto jako aplikace</h2>
    <p>Krafto si nainstalujete do telefonu i do počítače, bez stahování z obchodu. Otevře se jako samostatná aplikace a po přihlášení v ní uvidíte stejné nabídky jako všude jinde.</p>
    ${S.installPrompt ? '<div class="row"><button type="button" class="primary" data-act="installApp">Nainstalovat Krafto na tomto zařízení</button></div>' : ''}
    <div class="inst-tabs" role="tablist" aria-label="Zařízení">${Object.entries(INSTALL).map(([id, [l]]) =>
      `<button type="button" role="tab" data-act="instTab" data-k="${id}" aria-selected="${id === k}">${l}</button>`).join('')}</div>
    <ol class="steps">${INSTALL[k][1].map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    ${isMobile() ? '' : '<p class="muted small">Do telefonu se nemusíte přihlašovat ručně: v části Přihlášení výš klikněte na „Přihlásit telefon QR kódem“ a naskenujte kód fotoaparátem.</p>'}`;
}

function installHint() {
  let hidden = false;
  try { hidden = localStorage.getItem('krafto-install-hint') === '0'; } catch { /* bez úložiště nápovědu ukážeme */ }
  if (hidden || isStandalone() || (!isMobile() && !S.installPrompt)) return '';
  return `<div class="hint" id="installHint"><p><b>Krafto jako aplikace ${isMobile() ? 'v telefonu' : 'v počítači'}</b></p>
    <p>${S.installPrompt ? (isMobile() ? 'Dejte si Krafto na plochu, otevře se jedním klepnutím.' : 'Nainstalujte si Krafto, otevře se ve vlastním okně s ikonou na liště.') : isIos() ? 'V Safari klepněte na Sdílet a pak na „Přidat na plochu“.' : 'V menu prohlížeče vyberte „Přidat na plochu“.'}</p>
    <div class="row">${S.installPrompt ? '<button type="button" class="primary" data-act="installApp">Nainstalovat</button>' : ''}<button type="button" class="quiet" data-act="hideInstall">Už neukazovat</button></div></div>`;
}

router();
