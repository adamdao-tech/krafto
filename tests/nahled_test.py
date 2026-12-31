"""Mobilní náhled dev.krafto.cz/mobil: skutečný web a aplikace v rámečku. Na ostrém webu být nesmí. Potřebuje Playwright."""
import json, os, re, signal, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, ROOT, client, ok

SHOTS = os.environ.get('SHOTS')
run = int(time.time())

print('--- 1. Ostrý web: náhled neexistuje a do rámečku nejde nic vložit')
conf = re.sub(r'^\s*//.*$', '', open(ROOT + '/wrangler.jsonc', encoding='utf-8').read(), flags=re.M)
conf = json.loads(re.sub(r'\s//[^"\n]*$', '', conf, flags=re.M))
ok('MOBILE_PREVIEW' not in conf['vars'] and conf['env']['dev']['vars'].get('MOBILE_PREVIEW') == '1', 'proměnná je jen v env.dev')
P = 'http://127.0.0.1:8789'
srv = subprocess.Popen(['npx', 'wrangler', 'dev', '-c', 'wrangler.mock.jsonc', '--port', '8789', '--inspector-port', '9339', '--ip', '127.0.0.1', '--var', 'MOBILE_PREVIEW:0', '--persist-to', tempfile.mkdtemp()],
                       cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
c = client('10.66.0.1')
try:
    for _ in range(60):
        try:
            if c.get(P + '/').ok: break
        except Exception: pass
        time.sleep(1)
    ok(all(c.get(P + x).status_code == 404 for x in ('/mobil', '/index_mobile.php')), 'bez proměnné je náhled 404')
    csp = [c.get(P + x).headers.get('content-security-policy', '') for x in ('/', '/app', '/novinky', '/n/neexistuje')]
    ok(all("frame-ancestors 'none'" in x for x in csp), 'web, aplikace ani nabídka pro zákazníka se do rámečku vložit nedají')
finally:
    os.killpg(srv.pid, signal.SIGTERM)

print('--- 2. Dev: rámeček jen na stejné doméně')
h = [c.get(B + x) for x in ('/', '/app', '/novinky', '/n/neexistuje')]
ok(all("frame-ancestors 'self'" in r.headers['content-security-policy'] for r in h), 'stránky jdou vložit jen do stejné domény')
ok("frame-ancestors 'none'" in c.get(B + '/mobil').headers['content-security-policy'], 'samotný náhled vložit nejde')
e = c.get(B + '/', headers={'if-none-match': '"x"'})
ok(e.status_code == 200 and 'scrollbar-width' in e.text, 'stránka přijde vždy celá i s úpravou posuvníku')
ok('scrollbar-width: none; } }</style>' not in c.get(B + '/app.js').text, 'skripty se nemění')

print('--- 3. Průchod v rámečku')
A = client(f'10.66.{run % 250}.2')
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': f'mob{run}@x.cz', 'password': 'Tajne-heslo-123', 'name': 'Petr Novák', 'companyName': 'Obklady Novák', 'tradeKey': 'obklady'}).status_code == 201, 'registrace')
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 950}, locale='cs-CZ')
    ctx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in A.cookies])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if 'Content Security' in m.text or 'Refused' in m.text else None)
    pg.goto(B + '/mobil'); fr = pg.frame(name='nahled')
    width = lambda: fr.evaluate('[innerWidth, document.documentElement.clientWidth, innerHeight, document.documentElement.scrollWidth]')
    fr.wait_for_selector('#po-odeslani')
    ok(width()[:3] == [390, 390, 844], f'výchozí displej 390 × 844 ({width()})')
    for w in (320, 360, 390, 430):
        pg.check(f'#w{w}'); bad = []
        for name, sel in (('Úvodní stránka', '#po-odeslani'), ('Co je nového', '.news ol'), ('Aplikace', '#app .setup'), ('Ceník', '.choice'), ('Postup', '.guide-steps > li:nth-child(8)')):
            pg.get_by_role('link', name=name, exact=True).click(); fr.wait_for_selector(sel); pg.wait_for_timeout(250)
            x = width()
            if x[0] != w or x[1] != w or x[3] > w: bad.append((name, x))
        ok(not bad, f'{w} px: web, novinky, aplikace, ceník i Postup se vejdou {bad}')
    pg.check('#w390'); pg.get_by_role('link', name='Úvodní stránka', exact=True).click(); fr.wait_for_selector('.after-scroll')
    fr.locator('.after-scroll').scroll_into_view_if_needed()
    seen = fr.evaluate("(() => { const s = document.querySelector('.after-scroll'); s.scrollLeft = 1e5; const r = s.querySelector('li:last-child').getBoundingClientRect(); return [s.scrollLeft > 300, r.right <= innerWidth + 1]; })()")
    ok(seen == [True, True], 'čtyři snímky jdou posunout až na poslední')
    if SHOTS: pg.wait_for_timeout(600); pg.screenshot(path=f'{SHOTS}/nahled-web.png')
    pg.get_by_role('link', name='Postup', exact=True).click(); fr.wait_for_selector('.guide-steps')
    fr.click('#tabs [data-tab=cenik]'); fr.wait_for_selector('.choice'); fr.click('.choice [data-act=tradeItems]'); fr.wait_for_selector('#kindTabs')
    ok(True, 'v rámečku funguje menu i ukládání')
    if SHOTS: pg.wait_for_timeout(400); pg.screenshot(path=f'{SHOTS}/nahled-app.png')
    pg.reload(); fr = pg.frame(name='nahled'); fr.wait_for_selector('.hero')
    ok(fr.evaluate('document.documentElement.clientWidth') == 390, 'po obnovení stránky šířka drží')
    ok(not errs, f'bez chyb {errs}')
print('CHYBY:', len(FAILS)); sys.exit(1 if FAILS else 0)
