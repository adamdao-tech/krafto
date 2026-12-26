"""Správa účtů v adminu, prodloužení zkušební verze, komu se ozvat, export a smazání účtu, verze ceníku."""
import datetime, io, json, sys, time, zipfile
from helpers import B, FAILS, client, ok, sql

run = int(time.time())
net = f'10.{run % 250}.{(run // 250) % 250}'
PW = 'Tajne-heslo-123'
day = lambda n: (datetime.date.today() + datetime.timedelta(days=n)).isoformat()
ms = lambda n: int((time.time() + n * 86400) * 1000)
JPG = b'\xff\xd8\xff\xe0' + b'krafto' * 200


def reg(name, i):
    c = client(f'{net}.{i}')
    r = c.post(B + '/api/auth/register', json={'terms': True, 'email': f'{name}{run}@x.cz', 'password': PW, 'name': name, 'companyName': f'Firma {name}'})
    assert r.status_code == 201, r.text
    return c


reg('adm', 1)
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz' WHERE email = 'adm{run}@x.cz'")
ADM = client(f'{net}.1')
ok(ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW}).status_code == 200, 'přihlášení správce')
A, C = reg('žižka', 2), reg('cizi', 3)
find = lambda q, **k: ADM.get(B + '/api/admin/tenants', params={'q': q, **k}).json()
A_ID, C_ID = find(f'žižka{run}')['tenants'][0]['id'], find(f'cizi{run}')['tenants'][0]['id']
detail = lambda i: ADM.get(B + f'/api/admin/tenants/{i}').json()['tenant']
grant = lambda i, **b: ADM.post(B + f'/api/admin/tenants/{i}/grant', json=b)

print('--- 1. Seznam účtů: hledání, filtry, stránky')
ok(find(f'FIRMA zizka')['total'] == 1, 'hledání nerozlišuje velikost ani diakritiku')
ok(find('nikdo-takovy')['tenants'] == [], 'neznámý text nic nenajde')
sql("INSERT INTO tenants (id, name, settings, created, plan, trial_until) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120) SELECT 'hromada-' || i, 'Hromadný ' || i, '{}', i, 'free', '2020-01-01' FROM n")
p1, p3 = find('hromadny'), find('hromadny', page=3)
ok(p1['total'] == 120 and p1['pages'] == 3 and len(p1['tenants']) == 50 and len(p3['tenants']) == 20, '120 účtů je na 3 stránkách')
ok(len({t['id'] for p in (p1, find('hromadny', page=2), p3) for t in p['tenants']}) == 120, 'stránky se nepřekrývají')
ok(p1['counts']['ended'] == 120 and find('hromadny', group='trial')['total'] == 0, 'počty ve filtrech sedí')
ok(find('hromadny', page=99)['page'] == 3 and find('hromadny', sort='nesmysl', group="x' OR 1=1")['total'] == 120, 'neplatné parametry nevadí')
ok({'usd', 'calls', 'budget'} <= set(p1['aiToday']) and p1['aiToday']['budget'] > 0, f"denní útrata AI a strop ({p1['aiToday']})")

print('--- 2. Práva')
for m, u in (('GET', '/api/admin/tenants'), ('GET', f'/api/admin/tenants/{C_ID}'), ('GET', '/api/admin/tenant-names'), ('GET', '/api/admin/outreach'),
             ('POST', f'/api/admin/tenants/{A_ID}/grant'), ('POST', f'/api/admin/tenants/{C_ID}/contacted'), ('POST', f'/api/admin/tenants/{C_ID}/delete')):
    ok(A.request(m, B + u, json={'email': f'cizi{run}@x.cz', 'days': 14}).status_code == 404, f'řemeslník nemůže {m} {u.replace(A_ID, ":id").replace(C_ID, ":id")}')
anon = client(f'{net}.9')
ok(anon.get(B + '/api/account/export').status_code == 401 and anon.post(B + '/api/account/delete', json={'password': PW}).status_code == 401, 'bez přihlášení nejde export ani smazání')
ok(A.post(B + '/api/account/delete', json={'password': PW}, headers={'origin': 'https://zly.cz'}).status_code == 403, 'smazání z cizí stránky neprojde')

print('--- 3. Prodloužení zkušební verze')
sql(f"UPDATE tenants SET trial_until = '{day(-5)}', settings = json_set(settings, '$.nextQuoteNo', 4) WHERE id = '{A_ID}'")
sql(f"INSERT INTO ai_usage (tenant_id, day, calls, cost_uusd) VALUES ('{A_ID}', '{day(-20)}', 15, 1000)")
new_quote = lambda: A.post(B + '/api/quotes')
ai = lambda: A.post(B + '/api/ai/intake', json={'text': 'plot 20 m', 'images': []}).status_code
ok(new_quote().status_code == 402 and ai() == 402, 'po konci zkušební verze nejde nabídka ani AI')
ok(grant(A_ID).status_code == 400, 'prázdné prodloužení se odmítne')
ok(grant(A_ID, days=14, quotes=2, ai=2).json().get('trial_until') == day(14), 'dny se počítají od dneška')
ok(grant(A_ID, days=3).json().get('trial_until') == day(17), 'běžící zkušební verzi prodlouží od jejího konce')
me = A.get(B + '/api/me').json()['plan']
ok(me['quotes'] == 5 and me['aiExtra'] == 2 and not me['trialOver'], 'řemeslník vidí přidané nabídky a dotazy')
q1, q2 = new_quote(), new_quote()
ok([q1.status_code, q2.status_code, new_quote().status_code] == [201, 201, 402], 'projdou přesně 2 přidané nabídky')
ok(A.post(B + '/api/ai/intake', json={'text': f'selze-limit-{run}', 'images': []}).status_code == 502 and detail(A_ID)['ai_extra'] == 2, 'nepovedený dotaz se vrátí')
ok([ai(), ai(), ai()] == [200, 200, 402], 'projdou přesně 2 přidané dotazy na AI')
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '{day(100)}' WHERE id = '{A_ID}'")
ok(grant(A_ID, days=5).status_code == 400 and grant(A_ID, ai=5).status_code == 200, 'placenému tarifu jdou přidat jen dotazy')

print('--- 4. Komu se ozvat')
who = lambda: {p['id']: p['why'] for p in ADM.get(B + '/api/admin/outreach').json()['people']}
ok(A_ID not in who() and C_ID not in who(), 'nový účet a tarif na 100 dní v přehledu nejsou')
sql(f"UPDATE tenants SET plan_until = '{day(5)}' WHERE id = '{A_ID}'")
sql(f"UPDATE tenants SET created = {ms(-4)} WHERE id = '{C_ID}'")
w = who()
ok(w.get(A_ID) == 'plan' and w.get(C_ID) == 'idle', 'končící předplatné i účet bez nabídky jsou v přehledu')
ok(not any(k.startswith('hromada') for k in w), 'dávno skončené účty nezavazí')
sql(f"UPDATE tenants SET trial_until = '{day(2)}' WHERE id = '{C_ID}'")
ok(who().get(C_ID) == 'trial', 'končící zkušební verze je v přehledu')
ADM.post(B + f'/api/admin/tenants/{C_ID}/contacted', json={})
ok(C_ID not in who(), 'vyřízený se schová')
sql(f"UPDATE tenants SET contacted_at = {ms(-15)} WHERE id = '{C_ID}'")
ok(who().get(C_ID) == 'trial', 'po 14 dnech se zase ukáže')
was = sql(f"SELECT plan FROM tenants WHERE id = '{C_ID}'")[0]['plan']
sql(f"UPDATE tenants SET plan = 'tester' WHERE id = '{C_ID}'")
ok(who().get(C_ID) == 'tester', 'testeři jsou v přehledu')
sql(f"UPDATE tenants SET plan = '{was}' WHERE id = '{C_ID}'")

print('--- 5. Ceník se nestahuje znovu, když se nezměnil')
items = lambda c, v='': c.get(B + '/api/items', params={'v': v}).json()
A.post(B + '/api/items/bulk', json={'items': [{'name': f'Panel {i}', 'unit': 'ks', 'price': i, 'kind': 'material'} for i in range(5)]})
a = items(A)
ok(items(A, a['v']) == {'same': True}, 'stejná verze vrátí jen potvrzení')
ok(len(items(C, a['v'])['items']) == 0, 'cizí verze ceníku nic neprozradí')
seen = [a['v']]
first = a['items'][0]
for what, f in (('změna ceny', lambda: A.put(B + f"/api/items/{first['id']}", json={**first, 'price': 999})),
                ('smazání', lambda: A.delete(B + f"/api/items/{first['id']}")),
                ('přidání', lambda: A.post(B + '/api/items', json={'name': 'Nová', 'price': 5})),
                ('změna přirážky', lambda: A.put(B + '/api/settings', json={'markupMaterial': 20}))):
    time.sleep(.01)
    f()
    n = items(A, seen[-1])
    ok('items' in n and n['v'] not in seen, f'{what}: ceník se načte znovu')
    seen.append(n['v'])

print('--- 6. Export')
qid = q1.json()['id']
A.put(B + f'/api/quotes/{qid}', json={'title': 'Plot; "zelený"', 'customer_name': '=1+1', 'lines': [{'name': 'Panel', 'unit': 'ks', 'qty': 2, 'unit_price': 100, 'kind': 'material'}]})
ok(A.post(B + f'/api/quotes/{qid}/files', files={'file': ('../plot č. 1.jpg', JPG, 'image/jpeg')}).status_code == 201, 'fotka nahraná')
C.post(B + '/api/items', json={'name': 'TAJNE-CIZI', 'price': 1})
r = A.get(B + '/api/account/export')
z = zipfile.ZipFile(io.BytesIO(r.content))
ok(r.headers['content-type'] == 'application/zip' and z.testzip() is None, f'platný ZIP ({len(r.content)} B)')
names = z.namelist()
photo = [n for n in names if n.startswith('fotky/')]
ok({'cenik.csv', 'nabidky.csv', 'data.json'} <= set(names) and len(photo) == 1 and '..' not in photo[0] and z.read(photo[0]) == JPG, f'obsahuje tabulky i fotku ({photo})')
data = json.loads(z.read('data.json'))
ok(len(data['quotes']) == 2 and len(data['quote_lines']) == 1 and len(data['price_items']) == 5, 'data.json má nabídky, řádky i ceník')
all_txt = b''.join(z.read(n) for n in names)
ok(b'TAJNE-CIZI' not in all_txt and C_ID.encode() not in all_txt, 'v exportu nejsou cizí data')
ok(b'pass_hash' not in all_txt and b'totp' not in all_txt and b'r2_key' not in all_txt, 'v exportu nejsou hesla ani interní klíče')
ok("'=1+1" in z.read('nabidky.csv').decode('utf-8-sig'), 'Excel text nespustí jako vzorec')

print('--- 7. Smazání účtu řemeslníkem')
delete = lambda c, **b: c.post(B + '/api/account/delete', json=b)
ok(delete(A, password='spatne').status_code == 400 and delete(A).status_code == 400, 'bez správného hesla se nic nesmaže')
ok(delete(ADM, password=PW).status_code == 403, 'správce svůj účet nesmaže')
o = A.post(B + '/api/billing/order', json={'plan': 'profi', 'months': 1})
sid = sql(f"SELECT id FROM subscriptions WHERE tenant_id = '{A_ID}'")
if sid:
    ADM.post(B + f"/api/admin/subscriptions/{sid[0]['id']}/paid")
else:
    sql(f"INSERT INTO subscriptions (id, tenant_id, plan, months, amount_czk, vs, status, created, paid_at) VALUES ('sub{run}', '{A_ID}', 'profi', 1, 449, '{run}', 'paid', {ms(0)}, {ms(0)})")
ok(delete(A, password=PW).status_code == 409, 'platba bez faktury smazání zastaví')
ADM.put(B + '/api/admin/invoicing/supplier', json={'name': 'Test', 'ico': '12345678', 'street': 'Ulice 1', 'zip': '37001', 'city': 'Budějovice'})
rev0 = ADM.get(B + '/api/admin/stats').json()['totals']
ai0 = sql('SELECT SUM(calls) AS n, SUM(cost_uusd) AS u FROM ai_usage')[0]
cizi0 = items(C)['items']
ok(delete(A, password=PW).status_code == 200, 'se správným heslem se účet smaže')
ok(A.get(B + '/api/me').status_code == 401 and A.post(B + '/api/auth/login', json={'email': f'žižka{run}@x.cz', 'password': PW}).status_code == 401, 'přihlášení přestalo platit')
time.sleep(1.5)
left = {}
for t in sql("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'tenant_id' WHERE m.type = 'table'"):
    n = sql(f"SELECT COUNT(*) AS n FROM {t['name']} WHERE tenant_id = '{A_ID}'")[0]['n']
    if n:
        left[t['name']] = n
ok(left == {'platform_invoices': 1}, f'z účtu zbyla v databázi jen faktura za předplatné ({left})')
ok(not sql(f"SELECT 1 FROM users WHERE email = 'žižka{run}@x.cz'") and not sql(f"SELECT 1 FROM tenants WHERE id = '{A_ID}'"), 'uživatel i účet jsou pryč')
ok(not sql("SELECT 1 FROM sys_settings WHERE key LIKE 'purge:%'"), 'soubory v úložišti jsou uklizené')
rev1 = ADM.get(B + '/api/admin/stats').json()['totals']
ok(rev1['revenueTotal'] == rev0['revenueTotal'] > 0, f"tržby v grafech zůstaly ({rev1['revenueTotal']} Kč)")
ok(sql('SELECT SUM(calls) AS n, SUM(cost_uusd) AS u FROM ai_usage')[0] == ai0, 'denní strop AI se smazáním účtu nedá obejít')
ok(items(C)['items'] == cizi0 and C.get(B + '/api/me').status_code == 200, 'cizí účet je beze změny')
ok(ADM.get(B + '/api/admin/invoicing').status_code == 200, 'fakturace funguje i se smazaným účtem')

print('--- 8. Smazání správcem')
dele = lambda i, e: ADM.post(B + f'/api/admin/tenants/{i}/delete', json={'email': e}).status_code
B_ID = find('boss@x.cz')['tenants'][0]['id']
ok(dele(C_ID, 'jiny@x.cz') == 400 and dele(B_ID, 'boss@x.cz') == 403 and dele('neni', '') == 404, 'chrání překlep v e-mailu i účet správce')
ok(dele(C_ID, f'cizi{run}@x.cz') == 200 and find(f'cizi{run}')['total'] == 0 and C.get(B + '/api/me').status_code == 401, 'účet je smazaný a odhlášený')

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY SPRÁVY ÚČTŮ PROŠLY')
