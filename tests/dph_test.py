"""Plátce / neplátce DPH na dokladu a portál podpory v prohlížeči. Potřebuje Playwright a pdftotext."""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'
A, X, ADM = (client(f'10.57.{run % 250}.{i}') for i in (1, 2, 3))
for n, c in (('a', A), ('x', X), ('adm', ADM)):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': f'dph{n}{run}@x.cz', 'password': PW}).status_code == 201, f'registrace {n}')
sql(f"DELETE FROM users WHERE email = 'boss@x.cz'; UPDATE users SET email = 'boss@x.cz' WHERE email = 'dphadm{run}@x.cz'; UPDATE tenants SET plan = 'tester'; UPDATE users SET email_verified = 1")
ADM = client('10.57.9.9')
ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW})
F = A.post(B + '/api/companies', json={'name': 'Ploty Novák', 'ico': '27082440', 'bank_account': '2102075758/2010', 'street': 'Lipová 1', 'city': 'Praha', 'zip': '11000'}).json()['id']
body = lambda **k: {'company_id': F, 'title': 'Plot', 'customer_name': 'Jana Malá', 'status': 'koncept', 'lines': [{'name': 'Montáž plotu', 'unit': 'bm', 'qty': 10, 'unit_price': 100, 'kind': 'prace'}], **k}
new = lambda: A.post(B + '/api/quotes').json()['id']
put = lambda i, c=A, **k: c.put(B + f'/api/quotes/{i}', json=body(**k))
get = lambda i: A.get(B + f'/api/quotes/{i}').json()['quote']


def pdf(i, kind):
    f = f'/tmp/dph-{i}.pdf'
    open(f, 'wb').write(A.get(B + f'/api/quotes/{i}/pdf?doc={kind}').content)
    t = subprocess.run(['pdftotext', '-layout', f, '-'], capture_output=True, text=True).stdout
    return ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())


print('--- 1. Volba na dokladu')
q = new()
r = put(q).json()
ok(r['total'] == 1000 and r['vat_payer'] == 0, 'bez volby platí nastavení firmy (neplátce)')
r = put(q, vat_payer=1).json()
ok(r['total'] == 1210 and r['vat'] == 210 and r['vat_payer'] == 1, f"plátce na dokladu přičte DPH ({r['total']})")
t = pdf(q, 'quote')
ok(' Plátce DPH' in t and 'Neplátce' not in t and '1 210' in t, 'nabídka v PDF ukazuje plátce a cenu s DPH')
tok = A.post(B + f'/api/quotes/{q}/share').json()
url = tok.get('url') or f"/n/{get(q)['share_token']}"
page = A.get(url if url.startswith('http') and '127.0.0.1' in url else B + '/n/' + url.rsplit('/', 1)[-1]).text
ok('Plátce DPH' in page and 'Neplátce DPH' not in page, 'zákazník na odkazu vidí plátce')
ok(X.put(B + f'/api/quotes/{q}', json=body(vat_payer=0, company_id=None)).status_code == 404 and get(q)['total'] == 1210, 'cizí účet volbu nezmění')
r = A.post(B + f'/api/quotes/{q}/invoice', json={'vat_payer': False})
ok(r.status_code == 409 and not get(q)['invoice_no'], 'faktura s jiným DPH, než je uložené, se nevystaví')
ok(A.post(B + f'/api/quotes/{q}/invoice', json={'vat_payer': True}).status_code == 200, 'se shodným DPH ano')
ok(put(q, vat_payer=0).status_code == 409 and get(q)['vat'] == 210, 'na vystavené faktuře už DPH změnit nejde')
ok('Faktura – daňový doklad' in pdf(q, 'invoice'), 'plátce má daňový doklad')

print('--- 2. Změna firmy nemění vystavené faktury')
q2 = new()
put(q2, vat_payer=0)
A.post(B + f'/api/quotes/{q2}/invoice', json={})
comp = {'name': 'Ploty Novák', 'ico': '27082440', 'bank_account': '2102075758/2010', 'is_default': 1}
A.put(B + f'/api/companies/{F}', json={**comp, 'vat_payer': 1})
r = put(q2, note='Děkujeme')
ok(r.status_code == 200 and r.json()['total'] == 1000, f'poznámka na staré faktuře jde uložit a cena zůstala ({r.status_code})')
ok('Neplátce DPH' in pdf(q2, 'invoice'), 'stará faktura zůstává od neplátce')
A.put(B + f'/api/companies/{F}', json={**comp, 'vat_payer': 0})

print('--- 3. Přepínač v aplikaci')
q3 = new()
put(q3)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ')
    ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n, el=None: SHOTS and (pg.locator(el).first if el else pg).screenshot(path=f'{SHOTS}/{n}.png')
    pg.goto(B + f'/app#/nabidka/{q3}')
    pg.click('summary:has-text("Dodavatel, platnost a DPH")'); pg.wait_for_selector('#editor .vat-switch')
    ok(pg.is_checked('#editor [data-vat][value="0"]'), 'výchozí volba je podle firmy')
    pg.click('#editor .vat-opts label:nth-of-type(2)')
    pg.wait_for_selector('#saved:text-is("Uloženo")')
    ok('1 210' in pg.inner_text('#grand').replace('\u00a0', ' ') and get(q3)['total'] == 1210, 'v konceptu se cena hned přepočítá a uloží')
    ok('DIČ' in pg.inner_text('#editor .vat-switch') and 'jen pro tento doklad' in pg.inner_text('#editor .vat-switch'), 'upozorní na chybějící DIČ a na rozdíl proti firmě')
    pg.locator('#editor .vat-switch').scroll_into_view_if_needed(); shot('dph-koncept')
    pg.click('[data-act=docView][data-view=invoice]')
    pg.wait_for_selector('#docview .vat-switch')
    ok('Faktura – daňový doklad' in pg.inner_text('.paper') and 'Plátce DPH' in pg.inner_text('.paper'), 'náhled faktury plátce')
    shot('dph-faktura')
    pg.click('#docview .vat-opts label:nth-of-type(1)')
    ok('Neplátce DPH' in pg.inner_text('.paper') and 'daňový doklad' not in pg.inner_text('.paper') and not pg.is_visible('#vatDep'), 'přepnutí u faktury hned změní náhled')
    pg.click('#docview .vat-opts label:nth-of-type(2)')
    pg.click('#docview .vat-opts label:nth-of-type(1)')
    pg.click('#docview .vat-opts label:nth-of-type(2)')
    pg.click('[data-act=issueInvoice]')
    pg.wait_for_selector('[data-act=issueInvoice]', state='detached'); pg.wait_for_selector('.paper')
    g = get(q3)
    ok(g['invoice_no'] and g['vat_payer'] == 1 and g['total'] == 1210, f"rychlé přepínání a hned vystavit: faktura má poslední volbu ({g['total']})")
    ok(pg.locator('#docview .vat-switch').count() == 0, 'u vystavené faktury přepínač není')
    q4 = new(); put(q4)
    pg.goto(B + f'/app#/nabidka/{q4}')
    pg.reload(); pg.wait_for_selector('#editor .vat-switch', state='attached')
    pg.click('[data-act=docView][data-view=quote]')
    pg.wait_for_selector('#docview .vat-switch')
    pg.click('#docview .vat-opts label:nth-of-type(2)')
    pg.click('#docview [data-act=vatToCompany]')
    pg.wait_for_selector('#docview [data-act=vatToCompany]', state='detached')
    c = A.get(B + '/api/companies').json()['companies'][0]
    ok(c['vat_payer'] == 1 and c['bank_account'] and c['is_default'] == 1, 'volba se uloží i k firmě a ostatní údaje zůstanou')
    shot('dph-nabidka')

    print('--- 4. Podpora v aplikaci')
    pg.goto(B + '/app#/podpora')
    pg.wait_for_selector('.tk-empty'); shot('podpora-prazdna')
    pg.click('text=Nový požadavek')
    pg.wait_for_selector('.tk-cats')
    pg.click('.tk-cats label:nth-of-type(2)')
    pg.fill('#tkSubject', 'Nejde nahrát ceník <b>PDF</b>')
    pg.fill('#tkBody', 'Dobrý den, ceník od dodavatele se načítá a pak zmizí.\nMá 40 stran.')
    shot('podpora-novy')
    pg.click('button[type=submit]')
    pg.wait_for_selector('.tk-detail')
    ok('Něco nefunguje' in pg.inner_text('.tk-info') and '<b>PDF</b>' in pg.inner_text('h1'), 'založený požadavek má druh a text se vypisuje bezpečně')
    tk = A.get(B + '/api/tickets').json()['tickets'][0]
    ADM.post(B + f"/api/admin/tickets/{tk['id']}/reply", json={'body': 'Dobrý den,\n\nděkujeme za zprávu. Soubor je moc velký, zkuste prosím nahrát jen strany s cenami.'})
    pg.goto(B + '/app#/nabidky'); pg.reload()
    pg.wait_for_selector('.bar .help .count')
    ok(pg.inner_text('.bar .help .count') == '1', 'v liště svítí jedna nová odpověď')
    pg.click('.bar .help')
    pg.wait_for_selector('.tk-new'); shot('podpora-seznam')
    pg.click('.tk-list a')
    pg.wait_for_selector('.msg.admin')
    ok(pg.locator('.bar .help .count').count() == 0, 'po otevření počítadlo zmizí')
    shot('podpora-detail')
    pg.set_viewport_size({'width': 390, 'height': 844}); shot('podpora-detail-mobil')
    ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'detail se na mobil vejde')
    pg.evaluate('scrollTo(0, document.body.scrollHeight)')
    f, t = pg.locator('.app-foot a').last.bounding_box(), pg.locator('.tabs').bounding_box()
    ok(f['y'] + f['height'] <= t['y'], 'odkazy na podmínky nejsou na mobilu schované pod spodní lištou')
    shot('app-pata-mobil')
    pg.click('[data-act=tkResolve]')
    pg.wait_for_selector('.tk-info .solved')
    pg.goto(B + '/app#/podpora'); pg.wait_for_selector('.tk-filter')
    pg.click('[data-k=done]')
    ok(pg.locator('.tk-list li').count() == 1, 'vyřešený požadavek je v druhé záložce'); shot('podpora-seznam-mobil')
    pg.goto(B + f'/app#/nabidka/{q4}'); pg.wait_for_selector('#editor .vat-switch', state='attached')
    ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'nabídka s přepínačem se na mobil vejde')
    ac = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ')
    ac.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in ADM.cookies])
    pg = ac.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B + f"/app#/admin/podpora/{tk['id']}"); pg.wait_for_selector('.tk-detail'); shot('podpora-admin')
    ok(pg.locator('.msg').count() == 2, 'správce vidí celé vlákno')
    ok(not errs, f'bez chyb v konzoli ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY DPH NA DOKLADU A PORTÁLU PODPORY PROŠLY')
