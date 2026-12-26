"""Změna tarifu uprostřed zaplaceného období: výpočet, objednávka, potvrzení platby, přechod na další úsek a obrazovka.
Potřebuje Node a Playwright."""
import datetime, json, math, os, subprocess, sys, threading, time
import requests
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'
day = lambda n: (datetime.datetime.now(datetime.timezone.utc).date() + datetime.timedelta(days=n)).isoformat()
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())

print('--- 1. Výpočet')
out = subprocess.run(['node', 'tests/rozvrh_test.mjs'], capture_output=True, text=True)
for l in out.stdout.splitlines():
    ok(l.startswith('OK'), l[5:])
ok(out.returncode == 0 and len(out.stdout.splitlines()) >= 16, 'výpočet doběhl celý')

A, X, ADM = (client(f'10.64.{run % 250}.{i}') for i in (1, 2, 3))
for n, c in (('a', A), ('x', X), ('adm', ADM)):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': f'tar{n}{run}@x.cz', 'password': PW}).status_code == 201, f'registrace {n}')
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz', email_verified = 1 WHERE email = 'taradm{run}@x.cz'")
ADM = client(f'10.64.{run % 250}.4'); ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW})
TEN = lambda n: f"(SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'tar{n}{run}@x.cz')"
order = lambda c, **b: c.post(B + '/api/billing/order', json=b)
pay = lambda o: ADM.post(B + f"/api/admin/subscriptions/{o.json()['order']['id']}/paid")
bill = lambda c: c.get(B + '/api/billing').json()
me = lambda c: c.get(B + '/api/me').json()['plan']

print('--- 2. Pozastavení levnějšího tarifu')
ok(bill(A)['change'] is None and order(A, plan='start', months=1, change='convert').status_code == 400, 'bez zaplaceného tarifu není co přepočítávat')
ok(pay(order(A, plan='start', months=12)).status_code == 200 and me(A)['until'] and bill(A)['change']['start']['1'] is None, 'roční Start')
s_end = me(A)['until']; s_days = (datetime.date.fromisoformat(s_end) - datetime.date.fromisoformat(day(0))).days
c = bill(A)['change']['profi']['1']
ok(c['rest'] == [{'plan': 'start', 'days': s_days, 'czk': 2390}] and [s['plan'] for s in c['keep']] == ['profi', 'start'], 'nabídka ukazuje zbytek a pořadí')
o = order(A, plan='profi', months=1)
ok(me(A)['id'] == 'start', 'před zaplacením se nic nemění')
r = pay(o).json(); m = me(A)
ok(m['id'] == 'profi' and m['until'] == c['keep'][0]['to'] == r['to'] and m['aiLimit'] == 150 and m['next'][0]['plan'] == 'start' and m['next'][0]['to'] == c['keep'][1]['to'], f"Profi hned, potom Start do {m['next'][0]['to']}")
days = (datetime.date.fromisoformat(m['next'][0]['to']) - datetime.date.fromisoformat(m['until'])).days
ok(days == s_days, f'Start má pořád všech {days} dní')
ok(pay(o).status_code in (404, 409) and me(A)['until'] == m['until'], 'druhé potvrzení téže platby nic nepřidá')

print('--- 3. Přechod na další úsek')
seg = json.dumps([{'plan': 'profi', 'from': day(-31), 'to': day(-1), 'czk': 449}, {'plan': 'start', 'from': day(-1), 'to': day(100), 'czk': 600}])
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '{day(-1)}', plan_segments = '{seg}' WHERE id = {TEN('a')}")
m = me(A)
ok(m['id'] == 'start' and m['until'] == day(100) and not m['expired'] and m['aiLimit'] == 50, 'po konci Profi hned pokračuje Start')
ok(A.post(B + '/api/quotes').status_code == 201 and bill(A)['canBuyPacks'] is False, 'aplikace se řídí novým tarifem')
ok(requests.get(B + '/__scheduled?cron=17+1+*+*+*').status_code == 200, 'noční úloha proběhne'); time.sleep(1.5)
t = next(x for x in ADM.get(B + '/api/admin/tenants?q=' + f'tara{run}').json()['tenants'])
ok(t['plan'] == 'start' and t['plan_until'] == day(100) and t['group'] == 'paying' and 'plan_segments' not in t, 'a srovná i údaje v administraci')
sql(f"UPDATE tenants SET plan = 'start', plan_until = '{day(-1)}', plan_segments = '{json.dumps([{'plan': 'start', 'from': day(-31), 'to': day(-1), 'czk': 249}])}' WHERE id = {TEN('a')}")
ok(me(A)['expired'] and me(A)['id'] == 'free', 'když nic dalšího není, tarif skončí')

print('--- 4. Přepočet na dny')
sql(f"UPDATE tenants SET plan = 'tym', plan_until = '{day(20)}', plan_segments = '{json.dumps([{'plan': 'tym', 'from': day(-11), 'to': day(20), 'czk': 849}])}' WHERE id = {TEN('a')}")
c = bill(A)['change']['start']['3']; bought = None
o = order(A, plan='start', months=3, change='convert'); r = pay(o).json(); m = me(A)
bought = (datetime.date.fromisoformat(r['to']) - datetime.date.fromisoformat(r['from'])).days
want = math.ceil(849 * 20 / 31 * bought / 709 - 1e-9)
ok(c['convert']['creditDays'] == want == r['creditDays'], f'20 dní Týmu = {want} dní Startu')
ok(m['id'] == 'start' and m['next'] == [] and m['until'] == c['convert']['until'], f"Start platí hned a do {m['until']}")
paid = next(x for x in bill(A)['orders'] if x['id'] == o.json()['order']['id'])
ok(paid['period_to'] == r['to'] and paid['change'] == 'convert', 'na faktuře zůstane jen koupené období')

print('--- 5. Neznámá hodnota, souběh, izolace')
ADM.put(B + f"/api/admin/tenants/{t['id']}", json={'plan': 'profi', 'status': 'active'})
ok(me(A)['id'] == 'profi' and me(A)['until'] is None and me(A)['next'] == [], 'ruční změna správcem starý rozvrh zruší')
sql(f"UPDATE tenants SET plan = 'start', plan_until = '{day(50)}', plan_segments = NULL WHERE id = {TEN('x')}")
ok(bill(X)['change']['profi']['1']['convert'] is None and order(X, plan='profi', months=1, change='convert').status_code == 400, 'zbytek bez zaplacené částky přepočítat nejde')
o = order(X, plan='profi', months=1); codes = []
th = [threading.Thread(target=lambda: codes.append(pay(o).status_code)) for _ in range(4)]
[x.start() for x in th]; [x.join() for x in th]
m = me(X)
ok(codes.count(200) == 1 and m['id'] == 'profi' and m['next'][0]['to'] == (datetime.date.fromisoformat(m['until']) + datetime.timedelta(days=50)).isoformat(), f'čtyři potvrzení najednou zapnou tarif jednou ({sorted(codes)})')
o = order(X, pack='ai100'); codes = []
th = [threading.Thread(target=lambda: codes.append(pay(o).status_code)) for _ in range(4)]
[x.start() for x in th]; [x.join() for x in th]
ok(me(X)['aiExtra'] == 100, f"balíček dotazů se přičte jednou ({me(X)['aiExtra']})")
ok(me(A)['id'] == 'profi' and me(A)['aiExtra'] == 0, 'druhého účtu se to nedotkne')

print('--- 6. Obrazovka')
sql(f"UPDATE tenants SET plan = 'start', plan_until = '{day(300)}', plan_segments = '{json.dumps([{'plan': 'start', 'from': day(-65), 'to': day(300), 'czk': 2390}])}' WHERE id = {TEN('a')}; DELETE FROM login_attempts WHERE key LIKE 'order:%'")
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='cs-CZ')
    ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.dismiss())
    pg.goto(B + '/app#/predplatne'); pg.click('[data-act=billPeriod][data-m="1"]')
    pg.click('[data-act=orderPlan][data-plan=start]'); pg.wait_for_timeout(200)
    ok(pg.locator('#planDlg[open]').count() == 0, 'prodloužení stejného tarifu se na nic neptá')
    pg.click('[data-act=orderPlan][data-plan=profi]'); pg.wait_for_selector('#planDlg[open]')
    txt = flat(pg.inner_text('#planDlg'))
    ok('300 dní tarifu Start' in txt and 'Pozastavit Start a nechat na potom' in txt and 'Zbytek má hodnotu 1 964,38 Kč' in txt, 'okno ukáže zbytek, jeho hodnotu a obě možnosti')
    ok(pg.evaluate("(() => { const d = document.querySelector('#planDlg'); return d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().width <= innerWidth; })()"), 'na mobilu se vejde')
    SHOTS and pg.screenshot(path=f'{SHOTS}/zmena-tarifu-mobil.png')
    pg.check('#planDlg input[value=convert]'); pg.click('#planDlg button[type=submit]'); pg.wait_for_selector('#payBox')
    ok('přepočítáme na dny' in flat(pg.inner_text('#payBox')) and bill(A)['pending']['change'] == 'convert', 'volba se uloží k objednávce')
    pg.set_viewport_size({'width': 1280, 'height': 900})
    pg.click('[data-act=billPeriod][data-m="1"]'); pg.click('[data-act=orderPlan][data-plan=tym]'); pg.wait_for_selector('#planDlg[open]')
    SHOTS and pg.screenshot(path=f'{SHOTS}/zmena-tarifu.png')
    pg.click('#planDlg button[type=submit]'); pg.wait_for_selector('#payBox')
    ADM.post(B + f"/api/admin/subscriptions/{bill(A)['pending']['id']}/paid"); pg.reload(); pg.wait_for_selector('.plan-note')
    ok('Tarif Tým' in flat(pg.inner_text('.plan-note')) and 'potom Start do' in flat(pg.inner_text('.plan-note')), 'Předplatné ukazuje, co běží a co přijde potom')
    SHOTS and pg.screenshot(path=f'{SHOTS}/predplatne-potom.png')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY ZMĚNY TARIFU PROŠLY')
