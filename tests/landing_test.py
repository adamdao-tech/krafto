"""Úvodní stránka: ukázka nabídky podle oboru (public/demo.js) a ceník. Potřebuje Playwright."""
import re, sys
from helpers import B, FAILS, ok
from playwright.sync_api import sync_playwright

num = lambda s: int(re.sub(r'\D', '', s))
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, scheme in ((1280, 'light'), (768, 'dark'), (390, 'dark')):
        errs, api = [], []
        pg = b.new_context(viewport={'width': w, 'height': 900}, color_scheme=scheme).new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if 'Content Security' in m.text else None)
        pg.on('request', lambda r: api.append(r.url) if '/api/' in r.url and not r.url.endswith(('/api/plans', '/api/me')) else None)
        pg.goto(B + '/')
        pg.locator('#demoTrades button').first.wait_for()
        n = pg.locator('#demoTrades button').count()
        ok(n == 14, f'{w} px: 14 oborů')
        bad = []
        for i in range(n):
            pg.locator('#demoTrades button').nth(i).click()
            for end in ('Home', 'End'):
                pg.focus('#demoSize')
                pg.keyboard.press(end)
                rows = [num(t.split('Kč')[0]) for t in pg.locator('#demoRows b').all_inner_texts()]
                txt = pg.inner_text('#ukazka')
                if num(pg.inner_text('#demoSum')) != sum(rows) or not sum(rows) or 'NaN' in txt or 'undefined' in txt or not pg.locator('#demoPlan > *').count():
                    bad.append((pg.inner_text('#demoTitle'), end))
                if pg.evaluate('document.documentElement.scrollWidth > innerWidth'):
                    bad.append((pg.inner_text('#demoTitle'), 'přetéká'))
        ok(not bad, f'{w} px: součty sedí a nic nepřetéká ({bad})')
        pg.locator('#demoTrades button').first.click()
        pg.fill('#demoRows input >> nth=0', '1 000,50')
        q = num(pg.locator('#demoRows .demo-row').first.locator('span').nth(1).inner_text())
        ok(num(pg.locator('#demoRows b').first.inner_text()) == round(q * 1000.5), f'{w} px: přepsaná cena se počítá')
        pg.fill('#demoRows input >> nth=0', '<b>x')
        ok(num(pg.locator('#demoRows b').first.inner_text()) == 0, f'{w} px: nesmysl se bere jako 0')
        pg.wait_for_timeout(300)
        shown = lambda: {c.get_attribute('data-plan'): num(c.locator('.price').inner_text()) for c in pg.locator('.plan[data-plan]').all()}
        ok(shown() == {'start': 249, 'profi': 449, 'tym': 849}, f'{w} px: měsíční ceny')
        ok('150 dotazů na AI měsíčně' in pg.inner_text('[data-plan=profi]') and '100 za 149' in pg.inner_text('[data-plan=profi]').replace('\u00a0', ' '), f'{w} px: limity z /api/plans')
        pg.evaluate("document.querySelectorAll('img[loading]').forEach((i) => { i.loading = 'eager'; })")
        pg.wait_for_timeout(500)
        ok(pg.locator('#po-odeslani img').count() == 4 and pg.evaluate("[...document.images].every((i) => i.complete && i.naturalWidth > 0)"), f'{w} px: všechny obrázky se načtou')
        ok(pg.locator('.trades svg').count() == 6, f'{w} px: ikony řemesel')
        can = pg.locator('#proc .can li b').all_inner_texts()
        ok(len(can) == 6 and {'Výdaje a účtenky', 'Podklady pro účetní', 'Faktury a zálohy'} <= set(can), f'{w} px: úvodní stránka říká, co Krafto umí kromě nabídek')
        pg.click('.period [data-period="12"]')
        ok(shown() == {'start': 199, 'profi': 358, 'tym': 679} and '4 290' in pg.inner_text('[data-plan=profi] .total').replace('\u00a0', ' '), f'{w} px: roční ceny')
        ok(not pg.evaluate('document.documentElement.scrollWidth > innerWidth'), f'{w} px: ceník nepřetéká')
        if w == 1280:
            pg.set_viewport_size({'width': 1366, 'height': 650})
            pg.evaluate("document.querySelector('#cenik').scrollIntoView()")
            pg.wait_for_timeout(200)
            ok(pg.evaluate("[...document.querySelectorAll('.plan .btn')].every((b) => b.getBoundingClientRect().bottom <= innerHeight)"), 'na notebooku 1366 × 650 jsou vidět ceny i tlačítka všech karet')
        ok(not errs and not api, f'{w} px: bez chyb a bez volání API ({errs} {api})')
        if len(sys.argv) > 1:
            pg.reload(); pg.locator('#demoTrades button').nth(8 if w == 768 else 0).click()
            pg.locator('#ukazka').screenshot(path=f'/tmp/l{w}.png')
            pg.evaluate('scrollTo(0,0)'); pg.screenshot(path=f'/tmp/t{w}.png')
    for w in (320, 390, 1280):
        for path, need in (('podminky', 'Zrušení a vrácení peněz'), ('soukromi', 'Údaje vašich zákazníků'), ('', 'Kolik Krafto stojí'), ('status', 'Stav služby'), ('novinky', 'Co je nového')):
            pg = b.new_page(viewport={'width': w, 'height': 900})
            r = pg.goto(f'{B}/{path}')
            foot = pg.inner_text('.site-foot')
            ok(r.status == 200 and need in pg.inner_text('main'), f'{w} px: /{path} se zobrazí')
            ok('Adam Salač, IČO 30410827' in foot and 'Obchodní podmínky' in foot and 'Ochrana osobních údajů' in foot, f'{w} px: /{path} má v patičce provozovatele a odkazy')
            ok(not pg.evaluate('document.documentElement.scrollWidth > innerWidth'), f'{w} px: /{path} nepřetéká')
            if len(sys.argv) > 1: pg.screenshot(path=f'/tmp/sh/p{w}{path}.png', full_page=path in ('podminky', 'soukromi'))
            pg.close()
    pg = b.new_page()
    pg.goto(f'{B}/podminky')
    pg.goto(f'{B}/novinky')
    days = pg.eval_on_selector_all('.news time', 'x => x.map(t => t.dateTime)')
    ok(len(days) > 2 and days == sorted(days, reverse=True) and len(set(days)) == len(days), 'novinky jsou od nejnovější a žádné datum se neopakuje')
    ok('kolega' not in pg.inner_text('main').lower() and 'tým' not in pg.inner_text('main').lower(), 'novinky neslibují týmovou spolupráci, která ještě není na ostrém webu')
    pg.goto(f'{B}/podminky')
    links = sorted(set(pg.eval_on_selector_all('main a[href^="/"]', 'x => x.map(a => a.getAttribute("href"))')))
    for l in links:
        pg.goto(B + l)
        ok('#' not in l or pg.locator('#' + l.split('#')[1]).count() == 1, f'odkaz {l} vede na existující místo')
    for w in (320, 390, 1280):
        pg.set_viewport_size({'width': w, 'height': 900})
        for name, path in (('Obchodní podmínky', '/podminky'), ('Ochrana osobních údajů', '/soukromi'), ('Reklamace', '/podminky#reklamace')):
            pg.goto(B)
            pg.click(f'.site-foot a:text-is("{name}")')
            pg.wait_for_url(B + path)
            ok(pg.locator('main.legal').count() == 1, f'{w} px: klik v patičce na „{name}“ otevře {path}')
        pg.goto(f'{B}/app')
        with pg.expect_popup() as pop:
            pg.click('.app-foot a[href="/podminky"]')
        ok('/podminky' in pop.value.url, f'{w} px: podmínky jdou otevřít i z aplikace')
        pop.value.close()
    pg = b.new_page()
    pg.goto(f'{B}/app#/registrace')
    pg.wait_for_selector('.auth #regTrade')
    ok(pg.locator('.auth a[href="/podminky"]').count() == 1 and pg.locator('.auth a[href="/soukromi"]').count() == 1, 'registrace odkazuje na podmínky a ochranu údajů')
    pg.fill('.auth input[name=name]', 'Test'); pg.fill('.auth input[name=email]', 'bez-souhlasu@x.cz'); pg.fill('.auth input[name=password]', 'Tajne-heslo-123')
    pg.click('.auth button[type=submit]')
    pg.wait_for_selector('#authErr:not(:empty)')
    ok('obchodními podmínkami' in pg.inner_text('#authErr'), 'bez potvrzení podmínek se účet nezaloží')
    ext = []
    pg.on('request', lambda r: ext.append(r.url) if not r.url.startswith((B, 'data:', 'blob:')) else None)
    for path in ('', 'app', 'podminky'):
        pg.goto(f'{B}/{path}'); pg.wait_for_timeout(800)
    ok(not ext, f'web nevolá cizí servery ({ext[:2]})')
    ok(pg.evaluate("document.fonts.check('700 20px Archivo', 'Řč') && [...document.fonts].some((f) => f.status === 'loaded')"), 'písmo se načte od nás i s českými znaky')
    b.close()
print(f'\n{len(FAILS)} chyb')
sys.exit(1 if FAILS else 0)
