"""Páté kolo externího testování: rozepsaná úhrada na faktuře, částka k úhradě ve spodním panelu a účet s víc firmami."""
import os, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql, today

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())
A, X = client(f'10.71.{run % 250}.1'), client(f'10.71.{run % 250}.2')
for c, n in ((A, 'a'), (X, 'x')):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': f'q5{n}{run}@x.cz', 'password': 'Tajne-heslo-123', 'name': 'QA', 'companyName': 'QA'}).status_code == 201, f'registrace {n}')
    sql(f"UPDATE users SET email_verified = 1 WHERE email = 'q5{n}{run}@x.cz'")
    sql(f"UPDATE tenants SET plan = 'tym', plan_until = '2099-01-01' WHERE id = (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'q5{n}{run}@x.cz')")
firm = lambda c, name, **k: c.post(B + '/api/companies', json={'name': name, 'ico': '27082440', 'bank_account': '19-2000145399/0800', **k}).json()['id']


def quote(c, company, customer, price=420):
    q = c.post(B + '/api/quotes').json()['id']
    r = c.put(B + f'/api/quotes/{q}', json={'company_id': company, 'title': 'Plot', 'customer_name': customer, 'status': 'koncept', 'valid_until': '2099-12-31', 'deposit_type': 'percentage', 'deposit_value': 70,
                                             'vat_payer': True, 'lines': [{'name': 'Montáž', 'unit': 'm', 'qty': 1, 'unit_price': price, 'kind': 'prace'}]})
    assert r.status_code == 200, r.text
    return q


F1 = firm(A, 'Ploty První', dic='CZ27082440', vat_payer=True)
q1, q2 = quote(A, F1, 'Novák'), quote(A, F1, 'Dvořák')
no = {q['id']: q['number'] for q in A.get(B + '/api/quotes').json()['quotes']}
yest = today(-1)

with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    cx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ', timezone_id='Europe/Prague', extra_http_headers={'cf-connecting-ip': f'10.71.{run % 250}.1'})
    cx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in A.cookies])
    pg = cx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    txt = lambda s: flat(pg.inner_text(s))
    shot = lambda n: SHOTS and pg.screenshot(path=f'{SHOTS}/{n}.png')
    form = lambda: (pg.input_value('#depAmount'), pg.input_value('#depDate'), pg.input_value('#depMethod'))

    def tab(v):
        pg.click(f'.docnav [data-view={v}]')
        pg.wait_for_selector('#editor:not([hidden])' if v == 'edit' else '#depAmount' if v == 'invoice' else '#docview .share')

    def open_quote(q):
        pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#quoteList'); pg.goto(B + f'/app#/nabidka/{q}'); pg.wait_for_selector(f'h1:has-text("{no[q]}")')

    print('--- 1. Rozepsaná úhrada vydrží')
    open_quote(q1)
    ok(pg.locator('.head [data-q=company_id]').count() == 0 and pg.locator('#editor [data-q=company_id]').count() == 1, 's jednou firmou zůstává výběr dodavatele ve sbalené části')
    tab('invoice')
    ok(txt('#grand') == '508,20 Kč' and form() == ('', today(), 'prevod'), 'bez zálohy je ve spodním panelu celá cena')
    pg.fill('#depAmount', '356'); pg.fill('#depDate', yest); pg.select_option('#depMethod', 'hotove'); pg.fill('#invDue', '2099-01-31')
    want = ('356', yest, 'hotove')
    ok(txt('#grand') == 'K úhradě 152,20 Kč' and 'Celkem 508,20 Kč' in txt('#parts') and 'Zaplaceno 356 Kč' in txt('#parts'), f"spodní panel rozliší celkem a k úhradě ({txt('#parts')} / {txt('#grand')})")
    ok('152,20 Kč' in txt('#docview .paper'), 'náhled faktury počítá doplatek')
    shot('qa5-panel')
    for v in ('edit', 'quote'):
        tab(v); ok(txt('#grand') == '508,20 Kč', f'{v}: mimo fakturu je v panelu celá cena')
        tab('invoice')
        ok(form() == want and pg.input_value('#invDue') == '2099-01-31' and '152,20 Kč' in txt('#docview .paper') and txt('#grand') == 'K úhradě 152,20 Kč', f'po návratu z {v} zůstala částka, datum, způsob, splatnost i doplatek {form()}')
    open_quote(q2); tab('invoice')
    ok(form() == ('', today(), 'prevod') and txt('#grand') == '508,20 Kč', 'v jiné nabídce se rozepsané hodnoty neobjeví')
    open_quote(q1); tab('invoice')
    ok(form() == want, 'po návštěvě jiné nabídky jsou hodnoty zpátky')
    pg.fill('#depAmount', '600'); tab('edit'); tab('invoice')
    ok('víc, než je cena' in txt('#depOver') and txt('#grand') == 'K úhradě 0 Kč', 'upozornění na přeplatek je vidět i po návratu')
    pg.fill('#depAmount', '356')

    print('--- 2. Doplnění DIČ z faktury')
    A.put(B + f'/api/companies/{F1}', json={'name': 'Ploty První', 'ico': '27082440', 'bank_account': '19-2000145399/0800', 'vat_payer': True, 'dic': ''})
    open_quote(q1); tab('invoice'); pg.click('#docview a:has-text("Doplnit DIČ")'); pg.wait_for_selector('form[data-form=company]')
    ok(f'Zpět na nabídku {no[q1]}' in txt('.head'), 'z firmy vede odkaz zpět na nabídku')
    pg.fill('[name=dic]', 'CZ27082440'); pg.click('form[data-form=company] button[type=submit]'); pg.wait_for_selector('#depAmount')
    ok(no[q1] in txt('h1') and form() == want and 'CZ27082440' in txt('#docview .paper'), 'po uložení se vrátí na rozepsanou fakturu, DIČ je doplněné a úhrada zůstala')
    pg.goto(B + '/app#/firmy'); pg.wait_for_selector('h1:text-is("Firmy")'); pg.click('.list a.item'); pg.wait_for_selector('form[data-form=company]')
    ok('Zpět na nabídku' not in txt('.head'), 'z přehledu firem se nikam nevrací')
    pg.click('form[data-form=company] button[type=submit]'); pg.wait_for_selector('form[data-form=company]', state='detached')
    ok('#/nabidka/' not in pg.url, 'a po uložení neotevře žádnou nabídku')

    print('--- 3. Víc firem')
    F2 = firm(A, 'Dílna Druhá'); q3 = quote(A, F2, 'Svoboda', 1000); no[q3] = A.get(B + f'/api/quotes/{q3}').json()['quote']['number']
    pg.goto(B + '/app#/faktury'); pg.wait_for_selector('h1:text-is("Faktury")'); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('[data-co=quoteCo]')
    row = lambda n: flat(pg.locator(f'.list li:has-text("{n}")').inner_text())
    ok('dodavatel Dílna Druhá' in row('Svoboda') and 'dodavatel Ploty První' in row('Novák'), 'v přehledu nabídek je vidět dodavatel')
    shot('qa5-nabidky')
    pg.select_option('[data-co=quoteCo]', F2)
    ok(pg.locator('#quoteList li').count() == 1 and txt('#quoteCount') == '1 nabídka z 3', f"filtr firmy ({txt('#quoteCount')})")
    open_quote(q3)
    ok(pg.locator('.head [data-q=company_id]').count() == 1 and pg.locator('#editor [data-q=company_id]').count() == 0, 'výběr dodavatele je hned pod číslem nabídky')
    shot('qa5-editor')
    tab('quote'); pg.select_option('.head [data-q=company_id]', F1); pg.wait_for_selector('#docview .paper:has-text("Ploty První")')
    ok(A.get(B + f'/api/quotes/{q3}').json()['quote']['company_id'] == F1, 'změna dodavatele se uloží a otevřený doklad se překreslí')
    pg.select_option('.head [data-q=company_id]', F2); pg.wait_for_selector('#docview .paper:has-text("Dílna Druhá")')
    tab('invoice'); pg.click('[data-act=issueInvoice]'); pg.wait_for_selector('#payBoxInv')
    ok(pg.is_disabled('.head [data-q=company_id]'), 'u vystavené faktury už dodavatele změnit nejde')

    print('--- 4. Vystavení a přehled faktur')
    open_quote(q1); tab('invoice')
    ok(form() == want, 'rozepsaná faktura první nabídky pořád drží')
    pg.click('[data-act=issueInvoice]'); pg.wait_for_selector('#payBoxInv')
    pay = A.get(B + f'/api/quotes/{q1}').json()['quote']['payments']
    ok([(x['amount'], x['paid_on'], x['method']) for x in pay] == [(356, yest, 'hotove')], f'vystavená faktura má přesně zadanou platbu ({pay})')
    ok(txt('#grand') == 'K úhradě 152,20 Kč', 'panel u vystavené faktury ukazuje zbytek')
    pg.goto(B + '/app#/faktury'); pg.wait_for_selector('[data-co=inv]')
    ok('dodavatel Dílna Druhá' in row('Svoboda') and 'dodavatel Ploty První' in row('Novák'), 'v přehledu faktur je vidět dodavatel')
    pg.select_option('[data-co=inv]', F1); pg.locator('#invList li:has-text("Svoboda")').wait_for(state='detached')
    ok(pg.locator('#invList li').count() == 1 and 'Zbývá zaplatit 152,20 Kč' in txt('.tiles') and pg.input_value('[data-co=inv]') == F1, 'filtr firmy u faktur přepočítá i součty')
    shot('qa5-faktury')
    F3 = firm(A, 'Nová bez faktur'); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#quoteList'); pg.goto(B + '/app#/faktury'); pg.wait_for_selector(f'[data-co=inv] option[value="{F3}"]', state='attached')
    pg.select_option('[data-co=inv]', F3); pg.wait_for_selector('text=Za tuhle firmu zatím žádná faktura není.')
    pg.select_option('[data-co=inv]', ''); pg.locator('#invList li').nth(1).wait_for()
    ok(pg.locator('#invList li').count() == 2, 'prázdná firma nezablokuje filtr')

    print('--- 5. Mobil a oddělení účtů')
    pg.set_viewport_size({'width': 390, 'height': 844})
    for h in ('nabidky', 'faktury', f'nabidka/{q1}'):
        pg.goto(B + '/app#/firmy'); pg.wait_for_selector('h1:text-is("Firmy")'); pg.goto(B + '/app#/' + h); pg.wait_for_selector('.co-filter, .supplier')
        ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{h}: vejde se na mobil')
        shot('qa5-mobil-' + h.split('/')[0])
    all_, one = A.get(B + '/api/invoices').json(), A.get(B + '/api/invoices', params={'company': F2}).json()
    # Platba je ze včerejška: 1. ledna už patří do loňských příjmů.
    ok(all_['totals']['year'] == (356 if yest[:4] == today()[:4] else 0) and one['totals']['year'] == 0 and one['totals']['open'] == 1000 and all_['totals']['open'] == 1152.2, f"součty podle firmy ({one['totals']})")
    r = X.get(B + '/api/invoices', params={'company': F1}).json()
    ok(r['invoices'] == [] and r['totals']['year'] == 0, 'cizí firma ve filtru nic neukáže')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY PÁTÉHO KOLA PROŠLY')
