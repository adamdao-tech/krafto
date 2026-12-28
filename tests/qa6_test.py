#!/usr/bin/env python3
"""Nálezy QA6: podklady pro účetní za správnou firmu (výběr, název a obsah ZIPu, výdaje bez firmy). SHOTS=<složka> uloží snímky."""
import io, os, sys, time, zipfile
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql, today

SHOTS = os.environ.get('SHOTS')
run = str(int(time.time()))[-7:]
c = client('10.66.0.1')
mail = f'qa6-{run}@x.cz'
c.post(f'{B}/api/auth/register', json={'email': mail, 'password': 'dlouheheslo123', 'name': 'QA', 'companyName': 'QA6', 'terms': True})
tid = sql(f"SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = '{mail}'")[0]['tenant_id']
sql(f"UPDATE tenants SET plan = 'tym', plan_until = '{today(30)}' WHERE id = '{tid}'")
firm = lambda n: c.post(f'{B}/api/companies', json={'name': n}).json()['id']
F1 = firm('Adam Salač')


def invoice(co, customer, price):
    q = c.post(f'{B}/api/quotes').json()['id']
    c.put(f'{B}/api/quotes/{q}', json={'company_id': co, 'title': 'Práce', 'customer_name': customer, 'lines': [{'name': 'Práce', 'kind': 'prace', 'unit': 'h', 'qty': 1, 'unit_price': price}]})
    assert c.post(f'{B}/api/quotes/{q}/invoice', json={}).status_code == 200


def expense(co, note):
    assert c.post(f'{B}/api/expenses', files={'spent_on': (None, today()), 'amount': (None, '50'), 'note': (None, note), 'company_id': (None, co or '')}).status_code == 201


def files(path):
    with zipfile.ZipFile(path) as z:
        return {n: z.read(n).decode('utf-8-sig', 'ignore') for n in z.namelist() if n.endswith(('.csv', '.txt'))}, [n for n in z.namelist() if n.endswith('.pdf')]


with sync_playwright() as p:
    br = p.chromium.launch()
    cx = br.new_context(viewport={'width': 1000, 'height': 900}, accept_downloads=True, extra_http_headers={'cf-connecting-ip': '10.66.0.2'}, service_workers='block')
    cx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in c.cookies])
    pg = cx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    f = '[data-form=accountant]'

    def go(h='faktury'):
        pg.goto(f'{B}/app#/{h}')
        pg.reload()
        pg.wait_for_selector(f)
        pg.wait_for_timeout(300)

    def get():
        with pg.expect_download() as dl:
            pg.click(f'{f} button[type=submit]')
        return dl.value

    invoice(F1, 'Zákazník jedna', 111)
    go()
    ok(pg.locator(f'{f} [name=company]').count() == 0 and pg.locator(f'{f} .acc-sum').count() == 0, 's jednou firmou se na nic navíc neptá')
    d = get()
    ok(d.suggested_filename == f"podklady-{d.suggested_filename[9:30]}.zip" and 'Firma:' not in files(d.path())[0]['Čtěte.txt'], f'a název ZIPu je jen období ({d.suggested_filename})')

    F2 = firm('Beta & syn, s.r.o.')
    invoice(F2, 'Zákazník dva', 222)
    expense(F1, 'Výdaj první firmy'); expense(F2, 'Výdaj druhé firmy'); expense(None, 'Výdaj bez firmy')
    go()
    ok(pg.input_value(f'{f} [name=company]') == '' and 'Vyberte firmu' in pg.inner_text(f'{f} .acc-sum'), 's více firmami není předem vybraná žádná')
    sent = []
    pg.on('request', lambda r: '/api/invoices/export' in r.url and sent.append(r.url))
    pg.click(f'{f} button[type=submit]'); pg.wait_for_timeout(500)
    ok('Vyberte firmu' in pg.inner_text('#toast') and not sent and pg.is_enabled(f'{f} button[type=submit]'), 'bez výběru se nic nestáhne a aplikace řekne proč')

    pg.select_option(f'{f} [name=company]', F1)
    ok('Adam Salač' in pg.inner_text(f'{f} .acc-sum') and today()[:4] in pg.inner_text(f'{f} .acc-sum'), f"před stažením je vidět firma i období ({pg.inner_text(f + ' .acc-sum')})")
    d = get()
    ok(d.suggested_filename.endswith('-adam-salac.zip'), f'název ZIPu obsahuje firmu ({d.suggested_filename})')
    t, pdfs = files(d.path())
    ok('Zákazník jedna' in t['vystavene-faktury.csv'] and 'Zákazník dva' not in t['vystavene-faktury.csv'] and len(pdfs) == 1, 'faktury v CSV i PDF jsou jen té firmy')
    ok('Výdaj první' in t['vydaje.csv'] and 'Výdaj bez firmy' in t['vydaje.csv'] and 'Výdaj druhé' not in t['vydaje.csv'], 'výdaje té firmy a výdaje bez určené firmy')
    ok('Firma: Adam Salač' in t['Čtěte.txt'] and 'výdaje bez určené firmy: 1' in t['Čtěte.txt'] and 'jen jednou' in t['Čtěte.txt'], 'Čtěte.txt uvádí firmu a upozorní na výdaj bez firmy')

    # Během stahování přepneme firmu. Název i faktury musí odpovídat původní volbě.
    names = {F1: ('-adam-salac.zip', 'Zákazník jedna', 'Zákazník dva'), F2: ('-beta-syn-s-r-o.zip', 'Zákazník dva', 'Zákazník jedna')}
    for first, second in ((F1, F2), (F2, F1), (F1, '*')):
        go()
        pg.select_option(f'{f} [name=company]', first)

        def switch_company(route):
            pg.select_option(f'{f} [name=company]', second)
            route.continue_()

        pg.route('**/api/invoices/export?*', switch_company, times=1)
        d = get()
        end, has, hasnt = names[first]
        csv = files(d.path())[0]['vystavene-faktury.csv']
        ok(pg.input_value(f'{f} [name=company]') == second and d.suggested_filename.endswith(end) and has in csv and hasnt not in csv,
           f'při změně firmy během stahování zůstane v názvu i v CSV původní firma ({d.suggested_filename})')

    pg.select_option(f'{f} [name=company]', '*')
    ok('všechny firmy' in pg.inner_text(f'{f} .acc-sum'), 'všechny firmy jsou výslovná volba')
    if SHOTS:
        pg.locator(f).screenshot(path=f'{SHOTS}/qa6-export.png')
    d = get()
    t, pdfs = files(d.path())
    ok(d.suggested_filename.endswith('-vsechny-firmy.zip') and len(pdfs) == 2 and 'Více firem dohromady' in t['Čtěte.txt'] and 'bez určené firmy' not in t['Čtěte.txt'], 'ZIP za všechny firmy má obě faktury a jasný název')

    pg.select_option('[data-co=inv]', F2); pg.wait_for_timeout(700)
    ok(pg.input_value(f'{f} [name=company]') == F2 and 'Beta' in pg.inner_text(f'{f} .acc-sum'), 'filtr faktur předvyplní stejnou firmu i v podkladech')
    go('vydaje')
    pg.select_option(f'{f} [name=company]', F2)
    ok(get().suggested_filename.endswith('-beta-syn-s-r-o.zip'), 'stejně to funguje i v záložce Výdaje')
    pg.set_viewport_size({'width': 390, 'height': 800}); go()
    ok(pg.evaluate('document.documentElement.scrollWidth') <= 390, 'na telefonu se formulář vejde')
    ok(not errors, f'v prohlížeči žádná chyba {errors}')
    br.close()

print('\n' + ('VŠE OK' if not FAILS else f'NEPROŠLO {len(FAILS)}: ' + '; '.join(FAILS)))
sys.exit(1 if FAILS else 0)
