"""Testy funkcí z 21. 12. 2026: balíčky AI dotazů, upozornění na útratu, dvoufázové ověření, zálohy.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md), dev server spusťte s --test-scheduled.
"""
from datetime import datetime
from zoneinfo import ZoneInfo
import base64, gzip, hashlib, hmac, os, sqlite3, struct, subprocess, sys, time, json, tempfile
import requests

B = 'http://127.0.0.1:8787'
ROOT = __file__.rsplit('/tests/', 1)[0]
FAILS = []


def ok(cond, msg):
    print(('OK  ' if cond else 'FAIL'), msg)
    if not cond:
        FAILS.append(msg)


def sql(q):
    r = subprocess.run(['npx', 'wrangler', 'd1', 'execute', 'krafto-db', '--local', '-c', 'wrangler.mock.jsonc', '--json', '--command', q],
                       capture_output=True, text=True, cwd=ROOT)
    import json
    try:
        return json.loads(r.stdout)[0]['results']
    except Exception:
        return []


def client(ip):
    s = requests.Session()
    s.headers['origin'] = B
    s.headers['cf-connecting-ip'] = ip
    return s


def totp(secret, step):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    h = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    o = h[19] & 15
    return '%06d' % ((struct.unpack('>I', h[o:o + 4])[0] & 0x7fffffff) % 1000000)


PW = 'heslo-bezpecne-1'
run = str(int(time.time()))[-6:]
P, S_, T, ADM = client('10.1.0.1'), client('10.1.0.2'), client('10.1.0.3'), client('10.1.0.4')
for c, e in ((P, f'profi{run}@x.cz'), (S_, f'start{run}@x.cz'), (T, f'totp{run}@x.cz'), (ADM, f'adm{run}@x.cz')):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': e, 'password': PW}).status_code == 201, f'registrace {e}')
# Admin: e-mail správce nejde zaregistrovat, proto ho přejmenujeme přímo v databázi a přihlásíme znovu.
sql(f"DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz' WHERE email = 'adm{run}@x.cz'")
ADM = client('10.1.0.4')
ok(ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW}).status_code == 200, 'přihlášení admina')
tid = lambda c: [t for t in ADM.get(B + '/api/admin/tenants').json()['tenants'] if t['email'] == c][0]['id']
P_ID, S_ID = tid(f'profi{run}@x.cz'), tid(f'start{run}@x.cz')
ADM.put(B + f'/api/admin/tenants/{P_ID}', json={'plan': 'profi', 'status': 'active'})
ADM.put(B + f'/api/admin/tenants/{S_ID}', json={'plan': 'start', 'status': 'active'})

print('--- 1. Tarify a balíčky AI dotazů')
me = S_.get(B + '/api/me').json()['plan']
ok(me['aiLimit'] == 50, f"Start má 50 AI dotazů měsíčně ({me['aiLimit']})")
b = P.get(B + '/api/billing').json()
ok([p['aiMonth'] for p in b['plans']] == [50, 150, 250], f"limity Start/Profi/Tým: {[p['aiMonth'] for p in b['plans']]}")
ok(b['canBuyPacks'] and [(k['calls'], k['price']) for k in b['packs']] == [(100, 149), (300, 399)], 'Profi vidí balíčky 100 za 149 a 300 za 399')
ok(S_.get(B + '/api/billing').json()['canBuyPacks'] is False, 'Start balíčky nevidí')
ok(S_.post(B + '/api/billing/order', json={'pack': 'ai100'}).status_code == 403, 'Start si balíček objednat nemůže')
ok(P.post(B + '/api/billing/order', json={'pack': 'nesmysl'}).status_code == 400, 'neexistující balíček → 400')
r = P.post(B + '/api/billing/order', json={'pack': 'ai100'})
o = r.json().get('order', {})
ok(r.status_code == 201 and o.get('amount') == 149 and o.get('pack') is True, f'objednávka balíčku: {r.status_code} {o.get("amount")}')
ok(P.post(B + f'/api/admin/subscriptions/{o.get("id")}/paid').status_code in (403, 404), 'zákazník si sám nezaplatí')
ok(ADM.post(B + f'/api/admin/subscriptions/{o.get("id")}/paid').status_code == 200, 'admin potvrdí platbu balíčku')
me = P.get(B + '/api/me').json()['plan']
ok(me['aiExtra'] == 100 and me['id'] == 'profi', f"po zaplacení 100 dotazů navíc, tarif beze změny ({me['aiExtra']}, {me['id']})")
# Vlastní limit 1 dotaz: první jde z tarifu, další dva z dokoupených.
ADM.put(B + f'/api/admin/tenants/{P_ID}', json={'plan': 'profi', 'status': 'active', 'ai_limit': 1})
codes = [P.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'}).status_code for _ in range(3)]
me = P.get(B + '/api/me').json()['plan']
ok(codes == [200, 200, 200] and me['aiExtra'] == 98, f'po vyčerpání tarifu se čerpají dokoupené: {codes}, zbývá {me["aiExtra"]}')
sql(f"UPDATE tenants SET ai_extra = 0 WHERE id = '{P_ID}'")
r = P.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'})
ok(r.status_code == 402 and 'dokoupit' in r.json().get('error', ''), f'bez dokoupených dotazů 402 s nabídkou dokoupení: {r.status_code}')
ADM.put(B + f'/api/admin/tenants/{P_ID}', json={'plan': 'profi', 'status': 'active', 'ai_limit': None})

print('--- 2. Upozornění na útratu AI')
sql("DELETE FROM sys_flags")
# Krafto počítá den podle Prahy, date('now') v SQLite je UTC a po půlnoci by test hlásil chybu.
DEN = datetime.now(ZoneInfo('Europe/Prague')).date().isoformat()
sql(f"INSERT INTO ai_usage (tenant_id, day, calls, cost_uusd) VALUES ('global-test', '{DEN}', 0, 6000000)")
r = P.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'})
flags = [x['key'] for x in sql('SELECT key FROM sys_flags')]
ok(r.status_code == 200 and any(k.startswith('ai50:') for k in flags), f'nad 50 % rozpočtu se zapíše upozornění: {flags}')
P.post(B + '/api/ai/intake', json={'text': 'Plot 10 m'})
ok(len(sql("SELECT key FROM sys_flags WHERE key LIKE 'ai50:%'")) == 1, 'upozornění odejde jen jednou za den')
sql("DELETE FROM ai_usage WHERE tenant_id = 'global-test'")

print('--- 3. Dvoufázové ověření')
ok(T.get(B + '/api/2fa').json() == {'enabled': False, 'recoveryLeft': 0}, '2FA je výchozí vypnuté')
setup = T.post(B + '/api/2fa/setup').json()
sec = setup['secret']
ok(setup['uri'].startswith('otpauth://totp/Krafto') and len(sec) == 32, 'nastavení vrátí klíč a otpauth odkaz')
ok(T.post(B + '/api/2fa/enable', json={'code': '000000'}).status_code == 400, 'špatný kód při zapnutí → 400')
step = int(time.time() // 30)
r = T.post(B + '/api/2fa/enable', json={'code': totp(sec, step)})
rec = r.json().get('recovery', [])
ok(r.status_code == 200 and len(rec) == 8, f'zapnutí vrátí 8 záložních kódů ({r.status_code})')
ok(T.get(B + '/api/me').status_code == 200, 'zařízení, ze kterého se 2FA zapnulo, zůstane přihlášené')
email = f'totp{run}@x.cz'
L = client('10.1.0.9')
r = L.post(B + '/api/auth/login', json={'email': email, 'password': PW})
ok(r.status_code == 200 and r.json().get('twofa') and 'set-cookie' not in r.headers, 'po heslu server chce kód a nepřihlásí')
ok(L.get(B + '/api/me').status_code == 401, 'bez kódu žádná session')
ok(L.post(B + '/api/auth/login', json={'email': email, 'password': 'spatne-heslo-1', 'code': totp(sec, step)}).status_code == 401, 'kód bez správného hesla nepomůže')
ok(L.post(B + '/api/auth/login', json={'email': email, 'password': PW, 'code': '123456'}).status_code == 401, 'špatný kód → 401')
ok(L.post(B + '/api/auth/login', json={'email': email, 'password': PW, 'code': totp(sec, step)}).status_code == 401, 'kód použitý při zapnutí nejde použít znovu')
ok(L.post(B + '/api/auth/login', json={'email': email, 'password': PW, 'code': totp(sec, step + 1)}).status_code == 200, 'další platný kód přihlásí')
ok(L.get(B + '/api/me').status_code == 200, 'session po přihlášení s kódem')
L2 = client('10.1.0.10')
ok(L2.post(B + '/api/auth/login', json={'email': email, 'password': PW, 'code': rec[0]}).status_code == 200, 'záložní kód přihlásí')
ok(client('10.1.0.11').post(B + '/api/auth/login', json={'email': email, 'password': PW, 'code': rec[0]}).status_code == 401, 'záložní kód jde použít jen jednou')
ok(T.get(B + '/api/2fa').json()['recoveryLeft'] == 7, 'zbývá 7 záložních kódů')
ok(T.post(B + '/api/2fa/disable', json={'password': 'spatne', 'code': rec[1]}).status_code == 400, 'vypnutí bez hesla nejde')
ok(T.post(B + '/api/2fa/disable', json={'password': PW, 'code': rec[1]}).status_code == 200, 'vypnutí heslem a záložním kódem')
ok(client('10.1.0.12').post(B + '/api/auth/login', json={'email': email, 'password': PW}).json().get('ok') is True, 'po vypnutí stačí heslo')
X = client('10.1.0.13')
X.post(B + '/api/auth/register', json={'terms': True, 'email': f'cizi{run}@x.cz', 'password': PW})
ok(X.post(B + '/api/2fa/disable', json={'password': PW, 'code': rec[2]}).status_code == 409, 'cizí účet záložní kódy jiného nepoužije')

print('--- 4. Zálohy a úložiště')
P.post(B + '/api/items/bulk', json={'items': [{'name': f"Položka {i} s 'uvozovkou' a ěščř", 'category': 'Záloha', 'unit': 'ks', 'price': i, 'kind': 'material'} for i in range(1200)]})
count_items = sql('SELECT COUNT(*) AS n FROM price_items')[0]['n']
ok(P.get(B + '/api/admin/storage').status_code in (403, 404), 'zákazník úložiště adminu neuvidí')
ok(P.post(B + '/api/admin/backup').status_code in (403, 404), 'zákazník zálohu nespustí')
kq = P.post(B + '/api/quotes').json()['id']; item = P.get(B + '/api/items').json()['items'][0]['id']
ok(P.put(B + f'/api/quotes/{kq}', json={'title': 'Do zálohy', 'status': 'koncept', 'lines': [{'item_id': item, 'name': 'Práce', 'unit': 'ks', 'qty': 1, 'unit_price': 10, 'kind': 'prace'}]}).status_code == 200
   and P.post(B + '/api/kits', json={'code': 'zal', 'name': 'Sada', 'unit': 'm', 'rows': [{'item_id': item, 'per_unit': 1, 'fixed': 0, 'round_up': False}]}).status_code == 201, 'nabídka a sada, které má záloha obsahovat')
r = ADM.post(B + '/api/admin/backup')
bk = r.json()
ok(r.status_code == 200 and int(bk['rows']) > 10 and bk['weekly'], f"ruční záloha: {bk.get('rows')} řádků, {bk.get('gzBytes')} B gzip, týdenní {bk.get('weekly')}")
r = ADM.post(B + '/api/admin/backup').json()
ok(r['weekly'] is False, 'druhá záloha týž den týdenní nepřepíše')
st = ADM.get(B + '/api/admin/storage').json()
ok(st['dbBytes'] and all(x['size'] for x in st['backups']), f"admin vidí velikost DB ({st['dbBytes']} B) a obě zálohy")
ok(requests.get(B + '/__scheduled?cron=17+1+*+*+*').status_code == 200, 'noční cron proběhne')
# Obnova: stáhnout zálohu z lokálního R2 a pustit ji do prázdné SQLite.
out = '/tmp/krafto-backup-test.sql.gz'
subprocess.run(['npx', 'wrangler', 'r2', 'object', 'get', 'krafto-files/sys/backup/denni.sql.gz', '--local', '-c', 'wrangler.mock.jsonc', '--file', out], capture_output=True, cwd=ROOT)
try:
    dump = gzip.open(out).read().decode()
    db = sqlite3.connect(':memory:')
    db.executescript(dump)
    users = db.execute('SELECT COUNT(*) FROM users').fetchone()[0]
    tenants = db.execute('SELECT COUNT(*) FROM tenants').fetchone()[0]
    ok(users >= 5 and tenants >= 5, f'záloha jde obnovit do prázdné databáze ({users} uživatelů, {tenants} účtů)')
    got = db.execute('SELECT COUNT(*), COUNT(DISTINCT id) FROM price_items').fetchone()
    ok(got == (count_items, count_items) and count_items >= 1200, f'záloha po částech má všechny položky a žádnou dvakrát ({got}, v databázi {count_items})')
    ok('totp_secret' in dump and 'ai_extra' in dump, 'záloha obsahuje i nové sloupce')
    # Stejný postup jako v návodu v src/backup.js: D1 hlídá cizí klíče, takže záleží na pořadí tabulek a dat.
    want = int(next(x for x in ADM.get(B + '/api/admin/storage').json()['backups'] if x['kind'] == 'daily')['meta']['rows'])
    tables = [t for t, in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
    children = sum(db.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0] for t in ('quote_lines', 'quote_versions', 'kit_items'))
    ok(children > 0 and sum(db.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0] for t in tables) == want, f'v záloze jsou všechny řádky ({want}, z toho {children} navázaných na nabídky a sady)')
    strict = sqlite3.connect(':memory:'); strict.execute('PRAGMA foreign_keys = ON')
    strict.executescript(dump.replace('PRAGMA defer_foreign_keys = true;', ''))
    ok(not strict.execute('PRAGMA foreign_key_check').fetchall(), 'odkazované řádky jsou v záloze dřív než ty, které na ně odkazují')
    with tempfile.TemporaryDirectory() as tmp:
        open(tmp + '/wrangler.jsonc', 'w').write(json.dumps({'name': 'obnova', 'compatibility_date': '2026-12-01', 'd1_databases': [{'binding': 'DB', 'database_name': 'obnova', 'database_id': 'obnova'}]}))
        open(tmp + '/denni.sql', 'w', encoding='utf-8', newline='').write(dump)
        d1 = lambda *a: subprocess.run([ROOT + '/node_modules/.bin/wrangler', 'd1', 'execute', 'obnova', '--local', *a], capture_output=True, text=True, cwd=tmp)
        r = d1('--file', 'denni.sql')
        n = d1('--json', '--command', 'SELECT (SELECT COUNT(*) FROM price_items) AS items, (SELECT COUNT(*) FROM quote_lines) AS lines')
        ok(r.returncode == 0 and json.loads(n.stdout)[0]['results'][0] == {'items': count_items, 'lines': db.execute('SELECT COUNT(*) FROM quote_lines').fetchone()[0]}, f'záloha jde obnovit do D1 podle návodu' + ('' if r.returncode == 0 else ': ' + r.stderr[-300:]))
except Exception as e:
    ok(False, f'obnova zálohy: {e}')
stale = lambda: len(sql("SELECT id FROM error_log WHERE path = 'cron:backup'"))
n0 = stale()
requests.get(B + '/__scheduled?cron=7+8+*+*+*')
time.sleep(1)
ok(stale() == n0, 'ranní kontrola čerstvou zálohu nehlásí')
subprocess.run(['npx', 'wrangler', 'r2', 'object', 'delete', 'krafto-files/sys/backup/denni.sql.gz', '--local', '-c', 'wrangler.mock.jsonc'], capture_output=True, cwd=ROOT)
requests.get(B + '/__scheduled?cron=7+8+*+*+*')
time.sleep(1)
ok(stale() == n0 + 1, 'ranní kontrola ohlásí chybějící zálohu')
ok(ADM.get(B + '/api/files/..%2Fsys%2Fbackup%2Fdenni.sql.gz').status_code == 404, 'záloha nejde stáhnout přes API souborů')

print('--- 5. Veřejný ceník tarifů (/api/plans)')
r = requests.get(B + '/api/plans')
ok(r.status_code == 200, '/api/plans odpoví bez přihlášení')
pl = r.json() if r.status_code == 200 else {}
ids = [p['id'] for p in pl.get('plans', [])]
ok(all(x in ids for x in ('start', 'profi', 'tym')), f'ceník obsahuje start, profi a tym ({ids})')
ok('tester' not in r.text, 'ceník neobsahuje tarif tester')
ok(set(pl) == {'trial', 'plans', 'packs'} and all(set(p) <= {'id', 'name', 'ai', 'aiMonth', 'companies', 'seats', 'packs', 'prices'} for p in pl.get('plans', [])),
   'ceník vrací jen veřejné údaje o tarifech')
ok(pl.get('trial') == {'days': 14, 'quotes': 3, 'ai': 15, 'mails': 3}, f"zkušební verze v ceníku: {pl.get('trial')}")
ok('max-age=300' in r.headers.get('cache-control', '') and 'public' in r.headers.get('cache-control', ''), f"ceník jde cachovat ({r.headers.get('cache-control')})")

print('--- Výchozí přirážka nového účtu je 0 %')
M = client(f'10.{int(run) % 200 + 30}.9.9')
ok(M.post(B + '/api/auth/register', json={'terms': True, 'email': f'mk{run}@x.cz', 'password': PW}).status_code == 201, 'registrace nového účtu')
st = M.get(B + '/api/me').json().get('tenant', {}).get('settings', {})
ok(st.get('markupWork') == 0 and st.get('markupMaterial') == 0, f"přirážka na práci i materiál 0 % ({st.get('markupWork')}, {st.get('markupMaterial')})")
it = M.post(B + '/api/items', json={'name': 'Montáž plotu', 'unit': 'bm', 'price': 390, 'kind': 'prace'}).json()
items = M.get(B + '/api/items').json().get('items', [])
ok(any(i['name'] == 'Montáž plotu' and i['final_price'] == 390 for i in items), 'cena z ceníku jde do nabídky beze změny (390 Kč)')
ok(M.put(B + '/api/settings', json={'markupWork': 20}).status_code == 200, 'přirážku jde nastavit')
items = M.get(B + '/api/items').json().get('items', [])
ok(any(i['name'] == 'Montáž plotu' and i['final_price'] == 468 for i in items), 'po nastavení 20 % je prodejní cena 468 Kč')

print()
if FAILS:
    print(f'NEPROŠLO {len(FAILS)} TESTŮ'); sys.exit(1)
print('VŠECHNY TESTY FUNKCÍ PROŠLY')
