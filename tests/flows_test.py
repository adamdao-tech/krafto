"""Testy z 21. 12. 2026 (odpoledne): ověření e-mailu, zapomenuté heslo, odkaz na nabídku s přijetím,
připomínky, šablony oborů, Turnstile vypnutý bez klíčů, PWA soubory.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md). Odkazy z e-mailů čte
z textových souborů, které lokální wrangler ukládá do .wrangler/tmp/email.
"""
import glob, json, os, re, subprocess, sys, time
import requests

B = 'http://127.0.0.1:8787'
ROOT = __file__.rsplit('/tests/', 1)[0]
FAILS = []
PW = 'heslo-bezpecne-1'


def ok(cond, msg):
    print(('OK  ' if cond else 'FAIL'), msg)
    if not cond:
        FAILS.append(msg)


def sql(q):
    r = subprocess.run(['npx', 'wrangler', 'd1', 'execute', 'krafto-db', '--local', '-c', 'wrangler.mock.jsonc', '--json', '--command', q],
                       capture_output=True, text=True, cwd=ROOT)
    try:
        return json.loads(r.stdout)[0]['results']
    except Exception:
        return []


def client(ip):
    s = requests.Session()
    s.headers['origin'] = B
    s.headers['cf-connecting-ip'] = ip
    return s


def mails_to(addr, since):
    """Texty e-mailů pro danou adresu odeslané po čase since (podle souborů z lokálního wrangleru)."""
    out = []
    for f in glob.glob(os.path.join(ROOT, '.wrangler/tmp/email/*/email-text/*.txt')):
        if os.path.getmtime(f) < since:
            continue
        txt = open(f, encoding='utf-8').read()
        out.append((os.path.getmtime(f), txt))
    # Soubor obsahuje jen text; adresu ověříme podle logu wrangleru, proto vracíme vše novější a filtrujeme odkazem.
    return [t for _, t in sorted(out)]


def last_link(kind, since):
    pat = {'verify': r'(http\S+/app#/overit/[\w-]+)', 'reset': r'(http\S+/app#/heslo/[\w-]+)', 'share': r'(http\S+/n/[\w-]+)'}[kind]
    for _ in range(20):
        links = [m for t in mails_to(None, since) for m in re.findall(pat, t)]
        if links:
            return links[-1]
        time.sleep(0.3)
    return None


run = str(int(time.time()))[-6:]
sql('DELETE FROM email_log')  # mock má globální strop 4 e-maily za den, předchozí sady ho vyčerpají
t0 = time.time() - 1

print('--- 1. Registrace s oborem, ověření e-mailu')
A = client('10.2.0.1')
ea = f'remeslnik{run}@x.cz'
r = A.post(B + '/api/auth/register', json={'terms': True, 'email': ea, 'password': PW, 'tradeKey': 'ploty'})
ok(r.status_code == 201, f'registrace s oborem ploty ({r.status_code})')
me = A.get(B + '/api/me').json()
ok(me['user']['verified'] is False, 'nový účet má neověřený e-mail')
ok(me['tenant']['settings']['tradeKey'] == 'ploty' and me['tenant']['settings']['trade'] == 'Ploty a brány', 'obor se uložil do nastavení')
link = last_link('verify', t0)
ok(bool(link), f'přišel e-mail s odkazem na ověření: {link}')
sql("UPDATE tenants SET plan = 'tester'")
co = A.post(B + '/api/companies', json={'name': 'Ploty Novák', 'ico': '27082440', 'bank_account': '2102075758/2010', 'email': 'novak@x.cz', 'phone': '777 123 456'}).json()
item = A.post(B + '/api/items', json={'name': 'Panel', 'unit': 'ks', 'price': 1000, 'kind': 'material'}).json()
q = A.post(B + '/api/quotes').json()
QID = q.get('id') or q.get('quote', {}).get('id')
upd = {'company_id': co['id'], 'status': 'koncept', 'title': 'Plot zahrada', 'customer_name': 'Jana Zákaznice', 'customer_email': 'jana@example.cz',
       'payment_terms': 'Platba: 70 % předem, 30 % při předání.', 'extra_work': '', 'valid_until': '2099-12-31',
       'lines': [{'item_id': item['id'], 'kind': 'material', 'name': 'Panel', 'unit': 'ks', 'qty': 10, 'unit_price': 1300}]}
ok(A.put(B + f'/api/quotes/{QID}', json=upd).status_code == 200, 'nabídka uložena')
r = A.post(B + f'/api/quotes/{QID}/send', json={'to': 'jana@example.cz'})
ok(r.status_code == 403, f'bez ověřeného e-mailu nejde nabídku poslat ({r.status_code})')
ok(A.post(B + '/api/auth/verify', json={'token': 'neplatny-token-0000000000000'}).status_code == 400, 'neplatný token → 400')
tok = link.rsplit('/', 1)[1]
ok(client('10.2.0.9').post(B + '/api/auth/verify', json={'token': tok}).status_code == 200, 'ověření odkazem funguje i bez přihlášení')
ok(A.get(B + '/api/me').json()['user']['verified'] is True, 'e-mail je ověřený')
r = client('10.2.0.9').post(B + '/api/auth/verify', json={'token': tok})
ok(r.json() == {'ok': True, 'already': True} and 'set-cookie' not in r.headers, 'použitý odkaz už nic nemění, jen řekne, že je e-mail potvrzený, a nikoho nepřihlásí')

print('--- 2. Zapomenuté heslo')
t1 = time.time() - 1
ok(client('10.2.0.2').post(B + '/api/auth/forgot', json={'email': f'neexistuje{run}@x.cz'}).json() == {'ok': True}, 'neexistující e-mail dostane stejnou odpověď')
ok(client('10.2.0.2').post(B + '/api/auth/forgot', json={'email': ea}).json() == {'ok': True}, 'žádost o nové heslo')
rl = last_link('reset', t1)
ok(bool(rl), f'přišel odkaz na nové heslo: {rl}')
rt = rl.rsplit('/', 1)[1]
ok(client('10.2.0.2').post(B + '/api/auth/reset', json={'token': rt, 'password': 'kratke'}).status_code == 400, 'krátké heslo odmítnuto')
ok(client('10.2.0.2').post(B + '/api/auth/reset', json={'token': rt, 'password': 'nove-heslo-12345'}).status_code == 200, 'nové heslo nastaveno')
ok(A.get(B + '/api/me').status_code == 401, 'po změně hesla jsou všechna zařízení odhlášená')
ok(client('10.2.0.2').post(B + '/api/auth/reset', json={'token': rt, 'password': 'jine-heslo-12345'}).status_code == 400, 'odkaz na heslo jde použít jen jednou')
A = client('10.2.0.1')
ok(A.post(B + '/api/auth/login', json={'email': ea, 'password': 'nove-heslo-12345'}).status_code == 200, 'přihlášení novým heslem')
codes = [client('10.2.0.3').post(B + '/api/auth/forgot', json={'email': ea}).status_code for _ in range(4)]
ok(codes[-1] == 429, f'žádosti o heslo mají limit: {codes}')

print('--- 3. Odkaz na nabídku a přijetí')
t2 = time.time() - 1
r = A.post(B + f'/api/quotes/{QID}/send', json={'to': 'jana@example.cz'})
ok(r.status_code == 200 and r.json().get('share_token'), f'odeslání nabídky vytvoří odkaz ({r.status_code})')
sl = last_link('share', t2)
ok(bool(sl) and sl.endswith(r.json().get('share_token', '?')), f'odkaz je v e-mailu zákazníkovi: {sl}')
tok = r.json()['share_token']
P = requests.Session()
page = P.get(B + f'/n/{tok}')
ok(page.status_code == 200 and 'Přijímám nabídku' in page.text and 'Jana Zákaznice' in page.text, 'zákazník vidí nabídku a tlačítko')
ok('noindex' in page.headers.get('x-robots-tag', '') and "default-src 'none'" in page.headers.get('content-security-policy', ''), 'stránka má noindex a přísné CSP')
ok('<script' not in page.text, 'stránka nemá žádné skripty')
ok('SPD' not in page.text and '<svg' in page.text, 'QR záloha se vykreslí jako obrázek')
pdf = P.get(B + f'/n/{tok}/pdf')
ok(pdf.status_code == 200 and pdf.content[:4] == b'%PDF', 'zákazník si stáhne PDF')
ok(P.get(B + '/n/neplatny0000000000000000000').status_code == 404, 'neplatný odkaz → 404')
r = P.post(B + f'/n/{tok}/prijmout', data={'version': 1, 'name': 'Jana'}, headers={'origin': 'https://evil.example'}, allow_redirects=False)
ok(r.status_code == 403, f'přijetí z cizí stránky odmítnuto ({r.status_code})')
r = P.post(B + f'/n/{tok}/prijmout', data={'version': 1, 'name': ''}, headers={'origin': B}, allow_redirects=False)
ok(r.status_code == 400, 'přijetí bez jména → 400')
t3 = time.time() - 1
r = P.post(B + f'/n/{tok}/prijmout', data={'version': 1, 'name': 'Jana Zákaznice'}, headers={'origin': B}, allow_redirects=False)
ok(r.status_code == 303, f'přijetí → přesměrování ({r.status_code})')
page = P.get(B + f'/n/{tok}?prijato=1')
ok('Nabídka je přijatá' in page.text and 'Přijímám nabídku' not in page.text, 'po přijetí stránka ukáže potvrzení')
qq = A.get(B + f'/api/quotes/{QID}').json()['quote']
ok(qq['status'] == 'prijata' and qq['accepted_by'] == 'Jana Zákaznice', 'nabídka je v aplikaci přijatá')
time.sleep(1)
ok(any('přijal(a) nabídku' in t for t in mails_to(None, t3)), 'řemeslníkovi přišel e-mail o přijetí')
upd['status'] = 'odeslana'
r = A.put(B + f'/api/quotes/{QID}', json=upd)
ok(r.json().get('status') == 'prijata', 'staré okno editoru nevrátí přijatou nabídku do stavu Odeslaná')
r = P.post(B + f'/n/{tok}/prijmout', data={'version': 1, 'name': 'Někdo jiný'}, headers={'origin': B}, allow_redirects=False)
ok(A.get(B + f'/api/quotes/{QID}').json()['quote']['accepted_by'] == 'Jana Zákaznice', 'druhé přijetí nic nepřepíše')
# Izolace: cizí účet nevytvoří ani nezruší odkaz k cizí nabídce.
X = client('10.2.0.7')
X.post(B + '/api/auth/register', json={'terms': True, 'email': f'cizi{run}@x.cz', 'password': PW})
ok(X.post(B + f'/api/quotes/{QID}/share').status_code == 404, 'cizí účet nevytvoří odkaz k cizí nabídce')
ok(X.delete(B + f'/api/quotes/{QID}/share').status_code == 404, 'cizí účet nezruší cizí odkaz')
ok(A.delete(B + f'/api/quotes/{QID}/share').status_code == 200 and P.get(B + f'/n/{tok}').status_code == 404, 'zrušený odkaz přestane fungovat')
new = A.post(B + f'/api/quotes/{QID}/share').json()['url']
ok(new.split('/n/')[1] != tok, 'nový odkaz má jiný token')
# Faktura: nabídku už nejde přijmout
q2 = A.post(B + '/api/quotes').json()
Q2 = q2.get('id') or q2.get('quote', {}).get('id')
A.put(B + f'/api/quotes/{Q2}', json={**upd, 'status': 'odeslana'})
t2url = A.post(B + f'/api/quotes/{Q2}/share').json()['url']
A.post(B + f'/api/quotes/{Q2}/invoice', json={})
t2tok = t2url.split('/n/')[1]
P.post(B + f'/n/{t2tok}/prijmout', data={'version': 1, 'name': 'Jana'}, headers={'origin': B}, allow_redirects=False)
ok(A.get(B + f'/api/quotes/{Q2}').json()['quote']['accepted_at'] is None, 'nabídku s fakturou nejde přijmout')

print('--- 4. Připomínky')
q3 = A.post(B + '/api/quotes').json()
Q3 = q3.get('id') or q3.get('quote', {}).get('id')
A.put(B + f'/api/quotes/{Q3}', json={**upd, 'status': 'koncept'})
A.post(B + f'/api/quotes/{Q3}/send', json={'to': 'petr@example.cz'})
sql(f"UPDATE quotes SET sent_at = sent_at - 4 * 86400000 WHERE id = '{Q3}'")
ADM_ = None
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
ADM = client('10.2.0.8')
ADM.post(B + '/api/auth/register', json={'terms': True, 'email': f'adm{run}@x.cz', 'password': PW})
sql(f"UPDATE users SET email = 'boss@x.cz', email_verified = 1 WHERE email = 'adm{run}@x.cz'")
ADM = client('10.2.0.8')
ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW})
r = ADM.post(B + '/api/admin/reminders').json()
ok(r.get('sent') == 0, f'bez zapnutí v Nastavení žádná připomínka ({r})')
ok(A.put(B + '/api/settings', json={'remind': 'customer', 'remindDays': 3}).json()['settings']['remind'] == 'customer', 'řemeslník si zapne připomínky zákazníkům')
t4 = time.time() - 1
r = ADM.post(B + '/api/admin/reminders').json()
ok(r.get('sent') == 1, f'odejde jedna připomínka ({r})')
time.sleep(1)
ok(any('Připomínka' in t or 'před pár dny' in t for t in mails_to(None, t4)), 'zákazníkovi přišla zdvořilá připomínka s odkazem')
r = ADM.post(B + '/api/admin/reminders').json()
ok(r.get('sent') == 0, 'stejná nabídka druhou připomínku nedostane')
sql(f"UPDATE quotes SET reminded_at = NULL WHERE id = '{Q3}'")
A.delete(B + f'/api/quotes/{Q3}/share')
r = ADM.post(B + '/api/admin/reminders').json()
ok(r.get('sent') == 0 and A.get(B + f'/api/quotes/{Q3}').json()['quote']['share_token'] is None, f'po zrušení odkazu připomínka neodejde a odkaz se neobnoví ({r})')
A.post(B + f'/api/quotes/{Q3}/share', json={})
ok(ADM.post(B + '/api/admin/reminders').json().get('sent') == 1, 's novým odkazem připomínka zase odejde')
A.delete(B + f'/api/quotes/{Q3}/share'); sql(f"UPDATE quotes SET reminded_at = NULL WHERE id = '{Q3}'")
A.put(B + '/api/settings', json={'remind': 'me'})
ok(ADM.post(B + '/api/admin/reminders').json().get('sent') == 1, 'souhrn pro řemeslníka chodí i bez odkazu')
A.put(B + '/api/settings', json={'remind': 'customer'})
ok(requests.get(B + '/__scheduled?cron=7+8+*+*+*').status_code == 200, 'ranní cron s připomínkami proběhne')
A.put(B + '/api/settings', json={'remind': 'nesmysl'})
ok(A.get(B + '/api/me').json()['tenant']['settings']['remind'] == 'customer', 'neplatná hodnota připomínek se ignoruje')

print('--- 5. Šablony oborů, Turnstile, PWA')
tr = A.get(B + '/api/trades').json()['trades']
ok(len(tr) >= 8 and any(t['id'] == 'ploty' for t in tr), f'seznam oborů ({len(tr)})')
t = A.get(B + '/api/trades/elektro').json()
ok(t['name'] == 'Elektroinstalace' and all('price' not in i for i in t['items']), 'vzorové položky jsou bez cen')
ok(A.get(B + '/api/trades/nesmysl').status_code == 404, 'neexistující obor → 404')
ok(A.put(B + '/api/settings', json={'tradeKey': 'nesmysl'}).json()['settings']['tradeKey'] == '', 'neexistující obor se neuloží')
ok(requests.get(B + '/api/config').json() == {'turnstileSiteKey': ''}, 'bez klíčů Turnstile vypnutý')
sw = requests.get(B + '/sw.js')
ok(sw.status_code == 200 and '/api/' in sw.text, 'service worker je dostupný a /api/ necachuje')
ok(requests.get(B + '/podminky').status_code in (200, 404), 'stránka podmínek (obsah doplní provozovatel)')

print('--- 6. Ceníky ze souborů: smazání a nahrazení')
r = A.post(B + '/api/items/bulk', json={'source': 'Retic 2026.pdf', 'items': [{'name': 'Branka 1', 'price': 100, 'unit': 'ks'}, {'name': 'Vzpěra 200', 'price': 50, 'unit': 'ks'}]}).json()
src = r.get('source_id')
ok(bool(src) and r['added'] == 2, f'import se uloží jako samostatný ceník ({r})')
lst = A.get(B + '/api/items').json()
ok(any(x['id'] == src and x['items'] == 2 and x['name'] == 'Retic 2026.pdf' for x in lst['sources']), 'ceník je v seznamu nahraných ceníků')
r = A.post(B + '/api/items/bulk', json={'source': 'Retic 2027.pdf', 'replace': src, 'items': [{'name': 'Branka 1', 'price': 120, 'unit': 'ks'}]}).json()
ok(r['removed'] == 2 and r['added'] == 1, f'nová verze nahradí starou ({r})')
names = [i['name'] for i in A.get(B + '/api/items').json()['items']]
ok('Vzpěra 200' not in names and 'Panel' in names, 'staré položky ceníku jsou pryč, ručně přidané zůstaly')
ok(X.delete(B + f"/api/items/source/{r['source_id']}").status_code == 404, 'cizí účet nesmaže cizí ceník')
ok(A.delete(B + f"/api/items/source/{r['source_id']}").json()['deleted'] == 1, 'smazání celého ceníku')

print()
if FAILS:
    print(f'NEPROŠLO {len(FAILS)} TESTŮ'); sys.exit(1)
print('VŠECHNY TESTY TOKŮ PROŠLY')
