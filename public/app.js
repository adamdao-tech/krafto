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
const dateCz = (v) => { if (!v) return ''; const d = new Date(typeof v === 'number' ? v : v + 'T12:00:00'); return d.toLocaleDateString('cs-CZ'); };

const STATUS = { koncept: 'Koncept', odeslana: 'Odeslaná', prijata: 'Přijatá', zamitnuta: 'Zamítnutá' };
const KIND = { prace: 'Práce', material: 'Materiál' };

const S = {
  me: null, items: [], companies: [], quotes: [], quote: null,
  intake: { text: '', images: [], result: null, busy: false },
  imp: { open: false, busy: false, result: null },
  itemFilter: '',
  save: { timer: null, running: false, again: false },
};

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function api(method, path, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opt); } catch { throw new ApiError(0, 'Nejste připojeni k internetu.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) { S.me = null; showAuth(); throw new ApiError(401, data.error || 'Přihlaste se.'); }
  if (!res.ok) throw new ApiError(res.status, data.error || `Chyba ${res.status}`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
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
  const mk = item.markup != null && item.markup !== '' ? toNum(item.markup) : item.kind === 'material' ? st.markupMaterial : st.markupWork;
  return r2(toNum(item.price) * (1 + toNum(mk) / 100));
}

// ---------- Navigace ----------
function setTab(view) {
  const active = view === 'nabidka' ? 'nabidky' : view || 'nabidky';
  $$('#tabs a').forEach((a) => (a.dataset.tab === active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}

async function router() {
  if (!S.me) {
    try { S.me = await api('GET', '/api/me'); }
    catch (e) { if (e.status === 401) return; return renderError(e); }
  }
  document.body.classList.add('authed');
  $('#bar').hidden = false;
  const isAdmin = !!S.me.user.isAdmin;
  $('#adminTab').hidden = !isAdmin;
  if (S.me.tenant.status !== 'active' && !isAdmin) return viewInactive();
  const [, view, id] = (location.hash.slice(1) || '/nabidky').split('/');
  setTab(view);
  window.scrollTo(0, 0);
  try {
    if (view === 'nabidka' && id) return await viewQuote(id);
    if (view === 'cenik') return await viewItems();
    if (view === 'firmy') return await viewCompanies(id);
    if (view === 'nastaveni') { S.me = await api('GET', '/api/me'); return viewSettings(); }
    if (view === 'admin' && isAdmin) return await viewAdmin();
    return await viewQuotes();
  } catch (e) {
    if (e.status !== 401) renderError(e);
  }
}

function renderError(e) {
  render(`<div class="section"><h2>Stránku se nepodařilo načíst</h2><p>${esc(e.message)}</p><button data-act="reload">Načíst znovu</button></div>`);
}

window.addEventListener('hashchange', async () => { await flushSave(); stopDictation(); router(); });

// ---------- Přihlášení ----------
function showAuth(mode) {
  mode = mode || (location.hash.startsWith('#/registrace') ? 'register' : 'login');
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
        <label>Obor<input name="trade" placeholder="např. ploty a brány, obklady, elektro"></label>` : ''}
      <label>E-mail<input name="email" type="email" autocomplete="email" required></label>
      <label>Heslo<input name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" minlength="${reg ? 10 : 1}" required></label>
      ${reg ? '<p class="muted small">Heslo aspoň 10 znaků. Zkušební verze je zdarma: jedna nabídka a 5 dotazů na AI, bez platební karty.</p>' : ''}
      <p class="err" id="authErr" role="alert"></p>
      <button class="primary" type="submit">${reg ? 'Založit účet' : 'Přihlásit se'}</button>
    </form>
    <p class="switch">${reg
      ? 'Už účet máte? <a href="#" data-act="authMode" data-mode="login">Přihlaste se</a>'
      : 'Ještě nemáte účet? <a href="#" data-act="authMode" data-mode="register">Založte si ho zdarma</a>'}</p>
  </section>`);
  $('input', $('#app')).focus();
}

async function submitAuth(form, kind) {
  const data = Object.fromEntries(new FormData(form));
  const btn = $('button[type=submit]', form);
  busy(btn, true, kind === 'register' ? 'Zakládám účet…' : 'Přihlašuji…');
  try {
    await api('POST', `/api/auth/${kind}`, data);
    S.me = await api('GET', '/api/me');
    const target = kind === 'register' ? '#/firmy/nova' : '#/nabidky';
    if (location.hash === target) router(); else location.hash = target;
  } catch (e) {
    $('#authErr').textContent = e.message;
    busy(btn, false);
  }
}

// ---------- Nabídky: seznam ----------
async function viewQuotes() {
  const [q, c, it] = await Promise.all([api('GET', '/api/quotes'), api('GET', '/api/companies'), api('GET', '/api/items')]);
  S.quotes = q.quotes; S.companies = c.companies; S.items = it.items;
  const setup = [];
  if (!S.companies.length) setup.push('<a href="#/firmy/nova">Vyplňte svou firmu</a>. Na nabídce bude jako dodavatel.');
  if (!S.items.length) setup.push('<a href="#/cenik">Nahrajte ceník</a>. Stačí PDF nebo fotka, položky z něj Krafto vytáhne samo.');
  render(`
    <div class="head">
      <div><h1>Nabídky</h1>${S.quotes.length ? `<p class="muted">${S.quotes.length} ${S.quotes.length === 1 ? 'nabídka' : S.quotes.length < 5 ? 'nabídky' : 'nabídek'}</p>` : ''}</div>
      <button class="primary" data-act="newQuote">Nová nabídka</button>
    </div>
    ${setup.length ? `<div class="hint"><p><b>Dva kroky na začátek</b></p>${setup.map((s) => `<p>${s}</p>`).join('')}</div>` : ''}
    ${S.quotes.length
      ? `<ul class="list">${S.quotes.map(quoteRow).join('')}</ul>`
      : `<div class="section empty"><h2>Zatím žádná nabídka</h2>
          <p>Vytvořte první. Zakázku popíšete, nadiktujete nebo vyfotíte a položky se doplní z vašeho ceníku.</p>
          <button class="primary" data-act="newQuote">Nová nabídka</button></div>`}
  `);
}

function quoteRow(q) {
  return `<li><a class="item" href="#/nabidka/${esc(q.id)}">
    <span class="no">${esc(q.number)}</span>
    <span class="who">${esc(q.customer_name || q.title || 'Bez zákazníka')}</span>
    <span class="sum">${kc(q.total)}</span>
    <span class="meta"><span class="status ${esc(q.status)}">${STATUS[q.status] || q.status}</span>${q.title && q.customer_name ? esc(q.title) + ', ' : ''}${dateCz(q.created)}</span>
  </a></li>`;
}

async function newQuote(btn) {
  busy(btn, true, 'Zakládám…');
  try { const r = await api('POST', '/api/quotes'); location.hash = `#/nabidka/${r.id}`; }
  catch (e) { toast(e.message); busy(btn, false); }
}

// ---------- Nabídka: editor ----------
async function viewQuote(id) {
  const [q, c, it] = await Promise.all([api('GET', `/api/quotes/${encodeURIComponent(id)}`), api('GET', '/api/companies'), api('GET', '/api/items')]);
  S.quote = q.quote; S.companies = c.companies; S.items = it.items;
  if (S.intake.quoteId !== id) S.intake = { quoteId: id, text: '', images: [], result: null, busy: false };
  const qq = S.quote;
  const f = (key, label, attrs = '') => `<label>${label}<input data-q="${key}" value="${esc(qq[key])}" ${attrs}></label>`;
  render(`
    <div class="head">
      <div><p class="muted"><a href="#/nabidky">Nabídky</a></p><h1 class="num">${esc(qq.number)}</h1></div>
      <div class="row">
        <select data-q="status" aria-label="Stav nabídky">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${qq.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <button data-act="print">Tisk / PDF</button>
        <button class="quiet" data-act="delQuote">Smazat</button>
      </div>
    </div>

    <section class="section">
      <h2>Zákazník</h2>
      <div class="grid">
        ${f('customer_name', 'Jméno nebo firma', 'autocomplete="off"')}
        ${f('customer_phone', 'Telefon', 'inputmode="tel"')}
        ${f('customer_email', 'E-mail', 'inputmode="email"')}
        ${f('customer_ico', 'IČO (u firmy)', 'inputmode="numeric"')}
        <label class="wide">Adresa / místo zakázky<input data-q="customer_address" value="${esc(qq.customer_address)}"></label>
      </div>
    </section>

    <section class="section">
      <h2>Rychlé zadání</h2>
      <div id="intake"></div>
    </section>

    <section class="section">
      <div class="section-head"><h2>Položky</h2><button data-act="addCustom">Vlastní položka</button></div>
      <div class="picker">
        <input id="pickq" placeholder="${S.items.length ? 'Hledat v ceníku a přidat…' : 'Ceník je prázdný – nahrajte ho v záložce Ceník'}" autocomplete="off" aria-label="Hledat v ceníku">
        <div class="picker-results" id="pickres" hidden></div>
      </div>
      <div id="lines"></div>
    </section>

    <section class="section">
      <h2>Nabídka</h2>
      <div class="grid">
        ${f('title', 'Předmět nabídky', 'placeholder="např. Plot 30 m a brána"')}
        <label>Dodavatel<select data-q="company_id">${S.companies.length
          ? S.companies.map((c) => `<option value="${esc(c.id)}" ${qq.company_id === c.id ? 'selected' : ''}>${esc(c.name)}${c.vat_payer ? ' (plátce DPH)' : ''}</option>`).join('')
          : '<option value="">Nejdřív přidejte firmu v záložce Firmy</option>'}</select></label>
        ${f('valid_until', 'Platná do', 'type="date"')}
        <label class="wide">Poznámka pod nabídkou<textarea data-q="note">${esc(qq.note)}</textarea></label>
      </div>
    </section>

    <section class="section">
      <div class="section-head"><h2>Fotky k nabídce</h2>
        <label class="btn" for="quotePhotos">Přidat fotky</label>
        <input id="quotePhotos" type="file" accept="image/*" multiple hidden>
      </div>
      <div class="thumbs" id="files"></div>
    </section>

    <div class="totalbar" aria-live="polite"><div class="in">
      <div class="parts" id="parts"></div>
      <div class="row"><span class="saved" id="saved"></span><span class="grand" id="grand"></span></div>
    </div></div>
  `);
  renderIntake();
  renderLines();
  renderFiles();
  updateTotals();
}

function quoteTotals() {
  const q = S.quote;
  const company = S.companies.find((c) => c.id === q.company_id);
  const vatPayer = company ? !!company.vat_payer : false;
  const subtotal = r2(q.lines.reduce((s, l) => s + toNum(l.qty) * toNum(l.unit_price), 0));
  const vat = vatPayer ? r2(subtotal * toNum(q.vat_rate) / 100) : 0;
  return { vatPayer, subtotal, vat, total: r2(subtotal + vat), rate: q.vat_rate, company };
}

function updateTotals() {
  if (!S.quote || !$('#grand')) return;
  const t = quoteTotals();
  $('#parts').innerHTML = t.vatPayer
    ? `<span>Bez DPH ${kc(t.subtotal)}</span><span>DPH ${nf.format(t.rate)} % ${kc(t.vat)}</span>`
    : '<span>Neplátce DPH</span>';
  $('#grand').textContent = kc(t.total);
}

function renderLines() {
  const lines = S.quote.lines;
  $('#lines').innerHTML = lines.length ? `
    <div class="table-wrap"><table class="lines">
      <thead><tr><th>Položka</th><th class="right">Množství</th><th>Jedn.</th><th class="right">Cena/jedn.</th><th class="right">Celkem</th><th></th></tr></thead>
      <tbody>${lines.map((l, i) => `
        <tr data-i="${i}">
          <td class="name"><input data-l="name" value="${esc(l.name)}" placeholder="Název položky" aria-label="Název položky"></td>
          <td class="qty"><input data-l="qty" value="${esc(nf.format(l.qty))}" inputmode="decimal" placeholder="Množství" aria-label="Množství"></td>
          <td class="unit"><input data-l="unit" value="${esc(l.unit)}" placeholder="Jedn." aria-label="Jednotka"></td>
          <td class="price"><input data-l="unit_price" value="${esc(nf.format(l.unit_price))}" inputmode="decimal" placeholder="Cena/jedn." aria-label="Cena za jednotku bez DPH"></td>
          <td class="total" data-total>${kc(toNum(l.qty) * toNum(l.unit_price))}</td>
          <td class="del"><button class="quiet icon" data-act="delLine" data-i="${i}" aria-label="Odebrat položku">×</button></td>
        </tr>`).join('')}
      </tbody></table></div>`
    : '<p class="muted">Zatím žádné položky. Vyhledejte je v ceníku, použijte rychlé zadání nahoře, nebo přidejte vlastní.</p>';
}

function renderPicker(q) {
  const box = $('#pickres');
  const words = searchWords(q);
  if (!words.length) { box.hidden = true; return; }
  const hits = S.items.filter((i) => { const t = fold(`${i.name} ${i.category}`); return words.every((w) => t.includes(w)); }).slice(0, 12);
  box.innerHTML = hits.length
    ? hits.map((i) => `<button data-act="addItem" data-id="${esc(i.id)}"><span>${esc(i.name)}<br><span class="muted small">${esc(i.category)}</span></span><span class="p">${kc(i.final_price)}/${esc(i.unit)}</span></button>`).join('')
    : '<p class="pad muted">V ceníku nic takového není.</p>';
  box.hidden = false;
}

function addLine(line) {
  S.quote.lines.push(line);
  renderLines();
  updateTotals();
  scheduleSave();
}

// ---------- Ukládání nabídky ----------
const QUOTE_FIELDS = ['company_id', 'status', 'title', 'customer_name', 'customer_address', 'customer_email', 'customer_phone', 'customer_ico', 'valid_until', 'note'];

function setSaved(text) { const el = $('#saved'); if (el) el.textContent = text; }

function scheduleSave() {
  setSaved('Ukládám…');
  clearTimeout(S.save.timer);
  S.save.timer = setTimeout(saveQuote, 700);
}

async function saveQuote() {
  S.save.timer = null;
  if (!S.quote) return;
  if (S.save.running) { S.save.again = true; return; }
  S.save.running = true;
  const q = S.quote;
  const payload = Object.fromEntries(QUOTE_FIELDS.map((k) => [k, q[k]]));
  payload.lines = q.lines.map(({ item_id, kind, name, unit, qty, unit_price }) => ({ item_id, kind, name, unit, qty, unit_price }));
  try {
    const r = await api('PUT', `/api/quotes/${q.id}`, payload);
    Object.assign(q, r);
    setSaved('Uloženo');
  } catch (e) {
    setSaved('Neuloženo');
    toast(`Nabídku se nepodařilo uložit: ${e.message}`);
  } finally {
    S.save.running = false;
    if (S.save.again) { S.save.again = false; saveQuote(); }
  }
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
    </div>
    ${res ? `
      <div class="proposal">
        ${res.summary ? `<p><b>${esc(res.summary)}</b></p>` : ''}
        ${res.questions.length ? `<p>K přesné nabídce ještě chybí:</p><ul>${res.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>` : ''}
        ${res.lines.length ? `
          ${res.lines.map((l, i) => `
            <div class="prop-line">
              <input type="checkbox" data-prop="${i}" ${l.checked ? 'checked' : ''} aria-label="Přidat ${esc(l.name)}">
              <span>${esc(l.name)} <span class="num">${nf.format(l.qty)} ${esc(l.unit)}</span></span>
              <span class="num">${l.item_id ? kc(l.qty * l.unit_price) : '<span class="warn">není v ceníku</span>'}</span>
              <span class="why">${esc(l.reason)}</span>
            </div>`).join('')}
          <div class="row" style="margin-top:12px"><button class="primary" data-act="applyIntake">Přidat vybrané do nabídky</button><button class="quiet" data-act="clearIntake">Zahodit návrh</button></div>`
          : '<p class="muted">Z popisu se nepodařilo poskládat žádné položky. Doplňte rozměry nebo typ práce a zkuste to znovu.</p>'}
      </div>` : ''}
  `;
}

async function runIntake(btn) {
  const it = S.intake;
  if (!it.text.trim() && !it.images.length) { toast('Popište zakázku nebo přidejte fotku.'); return; }
  stopDictation();
  it.busy = true;
  busy(btn, true, 'Navrhuji položky…');
  try {
    const r = await api('POST', '/api/ai/intake', { text: it.text, images: it.images });
    r.lines.forEach((l) => { l.checked = true; });
    it.result = r;
  } catch (e) {
    toast(e.message);
  }
  it.busy = false;
  renderIntake();
}

function applyIntake() {
  const res = S.intake.result;
  const chosen = res.lines.filter((l) => l.checked);
  chosen.forEach(({ item_id, kind, name, unit, qty, unit_price }) => S.quote.lines.push({ item_id, kind, name, unit, qty, unit_price }));
  S.intake.result = null;
  renderIntake();
  renderLines();
  updateTotals();
  scheduleSave();
  const missing = chosen.filter((l) => !l.item_id).length;
  toast(missing ? `Přidáno ${chosen.length} položek. U ${missing} doplňte cenu.` : `Přidáno ${chosen.length} položek.`);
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
    try { S.intake.images.push((await loadCanvas(file, 1568)).toDataURL('image/jpeg', 0.82)); } catch (e) { toast(e.message); }
  }
  renderIntake();
}

// ---------- Fotky uložené k nabídce ----------
function renderFiles() {
  const files = S.quote.files || [];
  $('#files').innerHTML = files.length
    ? files.map((f) => `<div class="thumb"><a href="/api/files/${esc(f.id)}" target="_blank" rel="noopener"><img src="/api/files/${esc(f.id)}" alt="${esc(f.name)}" loading="lazy"></a><button data-act="delFile" data-id="${esc(f.id)}" aria-label="Smazat fotku">×</button></div>`).join('')
    : '<p class="muted">Fotky z místa zakázky se uloží jen k této nabídce.</p>';
}

async function uploadQuotePhotos(files) {
  let ok = 0;
  setSaved('Nahrávám fotky…');
  for (const file of files) {
    try {
      const cv = await loadCanvas(file, 2000);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
      const fd = new FormData();
      fd.append('file', blob, (file.name || 'foto').replace(/\.\w+$/, '') + '.jpg');
      await api('POST', `/api/quotes/${S.quote.id}/files`, fd);
      ok++;
    } catch (e) { toast(e.message); }
  }
  const r = await api('GET', `/api/quotes/${S.quote.id}`);
  S.quote.files = r.quote.files;
  renderFiles();
  setSaved(ok ? `Nahráno fotek: ${ok}` : '');
}

// ---------- Tisk nabídky ----------
function printQuote() {
  const q = S.quote;
  const t = quoteTotals();
  const c = t.company || {};
  const lines = (s) => s.filter(Boolean).map(esc).join('<br>');
  $('#print').innerHTML = `
    <div class="doc-head"><div><h1>Cenová nabídka</h1><div>${esc(q.title)}</div></div>
      <div class="r">č. ${esc(q.number)}<br>Vystaveno ${dateCz(Date.now())}${q.valid_until ? `<br>Platí do ${dateCz(q.valid_until)}` : ''}</div></div>
    <div class="parties">
      <div><h3>Dodavatel</h3><b>${esc(c.name || '')}</b><br>${lines([c.street, [c.zip, c.city].filter(Boolean).join(' '),
        c.ico && `IČO ${c.ico}`, c.dic && `DIČ ${c.dic}`, c.id ? (c.vat_payer ? 'Plátce DPH' : 'Neplátce DPH') : '', c.phone, c.email])}</div>
      <div><h3>Odběratel</h3><b>${esc(q.customer_name)}</b><br>${lines([q.customer_address, q.customer_ico && `IČO ${q.customer_ico}`, q.customer_phone, q.customer_email])}</div>
    </div>
    <table><thead><tr><th>Položka</th><th class="r">Množství</th><th class="r">Cena/jedn.${t.vatPayer ? ' bez DPH' : ''}</th><th class="r">Celkem</th></tr></thead>
      <tbody>${q.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${nf.format(l.qty)} ${esc(l.unit)}</td><td class="r">${kc(l.unit_price)}</td><td class="r">${kc(toNum(l.qty) * toNum(l.unit_price))}</td></tr>`).join('')}</tbody></table>
    <table class="sum">${t.vatPayer
      ? `<tr><td>Základ</td><td class="r">${kc(t.subtotal)}</td></tr><tr><td>DPH ${nf.format(t.rate)} %</td><td class="r">${kc(t.vat)}</td></tr><tr class="grand"><td>Celkem s DPH</td><td class="r">${kc(t.total)}</td></tr>`
      : `<tr class="grand"><td>Celkem</td><td class="r">${kc(t.total)}</td></tr>`}</table>
    ${q.note ? `<div class="note">${esc(q.note)}</div>` : ''}
    ${c.bank_account || c.iban ? `<p>Platba na účet ${esc(c.bank_account || c.iban)}.</p>` : ''}
    <div class="foot">Nabídka vytvořena v aplikaci Krafto.</div>`;
  const old = document.title;
  document.title = `Nabidka ${q.number}`;
  window.print();
  document.title = old;
}

// ---------- Ceník ----------
async function viewItems() {
  const r = await api('GET', '/api/items');
  S.items = r.items;
  const st = settings();
  render(`
    <div class="head">
      <div><h1>Ceník</h1><p class="muted">Ceny bez DPH a bez přirážky. Prodejní cenu Krafto dopočítá: práce +${nf.format(st.markupWork)} %, materiál +${nf.format(st.markupMaterial)} % (změníte v <a href="#/nastaveni">Nastavení</a>).</p></div>
      <button class="primary" data-act="toggleImport">Nahrát ceník</button>
    </div>
    <section class="section" id="import" ${S.imp.open || !S.items.length ? '' : 'hidden'}></section>
    <section class="section">
      <h2>Nová položka</h2>
      <form data-form="addItem" class="grid">
        <label class="wide">Název<input name="name" required></label>
        <label>Kategorie<input name="category" list="cats" placeholder="např. Montáž"></label>
        <label>Jednotka<input name="unit" value="ks"></label>
        <label>Druh<select name="kind"><option value="prace">Práce</option><option value="material">Materiál</option></select></label>
        <label>Cena bez přirážky (Kč)<input name="price" inputmode="decimal" required></label>
        <div class="row"><button type="submit">Přidat do ceníku</button></div>
      </form>
      <datalist id="cats">${[...new Set(S.items.map((i) => i.category).filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    </section>
    <section class="section">
      <div class="section-head"><h2>Položky (${S.items.length})</h2></div>
      <input id="itemFilter" placeholder="Hledat v ceníku…" value="${esc(S.itemFilter)}" aria-label="Hledat v ceníku">
      <div id="itemsTable"></div>
    </section>
  `);
  renderImport();
  renderItemsTable();
}

function renderItemsTable() {
  const words = searchWords(S.itemFilter);
  const list = S.items.filter((i) => { const t = fold(`${i.name} ${i.category}`); return words.every((w) => t.includes(w)); });
  if (!S.items.length) { $('#itemsTable').innerHTML = '<p class="muted">Ceník je prázdný. Nahrajte ho z dokumentu nebo přidejte položky ručně.</p>'; return; }
  let cat = null;
  const rows = list.map((i) => {
    const head = i.category !== cat ? `<tr class="cat"><td colspan="7">${esc(i.category || 'Bez kategorie')}</td></tr>` : '';
    cat = i.category;
    return head + `<tr data-item="${esc(i.id)}">
      <td class="name"><input data-f="name" value="${esc(i.name)}" aria-label="Název"></td>
      <td class="unit"><input data-f="unit" value="${esc(i.unit)}" aria-label="Jednotka"></td>
      <td class="kind"><select data-f="kind" aria-label="Druh">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${i.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td class="price"><input data-f="price" value="${esc(nf.format(i.price))}" inputmode="decimal" aria-label="Cena bez přirážky"></td>
      <td class="qty mk"><input data-f="markup" value="${i.markup == null ? '' : esc(nf.format(i.markup))}" inputmode="decimal" placeholder="přirážka výchozí" aria-label="Vlastní přirážka v %"></td>
      <td class="total" data-sell>${kc(i.final_price)}</td>
      <td class="del"><button class="quiet icon" data-act="delItem" data-id="${esc(i.id)}" aria-label="Smazat položku">×</button></td>
    </tr>`;
  }).join('');
  $('#itemsTable').innerHTML = `<div class="table-wrap"><table class="items">
    <thead><tr><th>Název</th><th>Jedn.</th><th>Druh</th><th class="right">Cena</th><th class="right">Přirážka %</th><th class="right">Prodejní</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="muted">Nic nenalezeno.</td></tr>'}</tbody></table></div>`;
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
}

function renderImport() {
  const box = $('#import');
  const res = S.imp.result;
  box.innerHTML = `
    <h2>Nahrát ceník</h2>
    <p class="muted">PDF, fotka ceníku nebo CSV (z Excelu přes Uložit jako → CSV). Položky přečte AI, vy je před uložením zkontrolujete.</p>
    <div class="stack">
      <input type="file" id="importFile" accept=".pdf,image/*,.csv,.txt,.tsv" aria-label="Soubor s ceníkem">
      <label>…nebo vložte text ceníku<textarea id="importText" placeholder="Název – jednotka – cena"></textarea></label>
      <div class="row"><button class="primary" data-act="runImport">Přečíst ceník</button></div>
    </div>
    ${res ? `
      <div class="proposal">
        ${res.warnings.length ? `<p>Zkontrolujte:</p><ul>${res.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        ${res.items.length ? `<p><b>Nalezeno ${res.items.length} položek.</b> Odškrtněte, co nechcete, a upravte případné chyby.</p>
          <div class="table-wrap"><table class="imp"><thead><tr><th></th><th>Kategorie</th><th>Název</th><th>Jedn.</th><th>Druh</th><th class="right">Cena bez DPH</th></tr></thead><tbody>
          ${res.items.map((i, k) => `<tr data-imp="${k}">
            <td class="chk"><input type="checkbox" data-impf="checked" ${i.checked ? 'checked' : ''} aria-label="Uložit položku"></td>
            <td class="cat"><input data-impf="category" value="${esc(i.category)}" placeholder="Kategorie" aria-label="Kategorie"></td>
            <td class="name"><input data-impf="name" value="${esc(i.name)}" placeholder="Název" aria-label="Název"></td>
            <td class="unit"><input data-impf="unit" value="${esc(i.unit)}" placeholder="Jedn." aria-label="Jednotka"></td>
            <td class="kind"><select data-impf="kind" aria-label="Druh">${Object.entries(KIND).map(([kk, v]) => `<option value="${kk}" ${i.kind === kk ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
            <td class="price"><input data-impf="price" value="${esc(nf.format(i.price))}" inputmode="decimal" placeholder="Cena" aria-label="Cena bez DPH"></td>
          </tr>`).join('')}</tbody></table></div>
          <div class="row" style="margin-top:12px"><button class="primary" data-act="saveImport">Uložit vybrané do ceníku</button><button class="quiet" data-act="clearImport">Zahodit</button></div>`
          : '<p class="muted">V dokumentu jsem nenašel žádné položky s cenou.</p>'}
      </div>` : ''}`;
}

async function runImport(btn) {
  const file = $('#importFile').files[0];
  const text = $('#importText').value;
  if (!file && !text.trim()) { toast('Vyberte soubor nebo vložte text.'); return; }
  const fd = new FormData();
  if (file) fd.append('file', file);
  if (text.trim()) fd.append('text', text);
  busy(btn, true, 'Čtu ceník… (může to trvat i minutu)');
  try {
    const r = await api('POST', '/api/ai/import-pricelist', fd);
    r.items.forEach((i) => { i.checked = true; });
    S.imp.result = r;
    S.imp.open = true;
    renderImport();
  } catch (e) { toast(e.message); busy(btn, false); }
}

async function saveImport(btn) {
  const items = S.imp.result.items.filter((i) => i.checked).map(({ category, name, unit, kind, price }) => ({ category, name, unit, kind, price }));
  if (!items.length) { toast('Není vybraná žádná položka.'); return; }
  busy(btn, true, 'Ukládám…');
  try {
    await api('POST', '/api/items/bulk', { items });
    S.imp = { open: false, busy: false, result: null };
    toast(`Uloženo ${items.length} položek do ceníku.`);
    await viewItems();
  } catch (e) { toast(e.message); busy(btn, false); }
}

// ---------- Firmy ----------
const COMPANY_FIELDS = [
  ['name', 'Název firmy / jméno', 'organization'], ['dic', 'DIČ', ''], ['street', 'Ulice a číslo', 'address-line1'],
  ['city', 'Obec', 'address-level2'], ['zip', 'PSČ', 'postal-code'], ['bank_account', 'Číslo účtu', ''], ['iban', 'IBAN', ''],
  ['phone', 'Telefon', 'tel'], ['email', 'E-mail', 'email'],
];

async function viewCompanies(id) {
  S.companies = (await api('GET', '/api/companies')).companies;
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
  c = c || { vat_payer: 0, is_default: S.companies.length ? 0 : 1 };
  render(`
    <div class="head"><div><p class="muted"><a href="#/firmy">Firmy</a></p><h1>${c.id ? esc(c.name) : 'Nová firma'}</h1></div></div>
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
    toast('Údaje načteny z ARES. Plátcovství DPH a účet zkontrolujte.');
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
    toast('Firma uložena.');
    location.hash = '#/firmy';
  } catch (e) { $('#formErr').textContent = e.message; busy(btn, false); }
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
        <label>Obor<input name="trade" value="${esc(st.trade)}" placeholder="např. ploty a brány"></label>
        <label>Přirážka na práci (%)<input name="markupWork" value="${esc(nf.format(st.markupWork))}" inputmode="decimal"></label>
        <label>Přirážka na materiál (%)<input name="markupMaterial" value="${esc(nf.format(st.markupMaterial))}" inputmode="decimal"></label>
        <label>Sazba DPH (%)<input name="vatRate" value="${esc(nf.format(st.vatRate))}" inputmode="decimal"></label>
        <label>Platnost nabídky (dní)<input name="quoteValidDays" value="${esc(st.quoteValidDays)}" inputmode="numeric"></label>
        <label class="wide">Výchozí poznámka pod nabídkou<textarea name="quoteNote">${esc(st.quoteNote)}</textarea></label>
      </div>
      <p class="muted small">Obor pomáhá AI lépe pochopit vaše zakázky. Změna přirážky se projeví u nově přidaných položek, hotové nabídky zůstanou beze změny.</p>
      <div class="row"><button class="primary" type="submit">Uložit nastavení</button></div>
    </form>
    ${planSection()}
    <section class="section">
      <h2>Přihlášení</h2>
      <p>${esc(S.me.user.email)}</p>
      <button data-act="logout">Odhlásit se</button>
    </section>`);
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
      ${box('Vytvořené nabídky', u.quotesCreated, p.quotes)}
      ${box('Firmy', u.companies, p.companies)}
    </div>
    ${p.id === 'free' ? '<p>Zkušební verze obsahuje jednu nabídku a 5 dotazů na AI. Pro další práci si vyberte tarif. Ceny najdete na <a href="/#cenik">krafto.cz</a>, tarif vám zatím aktivujeme po domluvě na <a href="mailto:kontakt@krafto.cz">kontakt@krafto.cz</a>.</p>' : ''}
  </section>`;
}

async function submitSettings(form) {
  const btn = $('button[type=submit]', form);
  busy(btn, true, 'Ukládám…');
  try {
    const r = await api('PUT', '/api/settings', Object.fromEntries(new FormData(form)));
    S.me.tenant.settings = r.settings;
    S.me.tenant.name = form.tenantName.value || S.me.tenant.name;
    toast('Nastavení uloženo.');
  } catch (e) { toast(e.message); }
  busy(btn, false);
}

// ---------- Neaktivní účet ----------
function viewInactive() {
  const pending = S.me.tenant.status === 'pending';
  $('#tabs').hidden = true;
  render(`<div class="section empty">
    <h1>${pending ? 'Účet čeká na schválení' : 'Účet je zablokovaný'}</h1>
    <p>${pending
      ? 'Děkujeme za registraci. Jakmile účet schválíme, můžete začít tvořit nabídky. Stačí se pak znovu přihlásit nebo obnovit stránku.'
      : 'Pokud jde o omyl, napište na kontakt@krafto.cz.'}</p>
    <div class="row"><button data-act="reload">Zkontrolovat znovu</button><button class="quiet" data-act="logout">Odhlásit se</button></div>
  </div>`);
}

// ---------- Správa platformy (admin) ----------
const TENANT_STATUS = { active: 'Aktivní', pending: 'Čeká na schválení', blocked: 'Zablokovaný' };

async function viewAdmin() {
  const r = await api('GET', '/api/admin/tenants');
  S.admin = r;
  const t = r.tenants;
  const mb = (b) => nf.format(Math.round((b || 0) / 104857.6) / 10);
  const pending = t.filter((x) => x.status === 'pending').length;
  const usd = (u) => (u || 0) / 1e6;
  const costTxt = (u) => `${usd(u).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
  const monthTotal = t.reduce((sum, x) => sum + (x.ai_cost_month_uusd || 0), 0);
  render(`
    <div class="head"><div><h1>Správa účtů</h1>
      <p class="muted">${t.length} účtů${pending ? `, ${pending} čeká na schválení` : ''}. Registrace: ${r.registrationMode === 'approval' ? 'se schválením' : 'otevřená'}. AI limit podle tarifu (zkušební celkem, ostatní za měsíc), bezpečnostní strop ${r.dailyAiLimit} dotazů denně. Tarif „Tester“ je zdarma pro řemeslníky, kteří aplikaci testují. Náklady na AI tento měsíc: <b>${costTxt(monthTotal)}</b> (odhad podle ceníku Claude API).</p></div></div>
    <section class="section"><div class="table-wrap"><table class="admin-table">
      <thead><tr><th>Účet</th><th>Stav</th><th class="right">Nabídky</th><th class="right">Ceník</th><th class="right">Fotky MB</th><th class="right">AI dnes/měsíc</th><th class="right">Náklad AI</th><th>Tarif</th><th class="right">Vlastní limit</th><th>Přihlášení</th><th></th></tr></thead>
      <tbody>${t.map((x) => `<tr data-tenant="${esc(x.id)}">
        <td><b>${esc(x.name)}</b><br><span class="muted small">${esc(x.email || '')}, od ${dateCz(x.created)}</span>
          <br><button type="button" class="tester-toggle ${x.plan === 'tester' ? 'on' : ''}" data-act="adminTester" aria-pressed="${x.plan === 'tester'}">${x.plan === 'tester' ? 'Testovací účet, vše zdarma' : 'Označit jako testovací'}</button></td>
        <td><span class="status ${x.status === 'active' ? 'prijata' : x.status === 'blocked' ? 'zamitnuta' : ''}">${TENANT_STATUS[x.status] || x.status}</span></td>
        <td class="right num">${x.quotes}</td><td class="right num">${x.items}</td><td class="right num">${mb(x.file_bytes)}</td>
        <td class="right num">${x.ai_today || 0} / ${x.ai_month || 0}</td>
        <td class="right num">${costTxt(x.ai_cost_month_uusd)}</td>
        <td><select data-plan aria-label="Tarif účtu">${Object.entries(r.plans).map(([k, p]) => `<option value="${k}" ${x.plan === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></td>
        <td class="qty"><input data-ailimit value="${x.ai_limit == null ? '' : esc(x.ai_limit)}" placeholder="${(r.plans[x.plan] || r.plans.free).ai}" inputmode="numeric" aria-label="Vlastní limit AI dotazů"></td>
        <td class="small">${x.last_login ? dateCz(x.last_login) : '–'}</td>
        <td><div class="row">
          ${x.status !== 'active' ? `<button data-act="adminStatus" data-status="active">${x.status === 'pending' ? 'Schválit' : 'Odblokovat'}</button>` : ''}
          ${x.status !== 'blocked' && x.email !== S.me.user.email ? '<button class="quiet" data-act="adminStatus" data-status="blocked">Zablokovat</button>' : ''}
        </div></td>
      </tr>`).join('')}</tbody></table></div></section>`);
}

async function adminUpdate(tr, patch) {
  const x = S.admin.tenants.find((t) => t.id === tr.dataset.tenant);
  const body = { status: x.status, ai_limit: x.ai_limit, plan: x.plan, ...patch };
  try {
    await api('PUT', `/api/admin/tenants/${x.id}`, body);
    Object.assign(x, body);
    return true;
  } catch (e) { toast(e.message); return false; }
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
  print: async () => { await flushSave(); printQuote(); },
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
  applyIntake: () => applyIntake(),
  clearIntake: () => { S.intake.result = null; renderIntake(); },
  delIntakeImg: (el) => { S.intake.images.splice(Number(el.dataset.i), 1); renderIntake(); },
  delFile: async (el) => {
    if (!confirm('Smazat fotku?')) return;
    try { await api('DELETE', `/api/files/${el.dataset.id}`); S.quote.files = S.quote.files.filter((f) => f.id !== el.dataset.id); renderFiles(); } catch (e) { toast(e.message); }
  },
  toggleImport: () => { const b = $('#import'); b.hidden = !b.hidden; S.imp.open = !b.hidden; if (!b.hidden) b.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  runImport: (el) => runImport(el),
  saveImport: (el) => saveImport(el),
  clearImport: () => { S.imp.result = null; renderImport(); },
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
  adminTester: async (el) => {
    const tr = el.closest('tr');
    const x = S.admin.tenants.find((t) => t.id === tr.dataset.tenant);
    const on = x.plan !== 'tester';
    if (await adminUpdate(tr, { plan: on ? 'tester' : 'free', status: on ? 'active' : x.status })) {
      toast(on ? 'Účet je testovací, má vše zdarma.' : 'Účet je zpět ve zkušební verzi.');
      viewAdmin();
    }
  },
  adminStatus: async (el) => {
    const tr = el.closest('tr');
    const name = $('b', tr).textContent;
    if (el.dataset.status === 'blocked' && !confirm(`Zablokovat účet ${name}? Uživatel se hned odhlásí.`)) return;
    if (await adminUpdate(tr, { status: el.dataset.status })) { toast('Účet upraven.'); viewAdmin(); }
  },
  logout: async () => { await api('POST', '/api/auth/logout'); S.me = null; $('#tabs').hidden = false; location.hash = ''; showAuth('login'); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) actions[el.dataset.act](el, e);
  if (!e.target.closest('.picker') && $('#pickres')) $('#pickres').hidden = true;
});

document.addEventListener('submit', (e) => {
  const f = e.target;
  const kind = f.dataset.form;
  if (!kind) return;
  e.preventDefault();
  if (kind === 'login' || kind === 'register') return submitAuth(f, kind);
  if (kind === 'company') return submitCompany(f);
  if (kind === 'settings') return submitSettings(f);
  if (kind === 'addItem') {
    const data = Object.fromEntries(new FormData(f));
    api('POST', '/api/items', data).then(() => { toast('Položka přidána.'); S.itemFilter = ''; return viewItems(); }).catch((err) => toast(err.message));
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.q && S.quote) {
    S.quote[el.dataset.q] = el.value;
    if (el.dataset.q === 'company_id') updateTotals();
    scheduleSave();
  } else if (el.dataset.l && S.quote) {
    const tr = el.closest('tr');
    const line = S.quote.lines[Number(tr.dataset.i)];
    const f = el.dataset.l;
    line[f] = f === 'qty' || f === 'unit_price' ? toNum(el.value) : el.value;
    $('[data-total]', tr).textContent = kc(toNum(line.qty) * toNum(line.unit_price));
    updateTotals();
    scheduleSave();
  } else if (el.dataset.intake === 'text') {
    S.intake.text = el.value;
  } else if (el.id === 'pickq') {
    renderPicker(el.value);
  } else if (el.id === 'itemFilter') {
    S.itemFilter = el.value;
    renderItemsTable();
  } else if (el.dataset.impf) {
    const i = S.imp.result.items[Number(el.closest('tr').dataset.imp)];
    i[el.dataset.impf] = el.type === 'checkbox' ? el.checked : el.dataset.impf === 'price' ? toNum(el.value) : el.value;
  } else if (el.dataset.prop) {
    S.intake.result.lines[Number(el.dataset.prop)].checked = el.checked;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'intakePhotos') { addIntakePhotos([...el.files]); el.value = ''; }
  else if (el.id === 'quotePhotos') { uploadQuotePhotos([...el.files]); el.value = ''; }
  else if (el.dataset.f && el.closest('tr[data-item]')) saveItemRow(el.closest('tr[data-item]'));
  else if ('plan' in el.dataset && el.closest('tr[data-tenant]')) {
    adminUpdate(el.closest('tr'), { plan: el.value }).then((ok) => ok && toast('Tarif změněn.'));
  }
  else if ('ailimit' in el.dataset) {
    const v = el.value.trim();
    adminUpdate(el.closest('tr'), { ai_limit: v === '' ? null : toNum(v) }).then((ok) => ok && toast('AI limit uložen.'));
  }
});

window.addEventListener('beforeunload', (e) => { if (S.save.timer || S.save.running) { e.preventDefault(); e.returnValue = ''; } });

router();
