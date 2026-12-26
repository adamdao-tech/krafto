"""Počítadla, přeplatek, položky mimo ceník, otázky AI a první spuštění. Potřebuje Playwright a maketu Claude API."""
import os, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'
A = client(f'10.62.{run % 250}.1')
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': f'ux{run}@x.cz', 'password': PW, 'name': 'Adam Zkouška', 'companyName': 'Ploty Adam', 'tradeKey': 'ploty'}).status_code == 201, 'registrace')
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ')
    ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
    pg = ctx.new_page(); errs, dialogs = [], []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    answer = {'ok': True}
    pg.on('dialog', lambda d: (dialogs.append(d.message), d.accept() if answer['ok'] else d.dismiss()))
    shot = lambda n, full=False: SHOTS and pg.screenshot(path=f'{SHOTS}/{n}.png', full_page=full)
    txt = lambda sel: flat(pg.inner_text(sel))
    saved = lambda: (pg.wait_for_timeout(150), pg.wait_for_selector('#saved:text-is("Uloženo")'))

    print('--- 1. První spuštění')
    pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('.setup')
    ok('Vítejte v Kraftu, Adam' in txt('.setup') and pg.locator('.setup-steps li').count() == 3, 'uvítání a tři kroky')
    ok('Číslo účtu' not in txt('.setup-steps'), 'bankovní účet není mezi povinnými kroky')
    shot('start')
    pg.fill('.setup-ico input', '123'); pg.click('.setup-ico button'); pg.wait_for_selector('#icoErr:not(:empty)')
    ok(pg.locator('.setup-ico').count() == 1, 'špatné IČO řekne chybu a nic nezaloží')
    pg.click('.setup-ico a'); pg.wait_for_selector('form[data-form=company]')
    ok(pg.input_value('[name=name]') == 'Ploty Adam' and pg.input_value('[name=email]') == f'ux{run}@x.cz', 'údaje z registrace se nepíšou podruhé')
    pg.click('form[data-form=company] button[type=submit]')
    pg.wait_for_url('**#/cenik*')
    A.post(B + '/api/items', json={'name': 'Panel 3D', 'unit': 'ks', 'price': 820, 'kind': 'material', 'markup': 10})
    pg.goto(B + '/app#/nabidky'); pg.reload(); pg.wait_for_selector('.setup')
    ok('zbývají 3 nabídky a 15 dotazů' in txt('#planNote'), 'na začátku 3 nabídky a 15 dotazů')

    print('--- 2. Otázky AI a počítadla')
    pg.click('.setup [data-act=newQuote]'); pg.wait_for_selector('[data-intake=text]')
    heads = pg.eval_on_selector_all('#editor .section h2', 'x => x.map(h => h.textContent)')
    ok(heads.index('Rychlé zadání') < heads.index('Položky') < heads.index('Zákazník') < heads.index('Nabídka'), f'pořadí v editoru: {heads}')
    ok('zbývá 15 dotazů' in txt('#intake .ai-left'), 'před návrhem je vidět spotřeba')
    pg.fill('[data-intake=text]', 'otazky-ploty zelený plot s brankou'); pg.click('[data-act=runIntake]')
    pg.wait_for_selector('.ask'); pg.wait_for_selector('.ai-left:has-text("14 dotazů")')
    ok(True, 'počítadlo se změní bez obnovení stránky')
    ok(pg.locator('.ask input').count() == 2 and pg.locator('.ask select').count() == 2, 'otázky jako číslo, ano/ne, výběr a text')
    shot('otazky', True)
    pg.click('[data-act=reIntake]'); pg.wait_for_timeout(300)
    ok(pg.locator('.ask').count() == 1 and 'zbývá 14' in txt('.ask .ai-left'), 'bez odpovědi se dotaz neutratí')
    pg.fill('[data-ans="0"]', '32'); pg.select_option('[data-ans="1"]', 'Ano'); pg.click('[data-act=reIntake]')
    pg.wait_for_selector('.ask', state='detached')
    ok('32 ks' in txt('.proposal') and '28 864 Kč' in txt('.proposal') and pg.input_value('[data-intake=text]').startswith('otazky-ploty'), 'množství se dopočítá z odpovědi, popis zůstane')

    print('--- Kratší editor')
    prim = lambda: [flat(x) for x in pg.locator('#editor button.primary:visible, #editor .btn.primary:visible').all_inner_texts()]
    ok(prim() == ['Přidat vybrané do nabídky'], f'zvýrazněné je jen přidání návrhu ({prim()})')
    ok(pg.locator('[data-q=note]').is_hidden() and pg.locator('[data-q=customer_ico]').is_hidden() and pg.locator('[data-q=customer_email]').is_visible(), 'méně časté údaje jsou sbalené')
    ok('Ploty Adam' in txt('summary:has-text("Dodavatel")') and 'neplátce DPH' in txt('summary:has-text("Dodavatel")') and '70 % předem' in txt('summary:has-text("Podmínky")'), 'sbalené části ukazují, co v nich je')
    print('--- 3. Položky mimo ceník')
    ok(pg.input_value('[data-pf=kind][data-i="1"]') == 'material', 'příchytka je navržená jako materiál')
    ok(pg.input_value('[data-pf=kind][data-i="2"]') == '', 'nejistý druh aplikace nehádá')
    pg.click('[data-act=applyIntake]')
    ok(pg.locator('.proposal').count() == 1, 'bez druhu položku nepřidá')
    pg.select_option('[data-pf=kind][data-i="2"]', 'prace')
    pg.fill('[data-pf=unit_price][data-i="1"]', '12,50'); pg.check('[data-pf=save][data-i="1"]')
    shot('mimo-cenik')
    pg.click('[data-act=applyIntake]'); pg.wait_for_selector('.proposal', state='detached'); saved()
    items = A.get(B + '/api/items').json()['items']
    it = next((i for i in items if i['name'].startswith('Příchytka')), {})
    ok(it.get('price') == 12.5 and it.get('kind') == 'material' and it.get('final_price') == 12.5, 'položka je i v ceníku se stejnou cenou')
    qid = pg.url.split('/nabidka/')[1]
    q = A.get(B + f'/api/quotes/{qid}').json()['quote']
    ok(q['total'] == 29351.5 and len(q['lines']) == 3, f"nabídka za {q['total']}")
    ok(prim() == ['Odeslat zákazníkovi'], f'po přidání položek je další krok odeslání ({prim()})')
    pg.click('summary:has-text("Adresa a IČO")'); pg.fill('[data-q=customer_address]', 'Lipová 5'); saved(); ok('Lipová 5' in flat(pg.locator('[data-fold=cust]').text_content()), 'souhrn se mění při psaní')
    pg.click('[data-act=sendNow]'); pg.wait_for_selector('#sendDlg[open]'); ok(True, 'odeslání jde rovnou z editoru'); pg.locator('#sendDlg').evaluate('d => d.close()')
    pg.click('[data-act=runIntake]'); pg.wait_for_selector('.proposal')
    ok('už v nabídce je' in txt('.proposal') and not pg.is_checked('[data-prop="0"]'), 'opakovaný návrh pozná, co už v nabídce je')
    pg.click('[data-act=clearIntake]')

    print('--- 4. Cena 0 Kč')
    ok('1 položka nemá cenu' in txt('#zeroNote'), 'chybějící cena je označená')
    answer['ok'] = False
    pg.click('[data-view=quote]'); pg.click('[data-act=share]'); pg.wait_for_timeout(300)
    ok(any('Neznámá věc' in d for d in dialogs) and pg.locator('#shareUrl').count() == 0, 'sdílení se nejdřív zeptá')
    answer['ok'] = True
    pg.click('[data-view=edit]'); pg.click('[data-act=freeLine]'); saved()
    ok(pg.locator('#zeroNote').count() == 0 and A.get(B + f'/api/quotes/{qid}').json()['quote']['lines'][2]['free'] == 1, 'položka potvrzená jako zdarma už neupozorňuje')
    dialogs.clear(); pg.click('[data-view=quote]'); pg.click('[data-act=share]'); pg.wait_for_selector('#shareUrl')
    ok(not dialogs, 'a sdílení se neptá')

    print('--- 5. Přeplatek')
    pg.click('[data-view=invoice]'); pg.fill('#depAmount', '30 000')
    ok('o 648,50 Kč víc' in txt('#depOver') and 'Přeplatek: 648,50 Kč' in txt('.paper') and 'QR platba' not in txt('.paper'), 'přeplatek je vidět a QR kód na nulu nevznikne')
    shot('preplatek')
    ok(A.post(B + f'/api/quotes/{qid}/invoice', json={'deposit': {'amount': 30000, 'method': 'prevod', 'paid_on': q.get('x') or time.strftime('%Y-%m-%d')}}).status_code == 400, 'server fakturu s přeplatkem nevystaví')
    pg.fill('#depAmount', '20 000'); ok(pg.inner_text('#depOver') == '', 'po opravě upozornění zmizí')

    print('--- 6. Víc oken a skrytí průvodce')
    pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#planNote')
    ok('2 nabídky a 12 dotazů' in txt('#planNote'), f"seznam má aktuální stav: {txt('#planNote')}")
    A.post(B + '/api/quotes')
    pg.goto(B + '/app#/firmy'); pg.wait_for_selector('h1:text-is("Firmy")'); pg.goto(B + '/app#/nabidky')
    pg.wait_for_selector('#planNote:has-text("1 nabídka")')
    ok(True, 'nabídka založená v jiném okně se promítne bez obnovení')
    pg.click('[data-act=hideSetup]'); ok(pg.locator('.setup').count() == 0, 'průvodce jde skrýt')
    pg.goto(B + '/app#/nastaveni'); pg.click('[data-act=showSetup]'); pg.wait_for_selector('.setup'); ok(True, 'a v Nastavení znovu zapnout')

    print('--- 7. Druhé kolo testera: ruční cena, otázky')
    pg.click('[data-act=newQuote]'); pg.wait_for_selector('[data-intake=text]')
    propose = lambda t: (pg.fill('[data-intake=text]', t), pg.click('[data-act=runIntake]'))
    again = lambda v, name: (pg.select_option('[data-ans="0"]', v), pg.click('[data-act=reIntake]'), pg.wait_for_selector(f'.prop-line:has-text("{name}")'), pg.wait_for_selector('[data-act=reIntake]:not([disabled])'))
    price = lambda i: pg.input_value(f'[data-pf=unit_price][data-i="{i}"]')
    propose('chodba-dlazba 5 m'); pg.wait_for_selector('.ask')
    ok('nepodařilo' not in txt('.proposal') and 'jakmile doplníte' in txt('.ask'), 'formulář s otázkou současně nehlásí neúspěch')
    shot('jen-otazka')
    propose('elektro-kancelar'); pg.wait_for_selector('.prop-line')
    opts = [flat(o) for o in pg.locator('[data-ans="0"] option').all_inner_texts()]
    ok(opts == ['Nevím', 'Všechny samostatně', 'Některé ve vícenásobných rámečcích'], f'Nevím je ve výběru jednou ({opts})')
    pg.fill('[data-pf=unit_price][data-i="0"]', '123,50'); pg.check('[data-pf=save][data-i="0"]')
    pg.fill('[data-pf=unit_price][data-i="2"]', '890,50'); pg.fill('[data-pf=unit_price][data-i="3"]', '40'); pg.uncheck('[data-prop="1"]')
    again('Všechny samostatně', 'Vypínač bílý řazení 1')
    ok(price(0) == '123,5' and pg.is_checked('[data-pf=save][data-i="0"]'), f'stejná položka: cena i uložení do ceníku zůstanou ({price(0)})')
    ok(not pg.is_checked('[data-prop="1"]') and price(1) == '', 'odškrtnutá položka zůstane odškrtnutá a cizí cenu nedostane')
    ok('Krabice pod omítku (40 Kč za ks)' in txt('#dropped'), 'položka s cenou, která z návrhu vypadla, se připomene')
    again('Některé ve vícenásobných rámečcích', 'včetně rámečku')
    ok(price(2) == '' and pg.locator('.prop-line:has-text("přijímač do zásuvky") [data-act=usePrev]').inner_text().replace('\u00a0', ' ') == 'Použít 890,50 Kč', 'původní cena se nabídne i u mnohem delšího názvu')
    ok(price(0) == '' and '„Vypínač bílý řazení 1“ jste předtím zadali 123,50 Kč' in txt('.prop-line:has-text("rámečku") .prop-prev'), 'přejmenovaná položka: ukáže původní cenu a sama ji nepoužije')
    ok(pg.locator('.prop-line:has-text("Montáž") .prop-prev').count() == 0, 'cena se nenabízí u montáže')
    shot('puvodni-cena')
    again('Některé ve vícenásobných rámečcích', 'včetně rámečku')
    ok(pg.locator('.prop-prev').count() == 2, 'nabídka původní ceny vydrží i další dopočet')
    pg.click('[data-act=usePrev][data-i="0"]'); pg.click('[data-act=usePrev][data-i="2"]'); ok(price(2) == '890,5', 'převezme se u každé položky zvlášť'); pg.uncheck('[data-prop="2"]')
    ok(price(0) == '123,5' and pg.is_checked('[data-pf=save][data-i="0"]') and pg.locator('.prop-prev').count() == 0, 'jedním kliknutím se cena i uložení převezmou')
    pg.click('[data-act=applyIntake]'); pg.wait_for_selector('.proposal', state='detached'); saved()
    q2 = A.get(B + f"/api/quotes/{pg.url.split('/nabidka/')[1]}").json()['quote']
    it = [i for i in A.get(B + '/api/items').json()['items'] if i['name'].startswith('Vypínač')]
    ok([(l['name'], l['unit_price']) for l in q2['lines']] == [('Vypínač bílý řazení 1 včetně rámečku', 123.5)] and len(it) == 1 and it[0]['final_price'] == 123.5, 'v nabídce i v ceníku je 123,50 Kč')

    print('--- Věta o QR kódu a jedno upozornění')
    qx = pg.url.split('/nabidka/')[1]
    pg.click('[data-view=quote]'); pg.wait_for_selector('#docview .paper')
    ok(pg.locator('#docview .plan-note').count() == 1 and 'bez QR platby' in txt('#docNotes'), 'upozornění u nabídky jsou v jednom rámečku')
    ok([flat(x) for x in pg.locator('#docview .primary:visible').all_inner_texts()] == ['Odeslat e-mailem'], 'v náhledu je zvýrazněné odeslání')
    shot('nahled', True)
    ok(A.post(B + f'/api/quotes/{qx}/invoice', json={}).status_code in (200, 201), 'faktura bez účtu firmy')
    def inv_text():
        pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#planNote'); pg.goto(B + f'/app#/nabidka/{qx}')
        pg.click('[data-view=invoice]'); pg.click('#docview [data-act=sendDialog]'); pg.wait_for_selector('#sendDlg[open]')
        v = pg.input_value('#sendDlg [name=message]'); pg.locator('#sendDlg').evaluate('d => d.close()'); return v
    v = inv_text(); ok('QR' not in v and 'Splatnost je' in v, 'bez účtu e-mail QR platbu neslibuje')
    co = A.get(B + '/api/companies').json()['companies'][0]
    A.put(B + f"/api/companies/{co['id']}", json={**co, 'bank_account': '2102075758/2010'})
    ok('platit můžete i QR kódem' in inv_text() and pg.locator('.paper .qr svg').count() == 1, 's účtem ho nabídne a na faktuře opravdu je')

    print('--- 8. Mobil')
    pg.set_viewport_size({'width': 390, 'height': 844})
    pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#planNote'); pg.goto(B + f'/app#/nabidka/{qid}'); pg.click('[data-view=edit]'); pg.wait_for_selector('#intakeBox')
    ok(pg.locator('#intakeBox[open]').count() == 0 and pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'hotová nabídka má Rychlé zadání sbalené')
    pg.evaluate("document.querySelectorAll('#editor details').forEach((d) => { d.open = true; })"); pg.wait_for_selector('[data-intake=text]')
    ok(pg.locator('#editor [data-vat]:checked').count() == 1, 'volba DPH zůstane označená i po návratu z faktury')
    ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'editor se vejde na mobil'); shot('editor-mobil', True)
    small = pg.evaluate("[...document.querySelectorAll('#editor button, #editor select, #editor input:not([type=checkbox]):not([hidden]):not([type=radio])')].filter(e => e.offsetParent && !e.classList.contains('linkish') && e.getBoundingClientRect().height < 40).map(e => e.outerHTML.slice(0, 80))")
    ok(not small, f'ovládací prvky mají aspoň 40 px ({small[:3]})')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY POUŽITELNOSTI PROŠLY')
