#!/usr/bin/env python3
"""Tým: autor a poslední editor nabídky, dva lidé na jedné nabídce, mazání, e-mail o přijetí a spotřeba AI podle členů."""
import concurrent.futures, glob, os, subprocess, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from helpers import B, FAILS, ROOT, client, ok, sql, today
from tym_helpers import PW, accept, e, invite, plan, register, team

boss = register('sef')
sql(f"UPDATE users SET email_verified = 1 WHERE id = '{boss.uid}'")
fa = boss.post(f'{B}/api/companies', json={'name': 'Firma A'}).json()['id']
plan(boss, 'tym')
fb = boss.post(f'{B}/api/companies', json={'name': 'Firma B'}).json()['id']
petr = accept(invite(boss, e('petr'), all_companies=False, companies=[fa])[1], 'Petr Novák')[0]
jana = accept(invite(boss, e('jana'))[1], 'Jana Malá')[0]

def put(c, q, title='T', rev=None, ed=None, n=1, co=fa, **kw):
    return c.put(f'{B}/api/quotes/{q}', json={'company_id': co, 'title': title, 'status': 'koncept', 'editor': ed or c.headers['cf-connecting-ip'], **({'rev': rev} if rev is not None else {}),
                                              'lines': [{'name': f'{title}{i}', 'kind': 'prace', 'unit': 'ks', 'qty': 1, 'unit_price': 100} for i in range(n)], **kw})
get = lambda c, q: c.get(f'{B}/api/quotes/{q}').json()['quote']

# ---------- Autor a poslední editor ----------
q = petr.post(f'{B}/api/quotes').json()['id']
x = get(boss, q)
ok(x['created_name'] == 'Petr Novák' and x['edited_name'] is None, 'nová nabídka má autora a zatím žádnou úpravu')
put(petr, q, 'Plot')
put(jana, q, 'Plot')
x = get(boss, q)
ok(x['created_name'] == 'Petr Novák' and x['edited_name'] == 'Jana Malá' and x['edited_at'] > time.time() * 1000 - 60000, 'autor zůstává, poslední úprava je od Jany')
ok('created_by' not in x and 'edited_by' not in x, 'vnitřní ID lidí se nevydávají')
ok([y['created_name'] for y in boss.get(f'{B}/api/quotes').json()['quotes']] == ['Petr Novák'], 'autor je i v seznamu')
petr.put(f'{B}/api/quotes/{q}', json={'company_id': fa, 'title': 'Plot', 'created_name': 'Podvrh', 'created_by': boss.uid, 'edited_name': 'Podvrh', 'lines': []})
x = get(boss, q)
ok(x['created_name'] == 'Petr Novák' and x['edited_name'] == 'Petr Novák', 'autora ani editora nejde podvrhnout')

# ---------- Dva lidé na jedné nabídce ----------
rev = get(boss, q)['rev']
ok(put(petr, q, 'Petr', rev).status_code == 200, 'první uloží')
r = put(jana, q, 'Jana', rev)
ok(r.status_code == 409 and r.json()['code'] == 'stale' and 'Petr Novák' in r.json()['error'], f"druhý dostane upozornění, kdo ho předběhl: {r.json()['error']}")
mixed, wins = 0, []
for k in range(12):
    rev = get(boss, q)['rev']
    with concurrent.futures.ThreadPoolExecutor(3) as ex:
        res = list(ex.map(lambda a: put(a[0], q, a[1], rev, n=a[2]), [(petr, 'P', 2), (jana, 'J', 5), (boss, 'S', 9)]))
    x = get(boss, q)
    names = {l['name'][0] for l in x['lines']}
    wins.append(sum(r.status_code == 200 for r in res))
    mixed += names != {x['title']} or x['total'] != 100 * len(x['lines']) or len(x['lines']) != {'P': 2, 'J': 5, 'S': 9}[x['title']]
ok(mixed == 0 and set(wins) == {1}, f'při uložení ve stejnou chvíli projde vždy jen jeden a položky se nesmíchají {wins}')
bad = 0
for k in range(8):
    n = boss.post(f'{B}/api/quotes').json()['id']
    put(boss, n, 'A')
    rev = get(boss, n)['rev']
    with concurrent.futures.ThreadPoolExecutor(2) as ex:
        f1 = ex.submit(lambda: boss.post(f'{B}/api/quotes/{n}/invoice', json={}))
        f2 = ex.submit(lambda: put(jana, n, 'B', rev, n=7))
        inv, sav = f1.result(), f2.result()
    x = get(boss, n)
    pdf_total = x['total']
    bad += inv.status_code != 200 or (sav.status_code == 200 and x['status'] != 'fakturovana') or x['total'] != 100 * len(x['lines'])
ok(bad == 0, 'vystavení faktury a úprava ve stejnou chvíli nenechá na faktuře jiný součet než položky')

# ---------- Mazání ----------
d = petr.post(f'{B}/api/quotes').json()['id']
ok(get(petr, d)['can_delete'] and not get(jana, d)['can_delete'] and get(boss, d)['can_delete'], 'aplikace ví, kdo smí nabídku smazat')
ok(jana.delete(f'{B}/api/quotes/{d}').status_code == 403 and petr.delete(f'{B}/api/quotes/{d}').status_code == 200, 'svůj koncept kolega smaže, cizí ne')
d = petr.post(f'{B}/api/quotes').json()['id']
put(petr, d, 'Poslaná')
petr.post(f'{B}/api/quotes/{d}/share', json={'publish': True})
ok(petr.delete(f'{B}/api/quotes/{d}').status_code == 403, 'nabídku, kterou už má zákazník, kolega nesmaže')
petr.delete(f'{B}/api/quotes/{d}/share')
ok(petr.delete(f'{B}/api/quotes/{d}').status_code == 403, 'ani po zrušení odkazu')
ok(boss.delete(f'{B}/api/quotes/{d}').status_code == 200, 'majitel ano')

# ---------- E-mail o přijetí ----------
def recipients(since):
    out = set()
    for _ in range(20):
        for f in glob.glob(os.path.join(ROOT, '.wrangler/tmp/email/*/email-text/*.txt')):
            if os.path.getmtime(f) >= since and 'přijal(a) nabídku' in open(f, encoding='utf-8').read():
                out.add(f)
        if out: break
        time.sleep(0.3)
    log = open('/tmp/dev.log', encoding='utf-8', errors='ignore').read()
    return out, log[log.rfind('Zákazník přijal nabídku') - 600:]
d = petr.post(f'{B}/api/quotes').json()['id']
put(petr, d, 'Pro zákazníka')
url = petr.post(f'{B}/api/quotes/{d}/share', json={'publish': True}).json()['url']
html = client('10.62.8.2').get(url).text
ok('Pro zákazníka' in html and 'Petr Novák' not in html and e('petr') not in html, 'zákazník na odkazu nevidí, kdo z týmu nabídku dělal')
t0 = time.time()
r = client('10.62.8.1').post(url + '/prijmout', data={'name': 'Karel', 'version': 1}, allow_redirects=False)
files, log = recipients(t0)
ok(r.status_code == 303 and files and boss.email in log and e('petr') in log and e('jana') not in log, 'o přijetí dostane e-mail majitel a autor nabídky, ostatní ne')

# ---------- Spotřeba AI ----------
ai = lambda c: c.post(f'{B}/api/ai/intake', json={'text': 'plot 20 metrů'})
r = [ai(petr), ai(petr), ai(jana)]
ok(all(x.status_code == 200 for x in r), 'AI funguje kolegům')
t = team(boss)['ai']
ok({p['name']: p['month'] for p in t['people']} == {'Petr Novák': 2, 'Jana Malá': 1} and t['limit'] == 250 and t['used'] == 3 and boss.get(f'{B}/api/me').json()['plan']['usage']['aiMonth'] == 3, 'spotřeba je rozepsaná po lidech a sedí se společným limitem')
r = petr.post(f'{B}/api/ai/transcribe', files={'audio': ('a.webm', b'x' * 100, 'audio/webm')})
ok(r.status_code >= 400 and {p['name']: p['month'] for p in team(boss)['ai']['people']}['Petr Novák'] == 2, 'nepovedený dotaz se členovi vrátí')
sql(f"UPDATE tenants SET ai_limit = 3 WHERE id = '{boss.tid}'")
ok(ai(jana).status_code == 402 and ai(boss).status_code == 402, 'limit je společný pro všechny')
sql(f"UPDATE tenants SET ai_limit = NULL WHERE id = '{boss.tid}'")

# ---------- Po odebrání člena zůstanou dokumenty i jméno ----------
pid = [m for m in team(boss)['members'] if m['name'] == 'Petr Novák'][0]['id']
boss.delete(f'{B}/api/team/members/{pid}')
x = get(boss, d)
ok(x['created_name'] == 'Petr Novák' and x['lines'] and boss.get(f'{B}/api/quotes/{d}/pdf').status_code == 200, 'nabídka odebraného zůstala i se jménem a PDF')
p = [y for y in team(boss)['ai']['people'] if y['name'] == 'Petr Novák'][0]
ok(p['gone'] and p['month'] == 2, 'jeho spotřeba AI je v přehledu dál, označená jako bývalý člen')

print('\n' + ('VŠE OK' if not FAILS else f'NEPROŠLO {len(FAILS)}: ' + '; '.join(FAILS)))
sys.exit(1 if FAILS else 0)
