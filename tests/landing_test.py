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
    b.close()
print(f'\n{len(FAILS)} chyb')
sys.exit(1 if FAILS else 0)
