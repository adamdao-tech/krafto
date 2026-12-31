"""Postup jen pro přihlášené a prázdný ceník se dvěma cestami. Potřebuje Playwright."""
import os, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'


def reg(n, **kw):
    c = client(f'10.63.{run % 250}.{n}')
    r = c.post(B + '/api/auth/register', json={'terms': True, 'email': f'post{n}-{run}@x.cz', 'password': PW, 'name': 'Adam Zkouška', 'companyName': 'Ploty Adam', **kw})
    assert r.status_code == 201, r.text
    return c


A, C = reg(1, tradeKey='ploty'), reg(2)
print('--- 1. Bez přihlášení se nikdo nedostane k textům ani ke snímkům')
anon = client(f'10.63.{run % 250}.9')
steps = A.get(B + '/api/guide').json()['steps']
imgs = [n for s in steps for n, _ in s['images'] if not n.startswith('/')]
ok(len(steps) == 8 and len(imgs) == 10, f'přihlášený dostane kroky i snímky ({len(steps)}, {len(imgs)})')
ok(anon.get(B + '/api/guide').status_code == 401, 'texty bez přihlášení 401')
ok(all(anon.get(f'{B}/api/guide/img/{n}').status_code == 401 for n in imgs), 'snímky bez přihlášení 401')
rs = [A.get(f'{B}/api/guide/img/{n}') for n in imgs]
ok(all(r.status_code == 200 and r.headers['content-type'] == 'image/webp' and r.content[8:12] == b'WEBP' and 'private' in r.headers['cache-control'] for r in rs), 'přihlášený snímky vidí a sdílená cache je neukládá')
ok(all(A.get(f'{B}/api/guide/img/{n}').status_code == 404 for n in ('neni', '__proto__', 'constructor', '..%2Fworker.js')), 'cizí názvy souborů 404')
pub = anon.get(B + '/app.js').text + anon.get(B + '/').text + anon.get(B + '/novinky').text
ok(not [t for s in steps for t in s['text'] if t in pub], 'texty postupu nejsou ve veřejných souborech')
leak = [p for n in imgs for p in (f'/src/postup/{n}.webp', f'/postup/{n}.webp', f'/%70ostup/{n}.webp') if anon.get(B + p).content[8:12] == b'WEBP']
ok(not leak, f'snímky nejdou stáhnout přímou adresou ({leak})')

with sync_playwright() as p:
    b = p.chromium.launch()

    def page(c, w, scheme='light'):
        ctx = b.new_context(viewport={'width': w, 'height': 900}, locale='cs-CZ', color_scheme=scheme)
        if c: ctx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in c.cookies])
        pg = ctx.new_page(); pg.errs = []
        pg.on('pageerror', lambda e: pg.errs.append(str(e)))
        return pg
    shot = lambda pg, n: SHOTS and pg.screenshot(path=f'{SHOTS}/{n}.png', full_page=True)

    print('--- 2. Stránka Postup')
    pg = page(None, 1280); pg.goto(B + '/app#/postup'); pg.wait_for_selector('.auth')
    ok(pg.locator('.guide').count() == 0, 'bez přihlášení se ukáže přihlášení')
    for w, scheme in ((1280, 'light'), (1000, 'light'), (768, 'light'), (390, 'dark'), (360, 'light')):
        pg = page(A, w, scheme); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('.setup')
        tab = pg.locator('#tabs [data-tab=postup]')
        ok(tab.is_visible(), f'{w} px: záložka Postup je v menu')
        over = pg.evaluate("[...document.querySelectorAll('#tabs a')].filter(x => x.offsetParent && x.scrollWidth > x.clientWidth + 1).map(x => x.textContent)")
        hit = pg.evaluate("(() => { const r = [...document.querySelectorAll('#bar > *, #tabs a')].filter(x => x.offsetParent && x.id !== 'tabs' && x.getBoundingClientRect().width).map(x => x.getBoundingClientRect()); return r.some((a, i) => r.some((c, j) => j > i && a.left < c.right - 4 && c.left < a.right - 4 && a.top < c.bottom - 1 && c.top < a.bottom - 1)); })()")
        names = pg.locator('#tabs a:visible').all_inner_texts()
        ok(all(n.strip() for n in names) and len(names) == 6, f'{w} px: každá záložka má popisek ({names})')
        ok(not over and not hit, f'{w} px: menu se vejde a nic se nepřekrývá ({over})')
        tab.click(); pg.wait_for_selector('.guide-steps')
        ok(tab.get_attribute('aria-current') == 'page' and pg.locator('.guide-steps > li').count() == 8, f'{w} px: osm kroků')
        pg.evaluate("document.querySelectorAll('.guide img').forEach((i) => { i.loading = 'eager'; })")
        for _ in range(40):
            loaded = pg.evaluate("[...document.querySelectorAll('.guide img')].every((i) => i.complete && i.naturalWidth > 0)")
            if loaded: break
            pg.wait_for_timeout(250)
        ok(loaded and pg.evaluate('document.documentElement.scrollWidth') <= w, f'{w} px: stránka nepřetéká a všechny snímky se načetly')
        if w in (1280, 390): shot(pg, f'postup{w}')
        pg.click('.guide-nav a >> nth=6'); pg.wait_for_url('**#/postup/faktura'); pg.wait_for_timeout(400)
        ok(0 <= pg.locator('#postup-faktura').bounding_box()['y'] < 400, f'{w} px: obsah nahoře skočí na krok')
        ok(not pg.errs, f'{w} px: bez chyb {pg.errs}')

    print('--- 3. Prázdný ceník')
    for w in (1280, 390):
        pg = page(A, w); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('.setup')
        ok(pg.locator('.setup a[href="#/postup"]').count() == 1, f'{w} px: průvodce odkazuje na Postup')
        pg.locator('.setup-steps li').nth(1).get_by_text('Otevřít').click(); pg.wait_for_selector('.choice')
        ok('Položky' in pg.inner_text('.panel-tabs [aria-current]') and pg.locator('.choice [data-act=tradeItems]').is_visible() and pg.locator('.choice a[href="#/cenik/nahrane"]').is_visible(), f'{w} px: krok Ceník otevře Položky, kde je nahrání i vzorový ceník')
        shot(pg, f'cenik-prazdny{w}')
    pg.goto(B + '/app#/cenik'); pg.wait_for_selector('.choice')
    pg.click('.choice a[href="#/cenik/nahrane"]'); pg.wait_for_selector('#import form, #import input')
    ok('Nahrané' in pg.inner_text('.panel-tabs [aria-current]'), 'Nahrát ceník vede na nahrání')
    pg.goto(B + '/app#/cenik'); pg.wait_for_selector('.choice [data-act=tradeItems]'); pg.click('.choice [data-act=tradeItems]'); pg.wait_for_selector('#kindTabs')
    ok(len(A.get(B + '/api/items').json()['items']) > 3 and pg.locator('.choice').count() == 0, 'vzorové položky se vložily a jsou hned vidět')
    pg = page(C, 390); pg.goto(B + '/app#/cenik'); pg.wait_for_selector('.choice')
    ok(pg.locator('.choice a[href="#/nastaveni"]').is_visible() and pg.locator('[data-act=tradeItems]').count() == 0, 'bez oboru nabídne jeho výběr v Nastavení')

    seats = next(x for x in anon.get(B + '/api/plans').json()['plans'] if x['id'] == 'tym').get('seats', 1)
    if seats > 1:  # jen se zapnutou týmovou spoluprací
        print('--- 4. Majitel týmu')
        sql(f"UPDATE tenants SET plan = 'tym', plan_until = '2099-01-01' WHERE id = (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'post1-{run}@x.cz')")
        for w in (1280, 1000, 390):
            pg = page(A, w); pg.goto(B + '/app#/podpora'); pg.wait_for_selector('#tkList')
            ok(pg.locator('#tabs [data-tab=postup]').is_visible() == (w > 720), f'{w} px: záložka Postup {"je" if w > 720 else "není, menu by se nevešlo"}')
            ok(pg.locator('main a[href="#/postup"]').is_visible(), f'{w} px: na Postup vede i Podpora')
            ok(pg.evaluate('document.documentElement.scrollWidth') <= w, f'{w} px: nic nepřetéká')
print('CHYBY:', len(FAILS)); sys.exit(1 if FAILS else 0)
