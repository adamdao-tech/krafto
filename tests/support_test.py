"""Testy z 21. 12. 2026 (večer): zkušební verze na 14 dní, podpora s tikety a přihlášení telefonu QR kódem.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md).
"""
import datetime, io, sys, time
from helpers import ok, sql, client, FAILS, B, today as den

PW = 'heslo-bezpecne-1'
run = str(int(time.time()))[-6:]
net = f'10.{int(run) % 200 + 20}.{int(run) // 200 % 250 + 1}'
today = datetime.date.fromisoformat(den())

A, X, ADM = client(f'{net}.1'), client(f'{net}.2'), client(f'{net}.3')
ea, ex = f'podpa{run}@x.cz', f'podpx{run}@x.cz'
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': ea, 'password': PW}).status_code == 201, 'registrace A')
ok(X.post(B + '/api/auth/register', json={'terms': True, 'email': ex, 'password': PW}).status_code == 201, 'registrace X')
ok(ADM.post(B + '/api/auth/register', json={'terms': True, 'email': f'adm{run}@x.cz', 'password': PW}).status_code == 201, 'registrace admina')
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz' WHERE email = 'adm{run}@x.cz'")
ADM = client(f'{net}.3')
ok(ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW}).status_code == 200, 'přihlášení admina')
tid = lambda e: [t for t in ADM.get(B + '/api/admin/tenants').json()['tenants'] if t['email'] == e][0]['id']
A_ID = tid(ea)

print('--- 1. Zkušební verze')
p = A.get(B + '/api/me').json()['plan']
until = (today + datetime.timedelta(days=14)).isoformat()
ok(p['id'] == 'free' and p['quotes'] == 3 and p['aiLimit'] == 15, f"zkušební: 3 nabídky, 15 AI ({p['quotes']}, {p['aiLimit']})")
ok(p['trialUntil'] in (until, (today + datetime.timedelta(days=13)).isoformat(), (today + datetime.timedelta(days=15)).isoformat()) and p['trialOver'] is False,
   f"zkušební doba 14 dní ({p['trialUntil']})")
codes = [A.post(B + '/api/quotes').status_code for _ in range(4)]
ok(codes[:3] == [201, 201, 201] and codes[3] == 402, f'tři nabídky projdou, čtvrtá 402: {codes}')
ok(A.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'}).status_code == 200, 'AI ve zkušební době funguje')
sql(f"UPDATE tenants SET trial_until = '{(today - datetime.timedelta(days=1)).isoformat()}' WHERE id = '{A_ID}'")
r = A.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'})
ok(r.status_code == 402 and 'skončila' in r.json().get('error', ''), f'po zkušební době AI 402: {r.status_code}')
ok(A.get(B + '/api/me').json()['plan']['trialOver'] is True, '/api/me hlásí konec zkušební doby')
qs = A.get(B + '/api/quotes').json()['quotes']
ok(len(qs) == 3 and A.put(B + f"/api/quotes/{qs[0]['id']}", json={'title': 'Upraveno po konci'}).status_code == 200,
   'hotové nabídky jdou upravovat i po konci zkušební doby')
ADM.put(B + f'/api/admin/tenants/{A_ID}', json={'plan': 'tester', 'status': 'active'})
ok(A.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'}).status_code == 200, 'tester nemá zkušební dobu')
ADM.put(B + f'/api/admin/tenants/{A_ID}', json={'plan': 'free', 'status': 'active'})
p = A.get(B + '/api/me').json()['plan']
ok(p['trialOver'] is False, f"přepnutí zpět na zkušební verzi spustí nových 14 dní ({p['trialUntil']})")

print('--- 2. Tikety: řemeslník')
png = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82'
r = A.post(B + '/api/tickets', data={'subject': 'Nejde nahrát ceník', 'body': 'Ahoj', 'email': 'spatny'})
ok(r.status_code == 400, 'neplatný e-mail pro odpověď → 400')
r = A.post(B + '/api/tickets', data={'subject': 'x', 'body': 'Ahoj', 'email': ea})
ok(r.status_code == 400, 'prázdný předmět → 400')
r = A.post(B + '/api/tickets', data={'subject': 'Nejde nahrát ceník', 'body': 'PDF se nenačte.\nDruhý řádek.', 'email': f'jiny{run}@x.cz', 'context': 'stránka #/cenik'},
           files={'file': ('snimek.png', io.BytesIO(png), 'image/png')})
ok(r.status_code == 201, f'založení tiketu s obrázkem: {r.status_code} {r.text[:120]}')
t = r.json()['ticket']
ok(t['email'] == f'jiny{run}@x.cz' and t['status'] == 'nova' and t['number'] >= 1, 'tiket má vlastní e-mail pro odpověď a stav „nova“')
d = A.get(B + f"/api/tickets/{t['id']}").json()
fid = d['messages'][0]['file_id']
ok(len(d['messages']) == 1 and fid, 'tiket má první zprávu s přílohou')
ok(A.get(B + f'/api/files/{fid}').status_code == 200, 'řemeslník vidí svou přílohu')
bad = A.post(B + '/api/tickets', data={'subject': 'Soubor', 'body': 'x', 'email': ea}, files={'file': ('a.txt', io.BytesIO(b'hello'), 'text/plain')})
ok(bad.status_code == 400, 'příloha jen obrázek')

print('--- 3. Izolace')
ok(X.get(B + f"/api/tickets/{t['id']}").status_code == 404, 'cizí účet tiket nevidí')
ok(X.post(B + f"/api/tickets/{t['id']}/messages", data={'body': 'cizí'}).status_code == 404, 'cizí účet do tiketu nenapíše')
ok(all(x['id'] != t['id'] for x in X.get(B + '/api/tickets').json()['tickets']), 'cizí tiket není v seznamu')
ok(X.get(B + f'/api/files/{fid}').status_code == 404, 'cizí účet přílohu nestáhne')
ok(A.get(B + '/api/admin/tickets').status_code == 404, 'běžný účet nevidí admin tikety')
ok(A.get(B + f'/api/admin/ticket-files/{fid}').status_code == 404, 'běžný účet nemá adminový přístup k přílohám')
ok(A.post(B + f"/api/admin/tickets/{t['id']}/reply", json={'body': 'hack'}).status_code == 404, 'běžný účet neodpoví za správce')

print('--- 4. Admin')
lst = ADM.get(B + '/api/admin/tickets').json()['tickets']
row = [x for x in lst if x['id'] == t['id']]
ok(row and row[0]['tenant_id'] == A_ID and row[0]['messages'] == 1, 'admin vidí tiket s účtem a počtem zpráv')
ok(ADM.get(B + '/api/me').json().get('openTickets', 0) >= 1, 'admin vidí počet čekajících tiketů')
ad = ADM.get(B + f"/api/admin/tickets/{t['id']}").json()
ok(ad['ticket']['context'] == 'stránka #/cenik', 'admin vidí, odkud řemeslník psal')
ok(ADM.get(B + f'/api/admin/ticket-files/{fid}').status_code == 200, 'admin vidí přílohu tiketu')
ok(ADM.post(B + f"/api/admin/tickets/{t['id']}/reply", json={'body': ''}).status_code == 400, 'prázdná odpověď → 400')
r = ADM.post(B + f"/api/admin/tickets/{t['id']}/reply", json={'body': 'Dobrý den, zkuste prosím menší PDF.'}).json()
ok(r['status'] == 'odpovezeno', f"po odpovědi stav „odpovezeno“ (e-mail odeslán: {r.get('sent')})")
d = A.get(B + f"/api/tickets/{t['id']}").json()
ok(d['ticket']['status'] == 'odpovezeno' and d['messages'][-1]['author'] == 'admin', 'řemeslník vidí odpověď')
ok(A.post(B + f"/api/tickets/{t['id']}/messages", data={'body': 'Díky, funguje.'}).status_code == 201, 'řemeslník doplní zprávu')
ok(A.get(B + f"/api/tickets/{t['id']}").json()['ticket']['status'] == 'nova', 'doplnění vrátí tiket mezi čekající')
ok(ADM.post(B + f"/api/admin/tickets/{t['id']}/status", json={'status': 'uzavreno'}).status_code == 200, 'admin tiket uzavře')
ok(ADM.post(B + f"/api/admin/tickets/{t['id']}/status", json={'status': 'smazano'}).status_code == 400, 'neplatný stav → 400')
r = ADM.post(B + f"/api/admin/tickets/{t['id']}/reply", json={'body': 'Ještě doplním.', 'close': True}).json()
ok(r['status'] == 'uzavreno', 'odpověď s uzavřením')

ok(client('10.61.1.1').post(B + '/api/auth/register', json={'email': 'nesouhlas@x.cz', 'password': PW}).status_code == 400, 'registrace bez souhlasu s podmínkami neprojde')
print('--- 4b. Portál podpory: druh požadavku, nepřečtené odpovědi, vyřešení')
r = A.post(B + '/api/tickets', data={'subject': 'Faktura za tarif', 'body': 'Kde ji najdu?', 'email': ea, 'category': 'platby'})
t2 = r.json()['ticket']
ok(r.status_code == 201 and t2['category'] == 'platby' and t2['unread'] is False, 'tiket má druh a nic nepřečteného')
ok(A.post(B + '/api/tickets', data={'subject': 'Jiný druh', 'body': 'x', 'email': ea, 'category': 'hack'}).json()['ticket']['category'] == 'dotaz', 'neznámý druh spadne na „dotaz“')
A.get(B + f"/api/tickets/{t['id']}")
ok(A.get(B + '/api/me').json()['unreadTickets'] == 0, 'po přečtení nemá řemeslník nepřečtené odpovědi')
ADM.post(B + f"/api/admin/tickets/{t2['id']}/reply", json={'body': 'V Předplatném.'})
ok(A.get(B + '/api/me').json()['unreadTickets'] == 1 and X.get(B + '/api/me').json()['unreadTickets'] == 0, 'odpověď se počítá jako nepřečtená jen svému účtu')
ok(X.get(B + f"/api/tickets/{t2['id']}").status_code == 404 and A.get(B + '/api/me').json()['unreadTickets'] == 1, 'cizí účet příznak nesmaže')
ADM.get(B + f"/api/admin/tickets/{t2['id']}")
ok(A.get(B + '/api/me').json()['unreadTickets'] == 1, 'otevření správcem příznak nesmaže')
A.get(B + f"/api/tickets/{t2['id']}")
ok(A.get(B + '/api/me').json()['unreadTickets'] == 0, 'otevření řemeslníkem příznak smaže')
ok(X.post(B + f"/api/tickets/{t2['id']}/resolve").status_code == 404, 'cizí účet tiket nevyřeší')
ok(A.get(B + f"/api/tickets/{t2['id']}").json()['ticket']['status'] == 'odpovezeno', 'cizí pokus stav nezměnil')
ok(A.post(B + f"/api/tickets/{t2['id']}/resolve").json().get('status') == 'uzavreno', 'řemeslník označí tiket za vyřešený')
A.post(B + f"/api/tickets/{t2['id']}/messages", data={'body': 'Ještě něco.'})
ok(A.get(B + f"/api/tickets/{t2['id']}").json()['ticket']['status'] == 'nova', 'další zpráva vyřešený tiket otevře')

print('--- 5. Přihlášení telefonu QR kódem')
ok(client(f'{net}.7').post(B + '/api/auth/device-link').status_code == 401, 'kód pro telefon jde vytvořit jen přihlášený')
link = A.post(B + '/api/auth/device-link').json()
ok(len(link.get('token', '')) >= 20 and link['expiresIn'] == 300, 'kód pro telefon platí 5 minut')
PH = client(f'{net}.8')
PH.post(B + '/api/auth/login', json={'email': ex, 'password': PW})
ok(PH.get(B + '/api/me').json()['user']['email'] == ex, 'telefon byl přihlášený do jiného účtu')
ok(PH.post(B + '/api/auth/device', json={'token': link['token']}).status_code == 200, 'telefon se přihlásí kódem')
ok(PH.get(B + '/api/me').json()['user']['email'] == ea, 'telefon je teď ve stejném účtu jako počítač')
ok(client(f'{net}.9').post(B + '/api/auth/device', json={'token': link['token']}).status_code == 400, 'kód jde použít jen jednou')
ok(client(f'{net}.9').post(B + '/api/auth/device', json={'token': 'x' * 40}).status_code == 400, 'vymyšlený kód neprojde')
l1 = A.post(B + '/api/auth/device-link').json()['token']
l2 = A.post(B + '/api/auth/device-link').json()['token']
ok(client(f'{net}.10').post(B + '/api/auth/device', json={'token': l1}).status_code == 400, 'nový kód zneplatní starší nepoužitý')
ok(client(f'{net}.10').post(B + '/api/auth/device', json={'token': l2}).status_code == 200, 'nejnovější kód platí')

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY ZKUŠEBNÍ VERZE, PODPORY A QR PŘIHLÁŠENÍ PROŠLY')
