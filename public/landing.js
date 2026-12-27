// Úvodní stránka: ceník tarifů z /api/plans (zdroj je src/plans.js), přepínání délky předplatného
// a odkaz do aplikace pro přihlášené. Čísla v index.html jsou výchozí text pro případ, že API neodpoví.
'use strict';

// Staré odkazy na aplikaci (krafto.cz/#/nabidky…) přesměrujeme na /app.
if (location.hash.startsWith('#/')) location.replace('/app' + location.hash);

const PERIOD_TEXT = { 1: '', 3: 'za 3 měsíce', 6: 'za 6 měsíců', 12: 'za rok' };
const fmt = (n) => new Intl.NumberFormat('cs-CZ').format(n) + ' Kč';
// České tvary podle počtu: 1 nabídka, 2–4 nabídky, 5 a víc nabídek.
const plural = (n, one, few, many) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

let PLANS = null; // { trial, plans, packs } z /api/plans
let period = 1;

function setPeriod(m) {
  period = m;
  document.querySelectorAll('.period button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.period === String(m))));
  if (!PLANS) return; // ceny ještě nedorazily, doplní se po načtení
  document.querySelectorAll('.plan[data-plan]').forEach((card) => {
    const plan = PLANS.plans.find((p) => p.id === card.dataset.plan);
    const total = plan && plan.prices[m];
    if (!total) return;
    card.querySelector('.price').textContent = fmt(Math.round(total / m));
    card.querySelector('.per').textContent = 'měsíčně';
    card.querySelector('.total').textContent = m === 1 ? '' : `${fmt(total)} ${PERIOD_TEXT[m]}, ušetříte ${fmt(plan.prices[1] * m - total)}`;
  });
}

function fillPlans(data) {
  const set = (sel, text) => document.querySelectorAll(sel).forEach((el) => { el.textContent = text; });
  const packs = data.packs.map((k) => `${k.calls} za ${fmt(k.price)}`).join(', ');
  data.plans.forEach((p) => {
    set(`[data-plan-ai="${p.id}"]`, plural(p.aiMonth, 'dotaz', 'dotazy', 'dotazů'));
    set(`[data-plan-companies="${p.id}"]`, String(p.companies));
    if (p.seats > 1) document.querySelectorAll(`[data-plan-seats="${p.id}"]`).forEach((el) => { el.textContent = `Až ${plural(p.seats, 'člověk', 'lidé', 'lidí')} v týmu, každý s vlastním přihlášením`; el.hidden = false; });
  });
  if (packs) set('[data-packs]', packs);
  const t = data.trial;
  set('[data-trial="days"]', plural(t.days, 'den', 'dny', 'dní'));
  set('[data-trial="quotes"]', plural(t.quotes, 'nabídka', 'nabídky', 'nabídek'));
  set('[data-trial="ai"]', plural(t.ai, 'dotaz', 'dotazy', 'dotazů'));
  if (t.mails) set('[data-trial="mails"]', plural(t.mails, 'e-mail', 'e-maily', 'e-mailů'));
  PLANS = data;
  setPeriod(period);
}

function loadPlans() {
  fetch('/api/plans').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((data) => {
      if (!data || !Array.isArray(data.plans) || !Array.isArray(data.packs) || !data.trial) throw new Error('Neplatná data');
      fillPlans(data);
    })
    .catch(() => {
      // Bez ceníku z API zůstanou výchozí měsíční ceny z HTML; delší období bez dat přepnout nejde.
      const sw = document.querySelector('.period');
      if (sw) sw.hidden = true;
      setPeriod(1);
    });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('.period button');
  if (b) setPeriod(Number(b.dataset.period));
});

document.addEventListener('DOMContentLoaded', () => {
  // Odkaz na konkrétní otázku (např. krafto.cz/#eet) ji rovnou rozbalí.
  const q = location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  if (q && q.tagName === 'DETAILS') q.open = true;
  setPeriod(1);
  loadPlans();
  // Přihlášenému uživateli nabídneme rovnou aplikaci.
  fetch('/api/me', { credentials: 'same-origin' }).then((r) => {
    if (!r.ok) return;
    const login = document.getElementById('loginLink');
    const tryBtn = document.getElementById('tryLink');
    login.hidden = true;
    tryBtn.textContent = 'Otevřít aplikaci';
    tryBtn.href = '/app';
  }).catch(() => {});
});
