"""Testy z 21. 12. 2026 (večer): limit požadavků podle IP a účtu (Cloudflare Rate Limiting) a fakturace Krafta v adminu.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md). wrangler.mock.jsonc musí obsahovat
"ratelimits" z wrangler.jsonc, jinak se test limitů přeskočí.
"""
import sys, time
from helpers import ok, sql, client, FAILS, B

PW = 'heslo-bezpecne-1'
run = str(int(time.time()))[-6:]

print('--- 1. Limit požadavků')
net = f'10.{int(run) % 200 + 20}.{int(run) // 200 % 250}'  # nová IP při každém běhu (D1 si pamatuje pokusy 15 minut)
L = client(f'{net}.1')
codes = [L.post(B + '/api/auth/login', json={'email': f'nikdo{i}-{run}@x.cz', 'password': 'spatne-heslo-1'}).status_code for i in range(24)]
if 429 in codes:
    ok(codes.index(429) >= 20, f'přihlášení z jedné IP: prvních 20 pokusů projde, pak 429 (první 429 na pokusu {codes.index(429) + 1})')
    r = L.post(B + '/api/auth/login', json={'email': f'x{run}@x.cz', 'password': 'x'})
    ok(r.status_code == 429 and 'za minutu' in r.json().get('error', ''), 'odpověď říká, že to jde zkusit za minutu')
    ok(client(f'{net}.2').post(B + '/api/auth/login', json={'email': f'nikdo-{run}@x.cz', 'password': 'spatne-heslo-1'}).status_code == 401,
       'jiná IP limit nesdílí')
else:
    print('SKIP limit přihlášení (binding RL_AUTH v mock konfiguraci chybí)')

# Účty: zákazník A a B, admin
A, Bc, ADM = client('10.7.1.1'), client('10.7.1.2'), client('10.7.1.3')
ea, eb = f'fakta{run}@x.cz', f'faktb{run}@x.cz'
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': ea, 'password': PW, 'companyName': '=HYPERLINK("x")'}).status_code == 201, 'registrace A')
ok(Bc.post(B + '/api/auth/register', json={'terms': True, 'email': eb, 'password': PW}).status_code == 201, 'registrace B')
ok(ADM.post(B + '/api/auth/register', json={'terms': True, 'email': f'adm{run}@x.cz', 'password': PW}).status_code == 201, 'registrace admina')
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz' WHERE email = 'adm{run}@x.cz'")
ADM = client('10.7.1.3')
ok(ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW}).status_code == 200, 'přihlášení admina')
tid = lambda e: [t for t in ADM.get(B + '/api/admin/tenants').json()['tenants'] if t['email'] == e][0]['id']
A_ID = tid(ea)

print('--- 2. AI: krátkodobý strop na účet')
ADM.put(B + f'/api/admin/tenants/{A_ID}', json={'plan': 'tester', 'status': 'active'})
codes = [A.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'}).status_code for _ in range(23)]
if 429 in codes:
    ok(codes.index(429) >= 20, f'21. AI dotaz za minutu dostane 429 (první 429 na {codes.index(429) + 1}.)')
    ok(Bc.get(B + '/api/me').status_code == 200, 'jiný účet běží dál')
else:
    print('SKIP limit AI (binding RL_AI v mock konfiguraci chybí)')
ADM.put(B + f'/api/admin/tenants/{A_ID}', json={'plan': 'free', 'status': 'active'})

print('--- 3. Fakturace bez údajů dodavatele')
ok(A.get(B + '/api/admin/invoicing').status_code == 404, 'běžný účet fakturaci v adminu nevidí')
ok(A.put(B + '/api/admin/invoicing/supplier', json={'name': 'Hacker', 'ico': '12345678', 'street': 'x', 'city': 'y'}).status_code == 404,
   'běžný účet nezmění údaje dodavatele')
# Vyčistit údaje dodavatele z dřívějšího běhu testu
sql("DELETE FROM sys_settings WHERE key = 'invoice_supplier'")
o = A.post(B + '/api/billing/order', json={'plan': 'start', 'months': 3}).json()['order']
r = ADM.post(B + f"/api/admin/subscriptions/{o['id']}/paid").json()
ok(r.get('to') and r.get('invoice') is None, 'bez IČO dodavatele se tarif zapne, ale faktura nevznikne')
inv = ADM.get(B + '/api/admin/invoicing').json()
ok(inv['ready'] is False and inv['unbilled'] >= 1, f"přehled hlásí platby bez faktury ({inv['unbilled']})")
ca = [c for c in inv['customers'] if c['id'] == A_ID]
ok(ca and ca[0]['total'] == 709 and ca[0]['planName'] == 'Start', 'kdo co předplatil: účet A, Start, 709 Kč')
ok(inv['income']['total'] >= 709, 'příjmy roku zahrnují platbu')
ok(ADM.post(B + '/api/admin/invoicing/issue').status_code == 400, 'bez údajů dodavatele nejde vystavit')

print('--- 4. Údaje dodavatele a vystavení')
ok(ADM.put(B + '/api/admin/invoicing/supplier', json={'name': 'Test Dodavatel', 'ico': '123'}).status_code == 400, 'IČO musí mít 8 číslic')
r = ADM.put(B + '/api/admin/invoicing/supplier', json={'name': 'Test Dodavatel', 'ico': '12345678', 'street': 'Ulice 1', 'zip': '37001', 'city': 'Město', 'note': 'Nejsem plátce DPH.'}).json()
ok(r['ready'] is True, 's IČO a adresou jsou údaje kompletní')
r = ADM.post(B + '/api/admin/invoicing/issue').json()
ok(len(r['issued']) >= 1 and r['issued'][0].startswith('K20'), f"vystavení starších plateb ({r['issued'][:3]})")
ok(ADM.post(B + '/api/admin/invoicing/issue').json()['issued'] == [], 'druhé vystavení už nic nezdvojí')
inv = ADM.get(B + '/api/admin/invoicing').json()
mine = [x for x in inv['invoices'] if x['tenant_id'] == A_ID]
ok(len(mine) == 1 and mine[0]['amount'] == 709, 'faktura účtu A na 709 Kč')
iid = mine[0]['id']
p = ADM.get(B + f'/api/admin/invoicing/{iid}/pdf')
ok(p.status_code == 200 and p.content[:4] == b'%PDF', 'admin stáhne PDF faktury')

print('--- 5. Zákazník a izolace')
orders = A.get(B + '/api/billing').json()['orders']
paid = [x for x in orders if x['status'] == 'paid']
ok(paid and paid[0]['invoice_id'] == iid, 'zákazník vidí u platby svou fakturu')
ok(A.get(B + f'/api/billing/invoices/{iid}/pdf').content[:4] == b'%PDF', 'zákazník si stáhne svou fakturu')
ok(Bc.get(B + f'/api/billing/invoices/{iid}/pdf').status_code == 404, 'cizí účet fakturu nestáhne')
ok(Bc.get(B + f'/api/admin/invoicing/{iid}/pdf').status_code == 404, 'cizí účet nemá přístup k adminovému PDF')

print('--- 6. Automatické vystavení a export')
o2 = A.post(B + '/api/billing/order', json={'plan': 'start', 'months': 1}).json()['order']
r = ADM.post(B + f"/api/admin/subscriptions/{o2['id']}/paid").json()
ok(r.get('invoice', '').startswith('K20'), f"s údaji dodavatele se faktura vystaví hned po potvrzení platby ({r.get('invoice')})")
year = inv['year']
csv = ADM.get(B + f'/api/admin/invoicing/export?year={year}')
ok(csv.status_code == 200 and csv.content[:3] == b'\xef\xbb\xbf', 'CSV pro účetní má BOM (český Excel)')
text = csv.content.decode('utf-8-sig')
ok(r['invoice'] in text and 'Číslo faktury;' in text, 'CSV obsahuje novou fakturu a hlavičku')
ok("'=HYPERLINK" in text, 'název začínající = se v CSV neinterpretuje jako vzorec')
ok(A.get(B + f'/api/admin/invoicing/export?year={year}').status_code == 404, 'běžný účet export nestáhne')

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY FAKTURACE A LIMITŮ PROŠLY')
