// Stránka krafto.cz/status: živý stav částí služby a oznámení o údržbě. Obnovuje se každou minutu.
'use strict';

const OVERALL = {
  ok: 'Všechno funguje',
  degraded: 'Část služby má potíže',
  maintenance: 'Probíhá plánovaná údržba',
  down: 'Služba teď nefunguje',
};
const STATE = { ok: 'Funguje', degraded: 'Potíže', down: 'Nefunguje', off: 'Připravujeme' };
const KIND = { maintenance: 'Údržba', incident: 'Výpadek', info: 'Informace' };

const fmt = (t) => new Date(t).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const time = (t) => new Date(t).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function noticeItem(n) {
  const li = el('li', `notice ${n.kind}`);
  const head = el('p', 'notice-head');
  head.append(el('span', 'kind', KIND[n.kind] || n.kind), el('b', null, n.title));
  li.append(head);
  let when = fmt(n.starts);
  if (n.ends) when += sameDay(n.starts, n.ends) ? `–${time(n.ends)}` : ` až ${fmt(n.ends)}`;
  if (n.resolved_at) when += `, vyřešeno ${fmt(n.resolved_at)}`;
  li.append(el('p', 'muted small', when));
  if (n.body) li.append(el('p', 'body', n.body));
  return li;
}

function fill(id, items, empty) {
  const ul = document.getElementById(id);
  ul.textContent = '';
  if (!items.length && empty) ul.append(el('li', 'muted', empty));
  items.forEach((n) => ul.append(noticeItem(n)));
}

async function load() {
  const overall = document.getElementById('overall');
  try {
    const r = await fetch('/api/status', { cache: 'no-store' }).then((x) => x.json());
    overall.textContent = '';
    overall.append(el('span', `state ${r.overall}`, OVERALL[r.overall] || r.overall));

    const comp = document.getElementById('components');
    comp.textContent = '';
    r.components.forEach((c) => {
      const li = el('li');
      li.append(el('span', null, c.name), el('span', `state ${c.state}`, c.note || STATE[c.state] || c.state));
      comp.append(li);
    });

    const active = r.notices.filter((n) => n.phase === 'active');
    const upcoming = r.notices.filter((n) => n.phase === 'upcoming').sort((a, b) => a.starts - b.starts);
    const past = r.notices.filter((n) => n.phase === 'past');
    document.getElementById('active').hidden = !active.length;
    document.getElementById('upcoming').hidden = !upcoming.length;
    fill('activeList', active);
    fill('upcomingList', upcoming);
    fill('pastList', past, 'Žádné výpadky ani údržby.');
    document.getElementById('checked').textContent = `Zkontrolováno ${time(r.checked)}. Stránka se sama obnovuje každou minutu.`;
  } catch {
    overall.textContent = '';
    overall.append(el('span', 'state down', 'Stav se nepodařilo načíst'));
    document.getElementById('checked').textContent = 'Server neodpovídá. Zkuste stránku obnovit za chvíli.';
  }
}

load();
setInterval(load, 60000);
