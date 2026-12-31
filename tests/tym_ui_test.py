#!/usr/bin/env python3
"""Tým v prohlížeči: pozvání, přijetí, co vidí majitel a co kolega, dva lidé na jedné nabídce, konec tarifu. SHOTS=<složka> uloží snímky."""
import os, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, mail_links, ok, sql, today
from tym_helpers import LINK, PW, e, plan, register, team

SHOTS = os.environ.get('SHOTS')
boss = register('adam')
sql(f"UPDATE users SET email_verified = 1, name = 'Adam Majitel' WHERE id = '{boss.uid}'")
sql(f"UPDATE tenants SET name = 'Ploty Majitel' WHERE id = '{boss.tid}'")
boss.put(f'{B}/api/settings', json={'markupMaterial': 20, 'tradeKey': 'ploty'})
fa = boss.post(f'{B}/api/companies', json={'name': 'Ploty Majitel s.r.o.', 'ico': '27074358', 'is_default': True}).json()['id']
boss.post(f'{B}/api/items', json={'name': 'Pletivo', 'price': 100, 'kind': 'material', 'unit': 'm'})
boss.post(f'{B}/api/items/bulk', json={'items': [{'name': 'Sloupek', 'price': 200, 'kind': 'material'}], 'source': 'dodavatel.pdf'})
q = boss.post(f'{B}/api/quotes').json()['id']
boss.put(f'{B}/api/quotes/{q}', json={'company_id': fa, 'title': 'Plot u lesa', 'customer_name': 'Karel Zákazník', 'status': 'koncept', 'vat_payer': 1, 'lines': [{'name': 'Pletivo', 'kind': 'material', 'unit': 'm', 'qty': 10, 'unit_price': 120}]})

with sync_playwright() as p:
    br = p.chromium.launch()

    def page(c=None, w=1100, h=900, ip='10.64.0.1'):
        cx = br.new_context(viewport={'width': w, 'height': h}, extra_http_headers={'cf-connecting-ip': ip}, locale='cs-CZ', service_workers='block')
        if c:
            cx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in c.cookies])
        pg = cx.new_page()
        pg.errors = []
        pg.on('pageerror', lambda x: pg.errors.append(str(x)))
        pg.on('dialog', lambda d: d.accept())
        return pg

    def go(pg, h, wait='h1'):
        pg.goto(f'{B}/app#/{h}')
        pg.reload()
        pg.wait_for_selector(wait)
        pg.wait_for_timeout(400)

    def shot(pg, n):
        if SHOTS:
            pg.screenshot(path=f'{SHOTS}/tym-{n}.png', full_page=True)

    a = page(boss)
    go(a, 'nabidky')
    ok(a.locator('#teamTab').is_hidden(), 've zkušební verzi záložka Tým není')
    ok('Autor' not in a.inner_text('main'), 'kdo pracuje sám, jména u nabídek nevidí')
    plan(boss, 'tym')
    boss.post(f'{B}/api/companies', json={'name': 'Adam Majitel, OSVČ'})
    go(a, 'tym')
    ok(a.locator('#teamTab').is_visible() and a.inner_text('h1') == 'Tým' and 'Obsazeno 1 z 5 míst' in a.inner_text('main'), 'v tarifu Tým je v menu vlastní sekce')
    shot(a, '1-prazdny')
    a.click('text=Pozvat kolegu')
    a.fill('[name=email]', e('petr'))
    ok('uvidí vaše nákupní ceny a přirážky' in a.inner_text('#teamForm'), 'před pozváním je upozornění na nákupní ceny')
    a.click('text=Poslat pozvánku')
    a.wait_for_timeout(700)
    ok('nákupní ceny' in a.inner_text('#teamErr'), 'bez potvrzení pozvánka neodejde')
    a.check('[name=costs_ok]')
    a.click('text=Poslat pozvánku'); a.wait_for_timeout(700)
    ok('aspoň jednu firmu' in a.inner_text('#teamErr'), 'bez vybrané firmy taky ne')
    a.locator('[name=company]').first.check()
    shot(a, '2-pozvanka')
    t0 = time.time()
    a.click('text=Poslat pozvánku')
    a.wait_for_selector('text=Čekající pozvánky')
    ok('Obsazeno 2 z 5' in a.inner_text('main') and e('petr') in a.inner_text('main'), 'pozvánka je v seznamu čekajících')
    tok = mail_links(LINK, t0)[-1]

    # Přijetí na telefonu
    b = page(w=390, h=800, ip='10.64.0.2')
    b.goto(f'{B}/app#/pozvanka/{tok}')
    b.wait_for_selector('text=Pozvánka do týmu')
    ok('Adam Majitel' in b.inner_text('main') and 'Ploty Majitel' in b.inner_text('main') and b.input_value('[name=email]') == e('petr'), 'pozvaný vidí, kdo a kam ho zve')
    shot(b, '3-prijeti-mobil')
    b.fill('[name=name]', 'Petr Novák'); b.fill('[name=password]', PW)
    b.click('text=Přijmout a pokračovat')
    b.wait_for_selector('h1:has-text("Nabídky")')
    b.wait_for_timeout(600)
    ok(tok not in b.url and b.evaluate('location.hash') == '#/nabidky', 'použitý odkaz nezůstane v adrese')
    tabs = [x.inner_text().strip() for x in b.locator('#tabs a:visible').all()]
    ok(tabs == ['Nabídky', 'Ceník', 'Nastavení', 'Postup'], f'kolega má v menu jen svoje části {tabs}')
    ok('Plot u lesa' in b.inner_text('main') or 'Karel Zákazník' in b.inner_text('main'), 'vidí nabídky své firmy')
    ok('Tři kroky' not in b.inner_text('main') and 'předplatné' not in b.inner_text('main').lower(), 'průvodce majitele ani předplatné kolega nevidí')
    shot(b, '4-kolega-nabidky-mobil')

    k = page(w=1100, ip='10.64.0.3')
    k.goto(f'{B}/app#/prihlaseni')
    k.wait_for_selector('[name=email]')
    k.fill('[name=email]', e('petr')); k.fill('[name=password]', PW); k.click('button[type=submit]')
    k.wait_for_selector('h1:has-text("Nabídky")')
    for h in ('firmy', 'predplatne', 'tym'):
        k.goto(f'{B}/app#/{h}'); k.wait_for_timeout(500)
        ok(k.evaluate('location.hash') == '#/nabidky', f'adresa #/{h} kolegu vrátí na nabídky')
    go(k, 'nastaveni')
    x = k.inner_text('main')
    ok('Váš přístup' in x and 'Ploty Majitel s.r.o.' in x and 'OSVČ' not in x and 'Přirážka na' not in x and 'Stáhnout moje data' not in x and 'Dvoufázové ověření' in x, 'v Nastavení má jen svoje přihlášení a seznam firem')
    shot(k, '5-kolega-nastaveni')
    go(k, 'cenik/nahrane')
    ok('dodavatel.pdf' in k.inner_text('main') and k.locator('[data-act=delSource]').count() == 0, 'celý ceník smazat nemůže')
    go(k, 'cenik')
    ok('100' in k.inner_html('main') and k.locator('main a[href="#/nastaveni"]').count() == 0, 'ceník vidí i s nákupní cenou, bez odkazů do nastavení')
    shot(k, '6-kolega-cenik')
    for h in ('faktury', 'vydaje', 'podpora', 'cenik/sady'):
        go(k, h, 'main h1, main h2')
        ok('nepodařilo načíst' not in k.inner_text('main') and 'jen majitel' not in k.inner_text('main'), f'obrazovka {h} kolegovi funguje')
    k.goto(f'{B}/app#/vydaje'); k.wait_for_selector('[data-act=expNew]'); k.click('[data-act=expNew]')
    k.fill('[name=amount]', '50'); k.fill('[name=supplier]', 'Stavebniny'); k.click('text=Uložit výdaj'); k.wait_for_selector('.exp-list')
    ok('Stavebniny' in k.inner_text('.exp-list'), 'výdaj zapíše')

    # Jedna nabídka, dva lidé
    go(k, f'nabidka/{q}', 'h1.num')
    ok('Autor: Adam Majitel' in k.inner_text('#whoNote') and k.locator('[data-act=delQuote]').count() == 0, 'u nabídky je autor a cizí nabídku nejde smazat')
    ok('Doplní ho majitel účtu' in k.inner_html('main') and k.locator('[data-act=fixCompany]').count() == 0, 'chybějící DIČ odkáže na majitele, ne do firem')
    go(a, f'nabidka/{q}', 'h1.num')
    k.fill('[data-q=title]', 'Plot u lesa, úprava'); k.wait_for_timeout(1500)
    ok('Poslední úprava: Petr Novák' in k.inner_text('#whoNote'), 'po uložení je vidět poslední úprava')
    shot(k, '7-kolega-nabidka')
    a.fill('[data-q=customer_phone]', '777'); a.wait_for_timeout(1500)
    ok('někdo další z týmu: Petr Novák' in a.inner_text('#conflict'), 'druhý se dozví, kdo nabídku mezitím změnil')
    shot(a, '8-kolize')
    ok(a.evaluate("Math.abs(document.querySelector('.supplier select').getBoundingClientRect().left - document.querySelector('h1').getBoundingClientRect().left)") < 3, 'dodavatel je zarovnaný pod číslem nabídky')
    a.click('text=Načíst novější podobu'); a.wait_for_timeout(1000)
    ok(a.input_value('[data-q=title]') == 'Plot u lesa, úprava', 'načte novější podobu')
    go(a, 'nabidky')
    ok('autor Adam Majitel,' in a.inner_text('#quoteList'), 'v seznamu je u nabídky autor')

    # Majitel: přehled, změna firem, odebrání
    k.request.post(f'{B}/api/ai/intake', data={'text': 'plot'}, headers={'origin': B})
    go(a, 'tym')
    x = a.inner_text('main')
    ok('Petr Novák' in x and 'Kdo kolik používá AI' in x and 'přístup: Ploty Majitel s.r.o.' in x, 'majitel vidí člena, jeho firmy a spotřebu AI')
    shot(a, '9-tym')
    a.click('[data-act=teamAccess]'); a.wait_for_selector('.firms')
    ok(a.locator('[name=company]:checked').count() == 1, 'formulář ukazuje současný přístup')
    a.check('[data-allfirms]'); shot(a, '10-pristup'); a.click('.section >> text=Uložit'); a.wait_for_timeout(900)
    ok('přístup: všechny firmy' in a.inner_text('main'), 'přístup ke všem firmám uloží')
    m = page(boss, 390, 800, '10.64.0.4')
    go(m, 'tym')
    ok(m.evaluate('document.documentElement.scrollWidth') <= 390 and m.locator('#tabs a:visible').count() == 6, 'na telefonu se sekce i menu vejdou')
    shot(m, '11-tym-mobil')
    over = m.evaluate("[...document.querySelectorAll('#tabs a')].filter(x => x.offsetParent && x.scrollWidth > x.clientWidth + 1).map(x => x.textContent)")
    ok(not over, f'popisky v menu se nepřekrývají {over}')
    m.click('[data-act=teamInvite]'); shot(m, '12-pozvanka-mobil')

    # Konec tarifu na otevřené obrazovce kolegy
    sql(f"UPDATE tenants SET plan_until = '{today(-1)}' WHERE id = '{boss.tid}'")
    k.goto(f'{B}/app#/cenik'); k.wait_for_selector('text=Přístup je pozastavený')
    ok('Pletivo' not in k.inner_text('body') and k.locator('#bar').is_hidden(), 'po konci tarifu kolegovi zmizí data z obrazovky')
    shot(k, '13-pozastaveno')
    go(a, 'tym')
    ok('Účet teď nemá tarif Tým' in a.inner_text('main') and a.locator('[data-act=teamInvite]').count() == 0, 'majitel vidí, proč tým nefunguje')
    shot(a, '14-bez-tarifu')
    plan(boss, 'tym')
    k.click('text=Zkusit znovu'); k.wait_for_selector('#bar:not([hidden])')
    ok(True, 'po obnovení tarifu kolega pokračuje bez přihlašování')

    # Odebrání při otevřené aplikaci
    go(a, 'tym'); a.click('[data-act=teamRemove]'); a.wait_for_timeout(1000)
    ok('Petr Novák' not in a.locator('.people').first.inner_text() and 'už není v týmu' in a.inner_text('.ai-people'), 'odebraný zmizí ze seznamu, spotřeba AI zůstane')
    k.goto(f'{B}/app#/nabidky'); k.reload(); k.wait_for_selector('[name=password]')
    ok('Plot u lesa' not in k.inner_text('body'), 'odebraný skončí na přihlášení')
    # Účet bez firmy: nejdřív firma, pak rovnou zpátky k pozvánce
    nob = register('nova'); plan(nob, 'tym')
    sql(f"UPDATE users SET email_verified = 1 WHERE id = '{nob.uid}'")
    n = page(nob, ip='10.64.0.7')
    go(n, 'tym'); n.click('[data-act=teamInvite]')
    ok('zatím není žádná firma' in n.inner_text('#teamForm') and n.locator('[name=email]').count() == 0, 'bez firmy pozvat nejde a je napsané proč')
    shot(n, '16-bez-firmy')
    n.click('text=Přidat první firmu'); n.wait_for_selector('[data-form=company]')
    ok('Zpět na Tým' in n.inner_text('main'), 'z formuláře firmy vede cesta zpátky')
    n.fill('[name=name]', 'Alfa'); n.click('text=Uložit firmu'); n.wait_for_selector('#teamForm [name=email]')
    n.fill('#teamForm [name=email]', e('alfa')); n.check('[name=costs_ok]'); n.click('text=Poslat pozvánku'); n.wait_for_selector('text=Čekající pozvánky')
    i = team(nob)['invites'][0]
    ok(not i['all_companies'] and len(i['companies']) == 1 and 'přístup: Alfa' in n.inner_text('main'), 'po uložení se pokračuje pozvánkou a kolega dostane jen tu firmu, ne i budoucí')
    bad = page(ip='10.64.0.5'); bad.goto(f'{B}/app#/pozvanka/{tok}'); bad.wait_for_selector('text=Pozvánku nejde použít')
    shot(bad, '15-neplatna')
    go(a, 'predplatne', '.plan-cards')
    ok('5 lidí v týmu včetně vás' in a.inner_text('.plan-cards'), 'v Předplatném je počet lidí')
    l = page(ip='10.64.0.6'); l.goto(B + '/'); l.wait_for_timeout(800)
    ok('Až 5 lidí v týmu' in l.inner_text('[data-plan=tym]') and 'v týmu' not in l.inner_text('[data-plan=profi]'), 'ceník na úvodní stránce uvádí lidi jen u tarifu Tým')
    errs = [x for g in (a, b, k, m, n, bad, l) for x in g.errors]
    ok(not errs, f'v prohlížeči žádná chyba {errs}')
    br.close()

print('\n' + ('VŠE OK' if not FAILS else f'NEPROŠLO {len(FAILS)}: ' + '; '.join(FAILS)))
sys.exit(1 if FAILS else 0)
