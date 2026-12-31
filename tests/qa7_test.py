"""Nálezy QA7: soubory po odhlášení, vložení účtenky a snímku, potvrzení s fajfkou. Potřebuje Playwright."""
import io, os, re, sys, time
from PIL import Image
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql, today

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
A = client(f'10.67.{run % 250}.1')
ok(A.post(B + '/api/auth/register', json={'terms': True, 'email': f'qa7{run}@x.cz', 'password': 'Tajne-heslo-123', 'name': 'Petr Novák', 'companyName': 'Obklady Novák', 'tradeKey': 'obklady'}).status_code == 201, 'registrace')
A.post(B + '/api/companies', json={'name': 'Obklady Novák', 'ico': '27074358', 'street': 'Lipová 1', 'city': 'Písek', 'zip': '39701', 'email': 'a@x.cz', 'phone': '601000000', 'bank_account': '19-2000145399/0800', 'is_default': True})
buf = io.BytesIO(); Image.new('RGB', (900, 1200), '#c66').save(buf, 'JPEG'); JPG = buf.getvalue()
PDF = b'%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'
q = A.post(B + '/api/quotes', json={}).json(); qid = q.get('id') or q['quote']['id']

print('--- 1. Soukromé soubory si prohlížeč neukládá')
up = A.post(f'{B}/api/quotes/{qid}/files', files={'file': ('foto.jpg', JPG, 'image/jpeg')}); fid = (up.json().get('file') or up.json())['id']
urls = [f'/api/files/{fid}', '/api/guide/img/cenik']
ok(all('no-store' in A.get(B + u).headers['cache-control'] for u in urls), 'fotka zakázky i snímek Postupu mají no-store')

with sync_playwright() as p:
    b = p.chromium.launch()
    def page(w=1280, scheme='light'):
        ctx = b.new_context(viewport={'width': w, 'height': 900}, locale='cs-CZ', color_scheme=scheme)
        ctx.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in A.cookies])
        pg = ctx.new_page(); pg.errs = []
        pg.on('pageerror', lambda e: pg.errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
        pg.on('console', lambda m: pg.errs.append(m.text) if 'Content Security' in m.text else None)
        return pg
    shot = lambda pg, n, **k: SHOTS and pg.screenshot(path=f'{SHOTS}/{n}.png', **k)

    print('--- 2. Účtenka u výdaje')
    for w, scheme in ((1280, 'light'), (390, 'dark')):
        pg = page(w, scheme); pg.goto(B + '/app#/vydaje'); pg.click('[data-act=expNew]'); pg.wait_for_selector('.file-pick')
        f = pg.locator('.file-pick input[type=file]')
        ok(pg.locator('.file-pick .drop').bounding_box()['height'] >= 80 and pg.evaluate("getComputedStyle(document.querySelector('.file-pick input')).opacity") == '0', f'{w} px: místo systémového tlačítka je plocha jako u ceníku')
        ok('Vyfoťte nebo vyberte účtenku' in pg.inner_text('.file-pick') and not pg.locator('.picked').is_visible(), f'{w} px: je jasné, co vložit')
        f.set_input_files({'name': 'uctenka-stavebniny-s-dlouhym-nazvem-aby-se-musel-zkratit-prosinec.jpg', 'mimeType': 'image/jpeg', 'buffer': JPG}); pg.wait_for_selector('.picked img')
        ok('uctenka-stavebniny' in pg.inner_text('.picked') and 'Vybrat jiný' in pg.inner_text('.drop-title'), f'{w} px: vybraná fotka je vidět s náhledem')
        ok(pg.evaluate('document.documentElement.scrollWidth') <= w, f'{w} px: nic nepřetéká')
        shot(pg, f'vydaj{w}')
        pg.click('[data-act=unpick]'); ok(not pg.locator('.picked').is_visible() and f.evaluate('i => i.files.length') == 0, f'{w} px: výběr jde odebrat')
        f.set_input_files({'name': 'tabulka.xlsx', 'mimeType': 'application/vnd.ms-excel', 'buffer': b'x'})
        ok('Vyberte fotku nebo PDF' in pg.inner_text('#toast') and f.evaluate('i => i.files.length') == 0 and pg.locator('#toast.ok').count() == 0, f'{w} px: jiný soubor aplikace nevezme a řekne proč')
        f.set_input_files({'name': f'doklad{w}.pdf', 'mimeType': 'application/pdf', 'buffer': PDF})
        pg.fill('[name=amount]', '150'); pg.fill('[name=supplier]', f'Stavebniny {w}'); pg.click('form[data-form=expense] button[type=submit]')
        pg.wait_for_selector('#toast.ok.show .fajfka'); shot(pg, f'toast{w}')
        ok('Výdaj uložený.' in pg.inner_text('#toast'), f'{w} px: uložení potvrdí fajfka')
        pg.wait_for_selector(f'.exp-list li:has-text("Stavebniny {w}") a'); ok(not pg.errs, f'{w} px: bez chyb {pg.errs}')
    ex = A.get(B + '/api/expenses').json()['expenses']
    ok(len(ex) == 2 and all(x['has_file'] for x in ex), 'účtenky se opravdu uložily')
    pg = page(); pg.goto(B + '/app#/vydaje'); pg.click('[data-act=expEdit]'); pg.wait_for_selector('.file-pick')
    ok('Nahradit účtenku' in pg.inner_text('.file-pick') and pg.locator('.file-pick p a').count() == 1, 'u uloženého výdaje jde účtenka otevřít i nahradit')

    print('--- 3. Snímek v Podpoře')
    pg.goto(B + '/app#/podpora/novy'); pg.wait_for_selector('.file-pick')
    pg.set_input_files('#tkFile', {'name': 'snimek.jpg', 'mimeType': 'image/jpeg', 'buffer': JPG}); pg.wait_for_selector('.picked img'); shot(pg, 'tiket')
    pg.fill('#tkSubject', 'Zkouška'); pg.fill('#tkBody', 'Popis'); pg.click('form[data-form=ticket] button[type=submit]'); pg.wait_for_selector('.tk-detail')
    ok(pg.locator('.tk-detail img').count() >= 1, 'snímek je v požadavku'); pg.wait_for_selector('#tkMsgFile', state='attached')

    print('--- 4. Potvrzení')
    pg.goto(f'{B}/app#/nabidka/{qid}'); pg.wait_for_selector('#editor')
    A.put(f'{B}/api/quotes/{qid}', json={**A.get(f'{B}/api/quotes/{qid}').json().get('quote', {}), 'title': 'Koupelna', 'customer_name': 'Jana Černá', 'lines': [{'name': 'Pokládka obkladu', 'qty': 10, 'unit': 'm2', 'unit_price': 650, 'kind': 'prace'}]})
    url = A.post(f'{B}/api/quotes/{qid}/share', json={'publish': True}).json().get('url', '')
    pub = b.new_context(viewport={'width': 390, 'height': 800}).new_page(); pub.goto(B + '/n/' + url.split('/n/')[1])
    pub.click('#potvrzeni button[type=submit]'); pub.wait_for_selector('.pub-box.ok .fajfka')
    ok('Nabídka je přijatá' in pub.inner_text('.pub-box.ok') and pub.locator('.ok-head .fajfka').bounding_box()['width'] == 36, 'zákazník po přijetí vidí fajfku'); pub.wait_for_timeout(700); SHOTS and pub.screenshot(path=f'{SHOTS}/prijato.png')

    ok(not re.search(r'\b0\d\. |\. 0\d\. ', pub.inner_text('main')), 'datum u zákazníka je bez nul, stejně jako v aplikaci')

    print('--- 4b. Malý telefon')
    m = page(320); m.goto(f'{B}/app#/nabidka/{qid}'); m.wait_for_selector('.docnav')
    hit = m.evaluate("(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), l = r('.wordmark img'); return [r('.bar .svc').right <= l.left, l.right <= r('.bar .help').left]; })()")
    ok(hit == [True, True], f'320 px: logo nezakrývá stav služby ani Podporu {hit}')
    m.locator('.docnav button', has_text='Cenová nabídka').click(); m.wait_for_selector('#shareUrl')
    m.get_by_role('button', name='Kopírovat').click(); m.wait_for_selector('#toast.show'); m.wait_for_timeout(300)
    t, d = m.locator('#toast').bounding_box(), m.locator('.bottomdock').bounding_box()
    ok(t['y'] + t['height'] <= d['y'] and t['width'] <= 320, f'320 px: hláška nezakrývá součet ({t["y"] + t["height"]:.0f} a {d["y"]:.0f})'); shot(m, 'maly')
    m.get_by_role('button', name='Odeslat e-mailem').first.click(); m.wait_for_selector('#sendDlg[open]')
    ok('na zakázku Koupelna' in m.input_value('#sendDlg [name=message]'), 'text e-mailu je česky správně')
    ins = m.evaluate("(() => { const b = document.querySelector('.verify-box .row').getBoundingClientRect(); return [...document.querySelectorAll('.verify-box .row button')].every((x) => x.getBoundingClientRect().left >= b.left - 1 && x.getBoundingClientRect().right <= b.right + 1); })()")
    ok(ins, '320 px: tlačítka pro ověření e-mailu nepřetékají z rámečku')

    print('--- 5. Po odhlášení se neotevře ani fotka, kterou už prohlížeč viděl')
    pg.goto(B + urls[0]); pg.goto(B + urls[1]); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('.logout'); pg.click('.logout'); pg.wait_for_selector('.auth')
    for u in urls:
        r = pg.goto(B + u); ok(r.status == 401, f'{u.split("/")[2]}: po odhlášení 401 ({r.status})')
    pg.go_back(); pg.go_back(); pg.wait_for_timeout(500)
    ok('/api/files/' not in pg.url or pg.locator('img').count() == 0, 'ani přes tlačítko Zpět')
print('CHYBY:', len(FAILS)); sys.exit(1 if FAILS else 0)
