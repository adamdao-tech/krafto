"""Fotky z rychlého zadání (AI) se uloží k nabídce. Prohlížečový test, potřebuje Playwright (viz tests/README.md)."""
import io, struct, sys, time, zlib
from helpers import B, FAILS, ok, sql
from playwright.sync_api import sync_playwright

run = str(int(time.time()))


def png(rgb):
    raw = b''.join(b'\0' + bytes(rgb) * 40 for _ in range(30))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', 40, 30, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw)) + ch(b'IEND', b'')


files = [{'name': f'f{i}.png', 'mimeType': 'image/png', 'buffer': png(c)} for i, c in enumerate(((200, 30, 30), (30, 200, 30)))]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, extra_http_headers={'cf-connecting-ip': '10.77.0.1'})
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if 'Content Security' in m.text else None)
    pg.goto(B + '/app')
    call = lambda m, u, d=None: pg.evaluate("async ([m,u,d]) => { const r = await fetch(u, {method: m, headers: {'content-type': 'application/json'}, body: d ? JSON.stringify(d) : undefined}); return r.json(); }", [m, u, d])
    call('POST', '/api/auth/register', {'terms': True, 'email': f'fotky{run}@x.cz', 'password': 'Tajne-heslo-123'})
    ids = [(lambda q: (q.get('quote') or q)['id'])(call('POST', '/api/quotes', {'title': t})) for t in ('S fotkami', 'Bez fotek')]
    count = lambda i: len(call('GET', f'/api/quotes/{ids[i]}')['quote']['files'])

    def intake(i, keep):
        pg.goto('about:blank')
        pg.goto(B + '/app#/nabidka/' + ids[i])
        pg.wait_for_selector('#intakePhotos', state='attached')
        pg.fill('[data-intake=text]', 'plot 20 m')
        pg.set_input_files('#intakePhotos', files)
        pg.locator('#intake .thumb').nth(1).wait_for()
        pg.click('[data-act=runIntake]')
        pg.wait_for_selector('[data-keepphotos]', timeout=10000)
        ok(pg.is_checked('[data-keepphotos]'), 'uložení fotek je předem zaškrtnuté')
        if not keep:
            pg.uncheck('[data-keepphotos]')
        pg.click('[data-act=applyIntake]')
        pg.wait_for_timeout(1500)

    ok(count(0) == 0, 'před přidáním položek u nabídky žádná fotka není')
    intake(0, True)
    ok(count(0) == 2 and pg.locator('#files .thumb').count() == 2, f'obě fotky jsou uložené u nabídky a hned vidět ({count(0)})')
    ok(pg.evaluate("[...document.querySelectorAll('#files img')].every((i) => i.src.includes('/api/files/'))"), 'náhledy se čtou z účtu řemeslníka')
    pg.click('[data-act=runIntake]')
    pg.wait_for_selector('[data-act=applyIntake]')
    pg.click('[data-act=applyIntake]')
    pg.wait_for_timeout(1200)
    ok(count(0) == 2, 'druhý návrh se stejnými fotkami je neuloží podruhé')
    pg.screenshot(path='/tmp/fotky.png', full_page=True)
    intake(1, False)
    ok(count(1) == 0, 'po odškrtnutí se fotky neuloží')
    pg.set_input_files('#quotePhotos', files[:1])
    pg.locator('#files .thumb').first.wait_for()
    ok(count(1) == 1, 'ruční přidání fotky funguje dál')
    ok(not errs, f'bez chyb v prohlížeči ({errs})')
    b.close()

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY FOTEK PROŠLY')
