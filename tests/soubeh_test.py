"""Výpadek připojení, víc oken najednou, dvojí kliknutí, krajní hodnoty a přechod mezi tarify.
Potřebuje Playwright."""
import sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

run = int(time.time())
PW = 'Tajne-heslo-123'
A = client(f'10.63.{run % 250}.1')
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': f'sb{run}@x.cz', 'password': PW}).status_code == 201, 'registrace')
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '2099-01-01' WHERE id = (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'sb{run}@x.cz'); UPDATE users SET email_verified = 1")
TEN = f"(SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'sb{run}@x.cz')"
F = A.post(B + '/api/companies', json={'name': 'Ploty Novák', 'ico': '27082440', 'bank_account': '2102075758/2010'}).json()['id']
line = lambda **k: {'name': 'Práce', 'unit': 'ks', 'qty': 1, 'unit_price': 1000, 'kind': 'prace', **k}
body = lambda **k: {'company_id': F, 'title': 'Plot', 'status': 'koncept', 'valid_until': '2099-12-31', 'lines': [line()], **k}
get = lambda i: A.get(B + f'/api/quotes/{i}').json()['quote']
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())

print('--- 1. Uložení ze staršího okna (server)')
q = A.post(B + '/api/quotes').json()['id']
r0 = get(q)['rev']
a1 = A.put(B + f'/api/quotes/{q}', json=body(rev=r0, editor='okno-a'))
ok(a1.status_code == 200 and a1.json()['rev'] == r0 + 1, 'první okno uloží')
r = A.put(B + f'/api/quotes/{q}', json=body(rev=r0, editor='okno-b', lines=[line(unit_price=1)]))
ok(r.status_code == 409 and r.json().get('code') == 'stale' and get(q)['total'] == 1000, 'druhé okno se starší podobou nic nepřepíše')
ok(A.put(B + f'/api/quotes/{q}', json=body(rev=r0, editor='okno-a')).status_code == 200, 'opakované uložení ze stejného okna po výpadku projde')
ok(A.put(B + f'/api/quotes/{q}', json=body()).status_code == 200, 'okno se starší verzí aplikace ukládá dál')
ok('editor' not in get(q), 'označení okna se ven neposílá')

print('--- 2. Krajní hodnoty')
for label, l, want in [('desetinná čárka v množství', line(qty='2,5', unit_price='18,50'), 46.25), ('mezera v tisících', line(unit_price='1 250,50'), 1250.5),
                       ('pevná mezera', line(unit_price='1\u00a0250'), 1250), ('nula', line(unit_price=0), 0), ('text místo ceny', line(unit_price='abc'), 0)]:
    A.put(B + f'/api/quotes/{q}', json=body(lines=[l])); t = get(q)['total']
    ok(t == want, f'{label}: {t}')
A.put(B + f'/api/quotes/{q}', json=body(lines=[line(), line(unit_price=-200)]))
ok(get(q)['total'] == 800, 'záporná položka se odečte (sleva zapsaná řádkem)')

with sync_playwright() as p:
    b = p.chromium.launch()

    def window():
        ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ')
        ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
        return ctx, ctx.new_page()
    c1, w1 = window(); c2, w2 = window()
    errs = []
    for w in (w1, w2):
        w.on('pageerror', lambda e: errs.append(str(e))); w.on('dialog', lambda d: d.accept())
        w.goto(B + f'/app#/nabidka/{q}'); w.wait_for_selector('[data-q=title]')
    saved = lambda w: (w.wait_for_timeout(150), w.wait_for_selector('#saved:text-is("Uloženo")'))

    print('--- 3. Výpadek připojení během ukládání')
    c1.set_offline(True); w1.fill('[data-q=title]', 'Plot bez signálu'); w1.wait_for_selector('#saved:text-is("Neuloženo")')
    ok(get(q)['title'] == 'Plot', 'na serveru je zatím stará podoba')
    w1.click('[data-view=quote]'); w1.click('[data-act=share]'); w1.wait_for_timeout(600)
    ok(w1.locator('#shareUrl').count() == 0, 'neuložená nabídka se nesdílí')
    c1.set_offline(False); saved(w1)
    ok(get(q)['title'] == 'Plot bez signálu', 'po obnovení připojení se úpravy uloží samy')
    w1.click('[data-view=edit]')

    print('--- 4. Dvě okna v aplikaci')
    w2.fill('[data-q=title]', 'Starší okno'); w2.wait_for_selector('#conflict [role=alert]')
    ok(get(q)['title'] == 'Plot bez signálu', 'starší okno novější úpravy nepřepsalo a řekne to')
    w2.click('[data-act=takeTheirs]'); w2.wait_for_selector('#conflict [role=alert]', state='detached')
    ok(w2.input_value('[data-q=title]') == 'Plot bez signálu', 'načte novější podobu')
    w2.fill('[data-q=title]', 'Druhé okno'); saved(w2)
    w1.fill('[data-q=title]', 'Platí tohle'); w1.wait_for_selector('#conflict [role=alert]')
    w1.click('[data-act=keepMine]'); w1.wait_for_selector('#conflict [role=alert]', state='detached'); saved(w1)
    ok(get(q)['title'] == 'Platí tohle', 'nebo se na přání nechá podoba z tohoto okna')

    print('--- 5. Dvojí kliknutí')
    n = len(A.get(B + '/api/quotes').json()['quotes'])
    w1.goto(B + '/app#/nabidky'); w1.wait_for_selector('[data-act=newQuote]'); w1.dblclick('[data-act=newQuote]'); w1.wait_for_selector('[data-q=title]')
    ok(len(A.get(B + '/api/quotes').json()['quotes']) == n + 1, 'dvojklik na Nová nabídka založí jednu')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()
i1, i2 = [A.post(B + f'/api/quotes/{q}/invoice', json={}) for _ in range(2)]
ok(i1.status_code in (200, 201) and get(q)['invoice_no'] and A.get(B + '/api/quotes').status_code == 200, 'faktura vystavena')
ok(i2.status_code == 409 or i2.json().get('invoice_no') == i1.json().get('invoice_no'), f'druhé vystavení nevytvoří další číslo ({i2.status_code})')

print('--- 6. Po skončení a při změně tarifu')
F2 = A.post(B + '/api/companies', json={'name': 'Druhá firma'}).json()['id']
q2 = A.post(B + '/api/quotes').json()['id']
A.put(B + f'/api/quotes/{q2}', json=body())
url = A.post(B + f'/api/quotes/{q2}/share', json={'publish': True}).json()['url']; path = '/n/' + url.split('/n/')[1]
sql(f"UPDATE tenants SET plan = 'start' WHERE id = {TEN}")
ok(len(A.get(B + '/api/companies').json()['companies']) == 2 and A.put(B + f'/api/quotes/{q2}', json=body(company_id=F2)).status_code == 200, 'nižší tarif: firmy nad limit zůstanou a jdou používat')
ok(A.post(B + '/api/companies', json={'name': 'Třetí'}).status_code == 402, 'nižší tarif: další firma nejde přidat')
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '2020-01-01', trial_until = '2020-01-01', ai_extra = 50 WHERE id = {TEN}")
ok(A.post(B + '/api/quotes').status_code == 402 and A.post(B + '/api/ai/intake', json={'text': 'plot'}).status_code == 402, 'po konci tarifu nejde nová nabídka ani AI')
ok(get(q2)['total'] == 1000 and A.put(B + f'/api/quotes/{q2}', json=body(title='Upraveno')).status_code == 200, 'hotová nabídka jde otevřít i upravit')
ok(A.get(B + f'/api/quotes/{q}/pdf').status_code == 200 and A.get(B + '/api/account/export').status_code == 200, 'PDF i export dat fungují')
ok(client(f'10.63.{run % 250}.9').get(B + path).status_code == 200, 'odkaz u zákazníka funguje')
ok(A.get(B + '/api/me').json()['plan']['aiExtra'] == 50, 'dokoupené dotazy zůstávají na účtu')

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY SOUBĚHU PROŠLY')
