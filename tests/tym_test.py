#!/usr/bin/env python3
"""Tým: oprávnění role Kolega a oddělení firem uvnitř jednoho účtu.
Pravidla se čtou přímo ze src/access.js, takže nová cesta se otestuje sama."""
import io, json, re, subprocess, sys, time, zipfile
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from helpers import B, FAILS, ROOT, client, ok, sql, today

run = str(int(time.time()))[-7:]
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082')
PW = 'dlouheheslo123'
RULES = json.loads(subprocess.run(['node', '--input-type=module', '-e', "import {RULES, ROLES} from './src/access.js'; console.log(JSON.stringify([RULES, ROLES]))"],
                                  capture_output=True, text=True, cwd=ROOT).stdout)
RULES, ROLES = RULES
KOLEGA = ROLES['kolega']['perms']


def register(name, ip):
    c = client(ip)
    c.email = f'{name}-{run}@x.cz'
    c.name = name
    r = c.post(f'{B}/api/auth/register', json={'email': c.email, 'password': PW, 'name': name, 'companyName': f'Účet {name}', 'terms': True})
    assert r.status_code == 201, r.text
    c.uid = sql(f"SELECT id FROM users WHERE email = '{c.email}'")[0]['id']
    c.tid = sql(f"SELECT tenant_id FROM memberships WHERE user_id = '{c.uid}'")[0]['tenant_id']
    return c


def login(c):
    c.cookies.clear()
    return c.post(f'{B}/api/auth/login', json={'email': c.email, 'password': PW})


def join(c, owner, companies=None):
    """Přesune člověka do cizího účtu jako kolegu (companies None = všechny firmy)."""
    old = c.tid
    sql(f"UPDATE memberships SET tenant_id = '{owner.tid}', role = 'kolega', all_companies = {1 if companies is None else 0}, created = created + 1000 WHERE user_id = '{c.uid}'")
    for x in companies or []:
        sql(f"INSERT INTO member_companies (tenant_id, user_id, company_id) VALUES ('{owner.tid}', '{c.uid}', '{x}')")
    sql(f"DELETE FROM tenants WHERE id = '{old}'")
    c.tid = owner.tid
    r = login(c)
    assert r.status_code == 200, r.text
    return c


def company(c, name, **kw):
    r = c.post(f'{B}/api/companies', json={'name': name, 'bank_account': '123456789/0800', **kw})
    assert r.status_code == 201, r.text
    return r.json()['id']


def quote(c, co, title, **kw):
    q = c.post(f'{B}/api/quotes').json()
    r = c.put(f"{B}/api/quotes/{q['id']}", json={'company_id': co, 'title': title, 'customer_name': f'Zákazník {title}', 'status': 'koncept',
                                                 'lines': [{'name': 'Práce', 'kind': 'prace', 'unit': 'h', 'qty': 2, 'unit_price': 500}], **kw})
    assert r.status_code == 200, r.text
    return q['id']


def photo(c, q):
    return c.post(f'{B}/api/quotes/{q}/files', files={'file': ('f.png', PNG, 'image/png')}).json()['id']


def expense(c, co, note):
    r = c.post(f'{B}/api/expenses', files={'spent_on': (None, today()), 'amount': (None, '100'), 'note': (None, note), 'company_id': (None, co or ''), 'file': ('u.png', PNG, 'image/png')})
    assert r.status_code == 201, r.text
    return r.json()['id']


def ticket(c, subject):
    r = c.post(f'{B}/api/tickets', files={'subject': (None, subject), 'body': (None, 'text'), 'email': (None, c.email), 'file': ('s.png', PNG, 'image/png')})
    assert r.status_code == 201, r.text
    return r.json()['ticket']['id']


def records(c, co, tag):
    """Od každého druhu záznamu jeden: nabídka s fakturou a platbou, fotka, výdaj, požadavek na podporu."""
    q = quote(c, co, tag)
    f = photo(c, q)
    c.post(f'{B}/api/quotes/{q}/share', json={'publish': True})
    r = c.post(f'{B}/api/quotes/{q}/invoice', json={'deposit': {'amount': 300, 'paid_on': today(), 'method': 'prevod'}})
    assert r.status_code == 200, r.text
    return {'quote': q, 'file': f, 'payment': r.json()['payments'][0]['id'], 'expense': expense(c, co, tag), 'ticket': ticket(c, f'Dotaz {tag}')}


def call(c, rule, ids):
    method, path = rule.split(' ')
    record = (RULES[rule].split(' ') + [None])[1]
    path = path.replace(':id', ids.get(record, 'x' * 36) if record else 'x' * 36).replace(':v', '1').replace(':ico', '27074358')
    kw = {}
    if method in ('POST', 'PUT'):
        kw = {'files': {'x': (None, '1')}} if re.search(r'files$|expenses|tickets|import|transcribe', path) else {'json': {}}
    return c.request(method, B + path, **kw)


# ---------- Příprava: účet se dvěma firmami, kolega jen u firmy A, kolega u všech, cizí účet ----------
boss = register('majitel', '10.61.0.1')
sql(f"UPDATE tenants SET plan = 'tym', plan_until = '{today(30)}' WHERE id = '{boss.tid}'")
sql(f"UPDATE users SET email_verified = 1 WHERE id = '{boss.uid}'")
FA, FB = company(boss, 'Firma A', is_default=False), company(boss, 'Firma B', is_default=True)
petr = join(register('petr', '10.61.0.2'), boss, [FA])
jana = join(register('jana', '10.61.0.3'), boss)
other = register('cizi', '10.61.0.4')
sql(f"UPDATE tenants SET plan = 'tym', plan_until = '{today(30)}' WHERE id = '{other.tid}'")
FX = company(other, 'Firma X')
boss.post(f'{B}/api/items', json={'name': 'Beton', 'price': 1000, 'markup': 25, 'kind': 'beton', 'unit': 'm3'})

RA, RB, RX = records(boss, FA, 'A'), records(boss, FB, 'B'), records(other, FX, 'X')
none = quote(boss, None, 'Bez firmy')

# ---------- Každá cesta z tabulky pravidel ----------
bad = [r for r, v in RULES.items() if v.split(' ')[0] not in KOLEGA and call(petr, r, RA).status_code != 403]
ok(not bad, f'co patří jen majiteli, kolega dostane 403 ({len([1 for v in RULES.values() if v.split(" ")[0] not in KOLEGA])} cest) {bad}')
rec = [r for r, v in RULES.items() if ' ' in v]
bad = [(r, x.status_code) for r in rec for x in [call(petr, r, RB)] if x.status_code != 404]
ok(not bad, f'záznamy firmy B kolega firmy A nenajde ({len(rec)} cest) {bad}')
bad = [(r, x.status_code) for r in rec for c in (petr, jana) for x in [call(c, r, RX)] if x.status_code != 404]
ok(not bad, f'záznamy cizího účtu nenajde žádný kolega ({len(rec) * 2} pokusů) {bad}')
bad = [r for r in RULES if call(client('10.61.0.9'), r, RA).status_code != 401]
ok(not bad, f'bez přihlášení 401 na všech {len(RULES)} cestách {bad}')
bad = [(r, x.status_code) for r in rec if r.startswith('GET') for x in [call(petr, r, RA)] if x.status_code != (404 if 'ticket' in RULES[r] else 200)]
ok(not bad, f'stejné cesty na firmě A fungují, takže 404 výše není jen špatná adresa {bad}')
after = [sql(f"SELECT COUNT(*) AS n FROM {t} WHERE tenant_id = '{boss.tid}'")[0]['n'] for t in ('quotes', 'files', 'payments', 'expenses', 'companies', 'tickets', 'price_items')]
ok(after == [3, 4, 2, 2, 2, 2, 1], f'po všech pokusech v účtu nic nepřibylo ani nezmizelo {after}')

# ---------- Seznamy ----------
j = lambda c, p: c.get(B + p).json()
ok([c['name'] for c in j(petr, '/api/companies')['companies']] == ['Firma A'], 'kolega vidí jen svoji firmu (a bankovní účet té druhé ne)')
ok(len(j(jana, '/api/companies')['companies']) == 2, 'kolega se všemi firmami vidí obě')
ok({q['title'] for q in j(petr, '/api/quotes')['quotes']} == {'A'}, 'v seznamu nabídek je jen firma A, bez nabídky bez firmy')
ok({q['title'] for q in j(jana, '/api/quotes')['quotes']} == {'A', 'B', 'Bez firmy'}, 'kolega se všemi firmami vidí všechny nabídky')
inv = j(petr, '/api/invoices')
ok([x['title'] for x in inv['invoices']] == ['A'] and inv['totals'] == {'month': 300, 'year': 300, 'open': 700, 'late': 0}, f"faktury a součty jen za firmu A {inv['totals']}")
inv = j(petr, f'/api/invoices?company={FB}')
ok(inv['invoices'] == [] and inv['totals']['year'] == 0, 'filtr na cizí firmu nic neukáže ani v součtech')
e = j(petr, '/api/expenses')
ok([x['note'] for x in e['expenses']] == ['A'] and e['totals']['year'] == 100 and e['count'] == 1, 'výdaje a součty jen za firmu A')
ok([t['subject'] for t in j(petr, '/api/tickets')['tickets']] == [], 'kolega nevidí majitelovy požadavky na podporu')
mine = ticket(petr, 'Moje otázka')
ok(petr.get(f'{B}/api/tickets/{mine}').status_code == 200 and jana.get(f'{B}/api/tickets/{mine}').status_code == 404 and boss.get(f'{B}/api/tickets/{mine}').status_code == 200,
   'svůj požadavek vidí kolega a majitel, jiný kolega ne')
fid = sql(f"SELECT id FROM files WHERE ticket_id = '{RA['ticket']}'")[0]['id']
ok(petr.get(f'{B}/api/files/{fid}').status_code == 404 and jana.get(f'{B}/api/files/{fid}').status_code == 404 and boss.get(f'{B}/api/files/{fid}').status_code == 200,
   'příloha majitelova požadavku na podporu je kolegům skrytá')

# ---------- Export pro účetní ----------
def pack(c, extra=''):
    r = c.get(f'{B}/api/invoices/export?from={today()[:4]}-01-01&to={today()[:4]}-12-31{extra}')
    if r.status_code != 200:
        return r.status_code, ''
    z = zipfile.ZipFile(io.BytesIO(r.content))
    return z.namelist(), ''.join(z.read(n).decode('utf-8', 'ignore') for n in z.namelist() if n.endswith(('.csv', '.txt')))
names, text = pack(petr)
ok(len([n for n in names if n.startswith('faktury/')]) == 1 and len([n for n in names if n.startswith('uctenky/')]) == 1 and 'Firma A' in text and 'Firma B' not in text and 'Zákazník B' not in text,
   'podklady pro účetní obsahují jen firmu A')
ok('Firma: Firma A' in text and 'Více firem' not in text, 'Čtěte.txt kolegovi neprozradí, že má účet další firmy')
ok(pack(petr, f'&company={FB}')[0] == 404, 'podklady za cizí firmu kolega nedostane')
names, text = pack(boss)
ok(len([n for n in names if n.startswith('faktury/')]) == 2, 'majitel má v podkladech obě firmy')

# ---------- Zápis ----------
r = petr.post(f'{B}/api/quotes')
q = r.json()['id']
ok(sql(f"SELECT company_id FROM quotes WHERE id = '{q}'")[0]['company_id'] == FA, 'nová nabídka kolegy je za jeho firmu, i když výchozí je jiná')
body = {'title': 'Petrova', 'lines': [{'name': 'X', 'qty': 1, 'unit_price': 10}]}
ok(petr.put(f'{B}/api/quotes/{q}', json={**body, 'company_id': FB}).status_code == 400, 'nabídku nejde přesunout pod cizí firmu')
ok(petr.put(f'{B}/api/quotes/{q}', json={**body, 'company_id': None}).status_code == 400, 'ani nechat bez dodavatele')
ok(petr.put(f'{B}/api/quotes/{q}', json={**body, 'company_id': FA}).status_code == 200, 'pod svou firmou ji uloží')
ok(petr.post(f'{B}/api/expenses', files={'spent_on': (None, today()), 'amount': (None, '5'), 'note': (None, 'x'), 'company_id': (None, FB)}).status_code == 400, 'výdaj za cizí firmu kolega nezapíše')
n = petr.post(f'{B}/api/expenses', files={'spent_on': (None, today()), 'amount': (None, '5'), 'note': (None, 'x')}).json()['id']
ok(sql(f"SELECT company_id FROM expenses WHERE id = '{n}'")[0]['company_id'] == FA, 'výdaj bez výběru se zapíše na jeho jedinou firmu')
ok(petr.put(f"{B}/api/expenses/{RA['expense']}", files={'spent_on': (None, today()), 'amount': (None, '101'), 'note': (None, 'A'), 'company_id': (None, FB)}).status_code == 400, 'výdaj nejde přesunout pod cizí firmu')
ok(petr.put(f"{B}/api/expenses/{RA['expense']}", files={'spent_on': (None, today()), 'amount': (None, '101'), 'note': (None, 'A'), 'company_id': (None, FA)}).status_code == 200
   and petr.get(f"{B}/api/expenses/{RA['expense']}/file").status_code == 200, 'výdaj své firmy upraví a účtenku otevře')
d = quote(boss, FA, 'Majitelova')
ok(petr.delete(f"{B}/api/quotes/{d}").status_code == 403 and boss.delete(f"{B}/api/quotes/{d}").status_code == 200, 'cizí nabídku kolega nesmaže, majitel ano')
ok(petr.get(f"{B}/api/quotes/{RA['quote']}/pdf?doc=invoice").status_code == 200 and petr.get(f"{B}/api/files/{RA['file']}").status_code == 200, 'PDF faktury a fotku své firmy otevře')
ok('no-store' in petr.get(f"{B}/api/files/{RA['file']}").headers['cache-control'], 'fotka se kolegovi v prohlížeči neukládá')
ok(petr.post(f"{B}/api/quotes/{RA['quote']}/payments", json={'method': 'prevod', 'paid_on': today(), 'amount': 100}).status_code == 201, 'platbu u své firmy zapíše')

# Verze nabídky z doby, kdy byla za jinou firmu.
v = quote(boss, FB, 'Putovní')
boss.post(f'{B}/api/quotes/{v}/share', json={'publish': True})
boss.put(f'{B}/api/quotes/{v}', json={'company_id': FA, 'title': 'Putovní', 'lines': [{'name': 'X', 'qty': 1, 'unit_price': 10}]})
ok(petr.get(f'{B}/api/quotes/{v}').status_code == 200 and petr.get(f'{B}/api/quotes/{v}/versions/1/pdf').status_code == 404
   and petr.post(f'{B}/api/quotes/{v}/versions/1/restore').status_code == 404, 'starou verzi za cizí firmu kolega neotevře ani nevrátí')

# ---------- Ceník ----------
it = j(petr, '/api/items')['items'][0]
ok(it['price'] == 1000 and it['markup'] == 25 and it['final_price'] == 1250, 'kolega v první fázi vidí nákupní cenu i přirážku')
ok(petr.post(f'{B}/api/items/bulk', json={'items': [{'name': 'Písek', 'price': 1}], 'source': 'a.pdf'}).status_code == 201, 'nový ceník nahraje')
src = [s for s in j(petr, '/api/items')['sources'] if s['id'] != '_none'][0]['id']
ok(petr.post(f'{B}/api/items/bulk', json={'items': [{'name': 'Písek', 'price': 1}], 'source': 'b.pdf', 'replace': src}).status_code == 403
   and petr.delete(f'{B}/api/items/source/{src}').status_code == 403, 'smazat nebo nahradit celý ceník může jen majitel')

# ---------- Kdo jsem ----------
me = j(petr, '/api/me')
ok(me['user']['role'] == 'kolega' and me['plan']['until'] is None and me['unreadTickets'] == 0, 'kolega nevidí, do kdy je zaplaceno')

# ---------- Změna přístupu a konec tarifu platí hned, na stejném přihlášení ----------
sql(f"DELETE FROM member_companies WHERE user_id = '{petr.uid}'")
ok(j(petr, '/api/quotes')['quotes'] == [] and petr.get(f"{B}/api/quotes/{RA['quote']}").status_code == 404 and petr.post(f'{B}/api/quotes').status_code == 403, 'bez přiřazené firmy nevidí a nezaloží nic')
sql(f"INSERT INTO member_companies (tenant_id, user_id, company_id) VALUES ('{boss.tid}', '{petr.uid}', '{FA}')")
sql(f"UPDATE tenants SET plan_until = '{today(-1)}' WHERE id = '{boss.tid}'")
r = petr.get(f'{B}/api/me')
ok(r.status_code == 403 and r.json().get('code') == 'team_off' and petr.get(f'{B}/api/tickets').status_code == 403 and petr.get(f'{B}/api/2fa').status_code == 403, 'po konci tarifu je kolega hned venku ze všeho')
ok(login(petr).status_code == 403, 'a znovu se nepřihlásí')
ok(boss.get(f'{B}/api/quotes').status_code == 200 and len(j(boss, '/api/quotes')['quotes']) == 5, 'majiteli všechno zůstalo i s nabídkami kolegy')
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '{today(30)}' WHERE id = '{boss.tid}'")
ok(jana.get(f'{B}/api/me').status_code == 403, 'tarif Profi kolegy nepustí')
sql(f"UPDATE tenants SET plan = 'tym' WHERE id = '{boss.tid}'")
ok(login(petr).status_code == 200 and jana.get(f'{B}/api/me').status_code == 200, 'po prodloužení tarifu se kolegové dostanou zpátky')
sql(f"UPDATE memberships SET role = 'neco' WHERE user_id = '{jana.uid}'")
ok(jana.get(f'{B}/api/quotes').status_code == 403 and jana.get(f'{B}/api/me').status_code == 403, 'neznámá role nesmí nic')
sql(f"UPDATE memberships SET role = 'kolega' WHERE user_id = '{jana.uid}'")
sql(f"DELETE FROM memberships WHERE user_id = '{jana.uid}'")
ok(jana.get(f'{B}/api/me').status_code == 401 and jana.get(f"{B}/api/quotes/{RA['quote']}/pdf").status_code == 401, 'zrušené členství ukončí i otevřené přihlášení')

print('\n' + ('VŠE OK' if not FAILS else f'NEPROŠLO {len(FAILS)}: ' + '; '.join(FAILS)))
sys.exit(1 if FAILS else 0)
