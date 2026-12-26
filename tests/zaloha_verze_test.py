"""Záloha oddělená od textu podmínek, verze nabídky u zákazníka a referenční výpočet z externího testování.
Potřebuje Playwright a pdftotext."""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, client, ok, sql

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'
A, X = client(f'10.58.{run % 250}.1'), client(f'10.58.{run % 250}.2')
for n, c in (('a', A), ('x', X)):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': f'ver{n}{run}@x.cz', 'password': PW}).status_code == 201, f'registrace {n}')
sql("UPDATE tenants SET plan = 'tester'; UPDATE users SET email_verified = 1")
F = A.post(B + '/api/companies', json={'name': 'Ploty Novák', 'ico': '27082440', 'bank_account': '2102075758/2010', 'phone': '777 111 222'}).json()['id']
REF = [('Panel 3D zelený 2500 × 1530 mm', 'ks', 12, 902, 'material'), ('Sloupek zelený 60 × 40 × 2000 mm', 'ks', 13, 374, 'material'),
       ('Beton suchý 25 kg', 'pytel', 26, 95, 'beton'), ('Montáž 3D oplocení', 'm', 30, 420, 'prace'), ('Doprava na stavbu', 'km', 20, 18.5, 'doprava')]
L = lambda rows: [dict(name=n, unit=u, qty=q, unit_price=p, kind=k) for n, u, q, p, k in rows]
body = lambda **k: {'company_id': F, 'title': 'Plot 30 m', 'customer_name': 'Jana Malá', 'status': 'koncept', 'valid_until': '2099-12-31', 'payment_terms': '',
                    'lines': L([('Práce', 'ks', 1, 100000, 'prace')]), **k}
new = lambda: A.post(B + '/api/quotes').json()['id']
put = lambda i, c=A, **k: c.put(B + f'/api/quotes/{i}', json=body(**k))
get = lambda i: A.get(B + f'/api/quotes/{i}').json()['quote']
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())


def pdf(c, path):
    r = c.get(B + path)
    if r.status_code != 200:
        return f'HTTP {r.status_code}'
    open('/tmp/zv.pdf', 'wb').write(r.content)
    return flat(subprocess.run(['pdftotext', '-layout', '/tmp/zv.pdf', '-'], capture_output=True, text=True).stdout)


print('--- 1. Záloha podle nastavení, ne podle textu')
q = new()
g = get(q)
ok(g['deposit_type'] == 'percentage' and g['deposit_value'] == 70 and g['payment_terms'].startswith('Platba: 70 %'), 'nová nabídka má výchozí zálohu 70 % a k ní sedící text')
for label, t, v, text, want in [
    ('70 %', 'percentage', 70, 'cokoli', 'Záloha 70 %: 70 000 Kč'), ('30 %', 'percentage', 30, 'cokoli', 'Záloha 30 %: 30 000 Kč'),
    ('pevná 25 000', 'fixed', 25000, 'cokoli', 'Záloha: 25 000 Kč|Doplatek: 75 000 Kč'), ('100 %', 'percentage', 100, 'předem', 'Záloha 100 %: 100 000 Kč|Doplatek: 0 Kč'),
    ('doplatek první v textu', 'percentage', 70, 'Doplatek 30 % při předání díla, záloha 70 % předem.', 'Záloha 70 %: 70 000 Kč|Doplatek: 30 000 Kč'),
    ('obrácené pořadí', 'percentage', 70, 'Záloha 70 % předem, doplatek 30 % při předání díla.', 'Záloha 70 %: 70 000 Kč|Doplatek: 30 000 Kč'),
    ('v textu 21 % DPH', 'percentage', 70, 'Ceny včetně 21 % DPH.', 'Záloha 70 %: 70 000 Kč')]:
    r = put(q, deposit_type=t, deposit_value=v, payment_terms=text)
    ok(r.status_code == 200 and all(w in pdf(A, f'/api/quotes/{q}/pdf?doc=quote') for w in want.split('|')), f'{label}: {want}')
put(q, deposit_type='none', deposit_value=0, payment_terms='Záloha 70 % předem')
ok('Doplatek:' not in pdf(A, f'/api/quotes/{q}/pdf?doc=quote'), 'bez zálohy se nic nepočítá, ani když je procento v textu')
for v, t in (('120', 'percentage'), ('-5', 'percentage'), ('-100', 'fixed'), ('abc', 'fixed')):
    ok(put(q, deposit_type=t, deposit_value=v).status_code == 400, f'{t} {v} → chyba')
ok(put(q, deposit_type='percentage', deposit_value='12,5').status_code == 200 and get(q)['deposit_value'] == 12.5, 'česká desetinná čárka')
put(q, deposit_type='fixed', deposit_value=150000)
ok(pdf(A, f'/api/quotes/{q}/pdf?doc=quote') == 'HTTP 400' and A.post(B + f'/api/quotes/{q}/share').status_code == 400, 'pevná záloha vyšší než cena: nabídka nejde stáhnout ani sdílet')
r = put(q)
ok(get(q)['deposit_value'] == 150000, 'starší okno bez pole zálohy ji nesmaže')

print('--- 2. Referenční výpočet z testování')
q = new()
ok(put(q, lines=L(REF), deposit_type='percentage', deposit_value=70).json()['total'] == 31126, 'základ 31 126 Kč')
full = dict(lines=L(REF + [('Příchytka', 'ks', 39, 12.5, 'material')]), discount_kinds={'prace': 10}, discount_pct=5, deposit_type='percentage', deposit_value=70,
            payment_terms='Doplatek 30 % při předání díla, záloha 70 % předem.')
r = put(q, **full).json()
ok((r['subtotal'], r['total']) == (31613.5, 28835.82) and round(r['discount'], 2) == 2777.68, f"součet {r['subtotal']}, celkem {r['total']}")
t = pdf(A, f'/api/quotes/{q}/pdf?doc=quote')
ok(all(x in t for x in ('31 613,50 Kč', '−1 260 Kč', '−1 517,68 Kč', '28 835,82 Kč', 'Záloha 70 %: 20 185 Kč', 'Doplatek: 8 650,82 Kč')), 'PDF: slevy, cena, záloha 20 185 a doplatek 8 650,82')

print('--- 3. Verze nabídky')
s = A.post(B + f'/api/quotes/{q}/share').json()
tok = s['url'].split('/n/')[1]
ok(s['version'] == 1 and s['total'] == 28835.82, 'první sdílení vytvoří verzi 1')
P = client(f'10.59.{run % 250}.{run // 250 % 250}')
old = flat(P.get(B + f'/n/{tok}').text)
ok('28 835,82' in old and '20 185' in old and '8 650,82' in old and 'name="version" value="1"' in old, 'zákazník vidí cenu, zálohu i doplatek verze 1')
ok('item_id' not in old and 'markup' not in old, 'stránka neobsahuje interní údaje')
r = put(q, **{**full, 'discount_pct': 6}).json()
ok(r['total'] == 28532.29 and r['share_changed'] is True, 'po změně slevy je koncept za 28 532,29 a hlásí rozdíl')
ok('28 835,82' in flat(P.get(B + f'/n/{tok}').text) and '28 532,29' not in flat(P.get(B + f'/n/{tok}').text), 'zákazník po obnovení pořád vidí původní cenu')
ok(A.post(B + f'/api/quotes/{q}/share').json()['version'] == 1, 'pouhé zobrazení odkazu nic nezveřejní')
s = A.post(B + f'/api/quotes/{q}/share', json={'publish': True}).json()
ok(s['version'] == 2 and s['total'] == 28532.29 and s['share_changed'] is False, 'zveřejnění vytvoří verzi 2')
ok(A.post(B + f'/api/quotes/{q}/share', json={'publish': True}).json()['version'] == 2, 'beze změny další verze nevznikne')
acc = lambda v, name='Jana': P.post(B + f'/n/{tok}/prijmout', data={'name': name, **({'version': v} if v is not None else {})}, headers={'origin': B}, allow_redirects=False)
for v in (1, None, 3):
    r = acc(v)
    ok(r.status_code == 409 and 'mezitím změnila' in r.text and get(q)['accepted_at'] is None, f'potvrzení verze {v} neprojde a zákazník dostane upozornění')
ok('28 835,82' in pdf(P, f'/n/{tok}/pdf?v=1') and '28 532,29' in pdf(P, f'/n/{tok}/pdf'), 'stará stránka stáhne PDF své verze, nová tu poslední')
ok(P.get(B + f'/n/{tok}/pdf?v=99').status_code == 404, 'neexistující verze → 404')
ok(acc(2).status_code == 303, 'potvrzení verze 2 projde')
g = get(q)
ok(g['status'] == 'prijata' and g['versions'][0]['accepted_by'] == 'Jana' and g['versions'][1]['accepted_at'] is None, 'přijatá je právě verze 2')
ok('accepted_ip' not in g and 'snapshot' not in str(g['versions']), 'API nevrací IP zákazníka ani snímky')
first = g['accepted_at']
acc(2, 'Někdo jiný')
ok(get(q)['accepted_at'] == first and get(q)['accepted_by'] == 'Jana', 'opakované potvrzení nic nezmění')

print('--- 4. Úpravy po přijetí')
put(q, **{**full, 'discount_pct': 0})
g = get(q)
ok(g['share_changed'] and g['accepted_at'] and '28 532,29' in flat(P.get(B + f'/n/{tok}').text), 'přijatá verze zůstává zákazníkovi beze změny')
ok(A.post(B + f'/api/quotes/{q}/versions/2/restore').status_code == 200 and get(q)['total'] == 28532.29 and not get(q)['share_changed'], 'koncept jde vrátit na přijatou verzi')
put(q, **{**full, 'discount_pct': 0})
s = A.post(B + f'/api/quotes/{q}/share', json={'publish': True}).json()
g = get(q)
ok(s['version'] == 3 and g['accepted_at'] is None and g['status'] != 'prijata' and g['versions'][1]['accepted_by'] == 'Jana', 'nová verze čeká na nové přijetí, staré zůstalo v historii')
A.post(B + f'/api/quotes/{q}/invoice', json={})
ok(acc(3).status_code != 303 and get(q)['accepted_at'] is None, 'po vystavení faktury už přijmout nejde')
ok(A.post(B + f'/api/quotes/{q}/versions/1/restore').status_code == 409, 'nabídka s fakturou se nevrací')

print('--- 5. Izolace účtů a zrušený odkaz')
ok(X.post(B + f'/api/quotes/{q}/share', json={'publish': True}).status_code == 404, 'cizí účet nezveřejní')
ok(X.get(B + f'/api/quotes/{q}/versions/1/pdf').status_code == 404, 'cizí účet nestáhne verzi')
ok(X.post(B + f'/api/quotes/{q}/versions/1/restore').status_code == 404, 'cizí účet nevrátí verzi')
q2 = new(); put(q2, deposit_type='percentage', deposit_value=70)
t2 = A.post(B + f'/api/quotes/{q2}/share').json()['url'].split('/n/')[1]
A.delete(B + f'/api/quotes/{q2}/share')
ok(P.post(B + f'/n/{t2}/prijmout', data={'name': 'J', 'version': 1}, headers={'origin': B}, allow_redirects=False).status_code == 404, 'zrušený odkaz nejde přijmout')
q3 = new(); put(q3, valid_until='2020-01-01')
t3 = A.post(B + f'/api/quotes/{q3}/share').json()['url'].split('/n/')[1]
P.post(B + f'/n/{t3}/prijmout', data={'name': 'J', 'version': 1}, headers={'origin': B}, allow_redirects=False)
ok(get(q3)['accepted_at'] is None, 'prošlou nabídku nejde přijmout')

print('--- 6. Nabídky z doby před změnou')
q4 = new(); put(q4, payment_terms='Doplatek 30 % při předání, záloha 70 %.')
tk = 'stary' + 'x' * 30 + str(run)
sql(f"UPDATE quotes SET deposit_type = NULL, deposit_value = NULL, share_token = '{tk}' WHERE id = '{q4}'")
ok('Záloha 30 %: 30 000 Kč' in pdf(A, f'/api/quotes/{q4}/pdf?doc=quote'), 'starý doklad se sám nepřepočítá')
put(q4, lines=L([('Práce', 'ks', 1, 90000, 'prace')]))
p4 = flat(P.get(B + f'/n/{tk}').text)
ok('100 000' in p4 and '90 000' not in p4, 'starý odkaz si při první úpravě zapamatuje, co měl zákazník')
ok(P.post(B + f'/n/{tk}/prijmout', data={'name': 'J', 'version': 1}, headers={'origin': B}, allow_redirects=False).status_code == 303 and get(q4)['versions'][0]['total'] == 100000, 'a přijmout jde právě tahle cena')
A.delete(B + f'/api/quotes/{q2}')
ok(sql(f"SELECT COUNT(*) AS n FROM quote_versions WHERE quote_id = '{q2}'")[0]['n'] == 0, 'se smazanou nabídkou zmizí i její verze')

print('--- 7. V aplikaci')
q5 = new(); put(q5, **full)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='cs-CZ')
    ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    shot = lambda n: SHOTS and pg.screenshot(path=f'{SHOTS}/{n}.png')
    saved = lambda: pg.wait_for_selector('#saved:text-is("Uloženo")')
    txt = lambda sel: flat(pg.inner_text(sel))
    pg.goto(B + f'/app#/nabidka/{q5}'); pg.wait_for_selector('#depBox')
    ok('Záloha 20 185 Kč, doplatek 8 650,82 Kč' in txt('#depNote'), 'editor ukazuje zálohu a doplatek')
    pg.fill('[data-dep=value]', '30'); saved()
    ok('V textu platebních podmínek je záloha 70 %, ale nastavená je záloha 30 %' in txt('#depNote'), 'rozpor textu a nastavení hlásí')
    pg.locator('#depBox').scroll_into_view_if_needed(); shot('zaloha')
    pg.click('[data-act=depTerms]'); saved()
    ok(pg.input_value('[data-q=payment_terms]').startswith('Platba: 30 % předem') and 'V textu' not in txt('#depNote'), 'text jde přepsat podle zálohy')
    pg.fill('[data-dep=value]', '120')
    ok('nejvýš 100 %' in txt('#depNote') and get(q5)['deposit_value'] == 30, '120 % se neuloží')
    pg.select_option('[data-dep=type]', 'fixed'); pg.fill('[data-dep=value]', '25 000'); pg.wait_for_timeout(100); saved()
    ok(pg.input_value('[data-q=payment_terms]').startswith('Platba: záloha 25') and get(q5)['deposit_type'] == 'fixed', 'pevná záloha změní i předvyplněný text')
    pg.click('summary:has-text("Podmínky a poznámka")'); pg.fill('[data-q=payment_terms]', 'Záloha 55 % předem'); pg.wait_for_timeout(100); saved()
    ok(get(q5)['deposit_value'] == 25000, 'ruční úprava textu výpočet nemění')
    pg.click('[data-view=quote]'); pg.wait_for_selector('[data-act=share]')
    pg.click('[data-act=share]'); pg.wait_for_selector('#shareUrl')
    ok('verzi 1 za 28 835,82' in txt('.share'), 'odkaz říká, jakou verzi zákazník vidí')
    link = pg.input_value('#shareUrl')
    pg.click('[data-view=edit]'); pg.locator('details.discount').evaluate('d => { d.open = true; }'); pg.fill('[data-q=discount_pct]', '6'); pg.wait_for_selector('.ver-note')
    ok('Zákazník má verzi 1 za 28 835,82 Kč' in txt('.ver-note') and '28 532,29' in txt('.ver-note'), 'editor upozorní, že zákazník má jinou cenu')
    pg.evaluate('scrollTo(0,0)'); shot('verze-editor')
    pg.click('[data-act=publishVer]'); pg.wait_for_selector('.ver-note', state='detached')
    ok(len(get(q5)['versions']) == 2, 'tlačítko zveřejní verzi 2')
    cu = b.new_context(viewport={'width': 390, 'height': 844}, locale='cs-CZ', extra_http_headers={'cf-connecting-ip': f'10.60.{run % 250}.1'}).new_page()
    cu.goto(link.replace(link.split('/n/')[0], B)); SHOTS and cu.screenshot(path=f'{SHOTS}/zakaznik-mobil.png', full_page=True)
    ok(cu.locator('.pub-price').bounding_box()['y'] < 500 and cu.locator('#potvrzeni').bounding_box()['y'] > cu.locator('.paper').bounding_box()['y'], 'zákazník vidí nejdřív cenu, potvrzení je až pod nabídkou')
    ok(cu.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'stránka zákazníka se vejde na mobil')
    ok('Adam' not in cu.inner_text('#potvrzeni') and 'dáte' not in cu.inner_text('#potvrzeni'), 'text potvrzení neskloňuje jméno')
    pg.click('[data-view=edit]'); pg.locator('details.discount').evaluate('d => { d.open = true; }'); pg.fill('[data-q=discount_pct]', '0'); pg.wait_for_selector('.ver-note')
    pg.click('[data-act=publishVer]'); pg.wait_for_selector('.ver-note', state='detached')
    cu.click('#potvrzeni button')
    cu.wait_for_selector('.pub-box.warn'); SHOTS and cu.screenshot(path=f'{SHOTS}/zakaznik-zmena.png')
    ok(get(q5)['accepted_at'] is None, 'zákazník se starou stránkou novou cenu nepotvrdí')
    cu.click('#potvrzeni button'); cu.wait_for_selector('.pub-box.ok')
    ok(get(q5)['versions'][0]['accepted_at'] and get(q5)['versions'][0]['version'] == 3, 'po kontrole potvrdí verzi 3')
    print('--- Zrušený odkaz')
    q6 = new(); put(q6); u6 = A.post(B + f'/api/quotes/{q6}/share', json={'publish': True}).json()['url']
    put(q6, lines=L([('Práce', 'ks', 1, 120000, 'prace')])); A.post(B + f'/api/quotes/{q6}/share', json={'publish': True})
    A.post(B + f'/api/quotes/{q6}/versions/1/restore')
    pg.goto(B + f'/app#/nabidka/{q6}'); pg.wait_for_selector(f"h1:text-is('{get(q6)['number']}')"); pg.click('[data-view=quote]'); pg.wait_for_selector('[data-act=unshare]')
    ok('Zákazník má verzi 2 za 120 000 Kč' in txt('#docview .ver-note, #shareNote .ver-note'), 'dokud odkaz platí, editor říká, co zákazník vidí')
    pg.click('[data-act=unshare]'); pg.wait_for_selector('[data-act=share]')
    for when in ('hned', 'po novém otevření'):
        page = flat(pg.inner_text('main'))
        ok('Odkaz pro zákazníka teď není aktivní' in page and 'Odkaz teď není aktivní' in txt('.share') and 'Zákazník má verzi' not in page and 'může přijmout' not in page, f'zrušený odkaz se netváří aktivně ({when})')
        SHOTS and shot('zruseny-odkaz')
        pg.reload(); pg.wait_for_selector('[data-view=quote]'); pg.click('[data-view=quote]'); pg.wait_for_selector('.share')
    ok('Historie verzí (2)' in txt('.share') and X.get(B + '/n/' + u6.split('/n/')[1]).status_code == 404, 'historie zůstane a starý odkaz nefunguje')
    pg.click('[data-act=publishVer]:visible'); pg.wait_for_selector('#shareUrl')
    ok('verzi 3 za 100 000 Kč' in txt('.share') and pg.input_value('#shareUrl') != u6 and pg.locator('.ver-note').count() == 0, 'nový odkaz ukazuje novou verzi')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY ZÁLOHY A VERZÍ PROŠLY')
