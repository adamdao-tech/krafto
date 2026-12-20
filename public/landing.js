// Úvodní stránka: přepínání délky předplatného v ceníku a odkaz do aplikace pro přihlášené.
'use strict';

// Staré odkazy na aplikaci (krafto.cz/#/nabidky…) přesměrujeme na /app.
if (location.hash.startsWith('#/')) location.replace('/app' + location.hash);

// Celkové ceny za období (Kč). Musí odpovídat src/plans.js a podmínkám.
const PRICES = {
  start: { 1: 249, 3: 709, 6: 1349, 12: 2390 },
  profi: { 1: 449, 3: 1279, 6: 2419, 12: 4290 },
  tym: { 1: 849, 3: 2419, 6: 4579, 12: 8149 },
};
const PERIOD_TEXT = { 1: '', 3: 'za 3 měsíce', 6: 'za 6 měsíců', 12: 'za rok' };
const fmt = (n) => new Intl.NumberFormat('cs-CZ').format(n) + ' Kč';

function setPeriod(m) {
  document.querySelectorAll('.period button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.period === String(m))));
  document.querySelectorAll('.price-row td[data-plan]').forEach((td) => {
    const total = PRICES[td.dataset.plan][m];
    td.querySelector('.price').textContent = fmt(Math.round(total / m));
    td.querySelector('.per').textContent = 'měsíčně';
    td.querySelector('.total').textContent = m === 1 ? '' : `${fmt(total)} ${PERIOD_TEXT[m]}`;
  });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('.period button');
  if (b) setPeriod(Number(b.dataset.period));
});

document.addEventListener('DOMContentLoaded', () => {
  setPeriod(1);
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
