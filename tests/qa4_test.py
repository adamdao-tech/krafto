"""Čtvrté kolo externího testování: ověření e-mailu, datum nabídky, historie odeslání, připomínky ve všech stavech,
úspory v ceníku, limity a kotvy v dokumentech. Potřebuje Node, Playwright a pdftotext."""
import glob, json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
from helpers import B, FAILS, ROOT, client, mail_links, ok, sql, today

SHOTS = os.environ.get('SHOTS')
run = int(time.time())
PW = 'Tajne-heslo-123'
flat = lambda t: ' '.join(t.replace('\u00a0', ' ').replace('\u202f', ' ').split())
VERIFY = r'(http\S+/app#/overit/[\w-]+)'
sql('DELETE FROM email_log')
A, C, T, E, X, ADM = (client(f'10.65.{run % 250}.{i}') for i in range(1, 7))
mail = lambda n: f'qa{n}{run}@x.cz'


def reg(c, n):
    t = time.time() - 0.5
    r = c.post(B + '/api/auth/register', json={'terms': True, 'email': mail(n), 'password': PW, 'name': 'Adam', 'companyName': 'Ploty QA'})
    ok(r.status_code == 201, f'registrace {n}')
    time.sleep(1.2)
    return mail_links(VERIFY, t)[-1].split('/overit/')[1]


verify = lambda token: client(f'10.65.{run % 250}.90').post(B + '/api/auth/verify', json={'token': token})
me = lambda c: c.get(B + '/api/me').json()
TEN = lambda n: f"(SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = '{mail(n)}')"
line = {'name': 'Práce', 'unit': 'ks', 'qty': 1, 'unit_price': 1000, 'kind': 'prace'}


def quote(c, comp, **k):
    q = c.post(B + '/api/quotes').json()['id']
    r = c.put(B + f'/api/quotes/{q}', json={'company_id': comp, 'title': 'Plot', 'customer_email': 'z@x.cz', 'status': 'koncept', 'valid_until': '2099-12-31', 'lines': [line], **k})
    assert r.status_code == 200, r.text
    return q


print('--- 1. Ověření e-mailu')
cfg = open(ROOT + '/wrangler.jsonc', encoding='utf-8').read()
urls = re.findall(r'"APP_URL": "([^"]+)"', cfg)
ok(urls == ['https://krafto.cz', 'https://dev.krafto.cz'], f'ostrý web a dev mají v odkazech každý svou adresu ({urls})')
first = reg(A, 'a')
t1 = time.time() - 0.5
ok(A.post(B + '/api/auth/resend-verify').json() == {'ok': True}, 'nový odkaz jde poslat')
time.sleep(1); second = mail_links(VERIFY, t1)[-1].split('/overit/')[1]
ok(first != second and me(A)['user']['verified'] is False, 'každý e-mail má vlastní odkaz')
CA = A.post(B + '/api/companies', json={'name': 'Ploty QA'}).json()['id']
qa = quote(A, CA)
r = A.post(B + f'/api/quotes/{qa}/send', json={'self': True})
ok(r.status_code == 403 and r.json()['code'] == 'unverified', 'bez potvrzení se nic neodešle ani sobě')
ok(verify(first).json() == {'ok': True, 'already': False}, 'platí i dřívější odkaz, když si člověk mezitím nechal poslat nový')
ok(me(A)['user']['verified'] is True, 'přihlášené zařízení má nový stav bez odhlášení')
ok(verify(second).json()['already'] and verify(first).json()['already'], 'použitý odkaz u potvrzeného účtu nehlásí chybu')
ok(A.post(B + f'/api/quotes/{qa}/send', json={'self': True}).status_code == 200, 'po potvrzení odesílání funguje bez změny role')
tok = reg(E, 'e'); sql(f"UPDATE auth_tokens SET expires = 1000 WHERE user_id = (SELECT id FROM users WHERE email = '{mail('e')}')")
r = verify(tok); ok(r.status_code == 400 and r.json()['code'] == 'expired' and me(E)['user']['verified'] is False, 'prošlý odkaz nic nepotvrdí a řekne proč')
r = verify('x' * 43); ok(r.status_code == 400 and r.json()['code'] == 'unknown', 'neznámý odkaz')
codes = [E.post(B + '/api/auth/resend-verify').status_code for _ in range(4)]
ok(codes == [200, 200, 200, 429], f'nejvýš tři nové odkazy za hodinu {codes}')
reg(T, 't')
sql(f"UPDATE tenants SET plan = 'tester' WHERE id = {TEN('t')}")
CT = T.post(B + '/api/companies', json={'name': 'Tester'}).json()['id']; qt = quote(T, CT)
ok(me(T)['plan']['id'] == 'tester' and T.post(B + f'/api/quotes/{qt}/send', json={'self': True}).status_code == 403, 'role Tester potvrzení e-mailu neobchází')
sql(f"UPDATE tenants SET plan = 'profi', plan_until = '2099-01-01' WHERE id = {TEN('t')}")
ok(T.post(B + f'/api/quotes/{qt}/send', json={'self': True}).status_code == 403, 'ani placený tarif')
sql(f"UPDATE tenants SET plan = 'free', plan_until = NULL, trial_until = '2020-01-01', settings = json_set(settings, '$.nextQuoteNo', 9) WHERE id = {TEN('t')}")
ok(T.post(B + '/api/quotes').status_code == 402 and T.post(B + '/api/auth/resend-verify').status_code == 200, 'odkaz jde poslat i po vyčerpání nabídek a konci zkušební verze')

print('--- 2. Limit e-mailů bez tarifu')
ok(me(A)['plan']['mails'] == {'limit': 3, 'used': 1}, 'aplikace zná počet odeslaných e-mailů')
sql('DELETE FROM email_log'); sql(f"INSERT INTO email_log (id, tenant_id, quote_id, to_addr, kind, status, created) SELECT 'l' || value || '{run}', {TEN('a')}, '{qa}', 'z@x.cz', 'quote', 'sent', 1000 FROM json_each('[1,2,3]')")
r = A.post(B + f'/api/quotes/{qa}/send', json={'self': True})
ok(r.status_code == 402 and 'ze svého e-mailu' in r.json()['error'], 'čtvrtý e-mail ne, hláška nabídne vlastní poštu')
ok(A.post(B + f'/api/quotes/{qa}/sent-own', json={'to': 'z@x.cz'}).status_code == 200, 'odeslání z vlastní pošty limit nemá')
sql(f"UPDATE tenants SET plan = 'tester' WHERE id = {TEN('a')}")
ok(me(A)['plan']['mails'] is None, 'placený účet a tester tenhle limit nemají')

print('--- 3. Historie odeslání')
sql('DELETE FROM email_log')
sql(f"INSERT INTO email_log (id, tenant_id, quote_id, to_addr, kind, status, created) VALUES ('old{run}', {TEN('a')}, '{qa}', 'stary@x.cz', 'quote', 'sent', 1000)")
q = A.get(B + f'/api/quotes/{qa}').json()['quote']; no = q['number']; n1 = len(q['versions'])
ok(A.post(B + f'/api/quotes/{qa}/send', json={'self': True}).status_code == 200, 'odeslání zveřejněné verze sobě')
A.put(B + f'/api/quotes/{qa}', json={'company_id': CA, 'title': 'Plot 2', 'status': 'odeslana', 'valid_until': '2099-12-31', 'lines': [line, line]})
ok(A.post(B + f'/api/quotes/{qa}/send', json={'self': True}).status_code == 200, 'odeslání rozpracované podoby sobě')
ok(A.post(B + f'/api/quotes/{qa}/send', json={'to': 'z@x.cz'}).status_code == 200, 'odeslání zákazníkovi')
inv = A.post(B + f'/api/quotes/{qa}/invoice', json={}).json()['invoice_no']
r = A.post(B + f'/api/quotes/{qa}/send', json={'self': True, 'doc': 'invoice'}); ok(r.status_code == 200, f'odeslání faktury sobě ({r.text[:80]})')
h = A.get(B + f'/api/quotes/{qa}/emails').json()['emails']
got = [(m['doc'], m['number'], m['version'], m['self'], m['draft']) for m in h]
ok(got == [('invoice', inv, None, True, False), ('quote', no, n1 + 1, False, False), ('quote', no, None, True, True), ('quote', no, n1, True, False), ('quote', no, None, False, False)], f'druh, číslo, verze i příjemce; starý záznam bez vymyšlené verze ({got})')
ok(all('message_id' not in m for m in h) and X.get(B + f'/api/quotes/{qa}/emails').status_code == 401, 'historii vidí jen majitel')

print('--- 4. Datum nabídky')
out = subprocess.run(['node', '--input-type=module', '-e', """import { dayCz } from './src/util.js';
console.log([dayCz(Date.parse('2026-12-26T22:59:59Z')), dayCz(Date.parse('2026-12-26T23:00:00Z')), dayCz(Date.parse('2026-07-01T21:59:59Z')), dayCz(Date.parse('2026-07-01T22:00:00Z'))].join())"""], capture_output=True, text=True, cwd=ROOT).stdout.strip()
ok(out == '2026-12-26,2026-12-27,2026-07-01,2026-07-02', f'den se mění o české půlnoci v zimě i v létě ({out})')
q0 = A.get(B + f"/api/quotes/{A.post(B + '/api/quotes').json()['id']}").json()['quote']; days = 30
ok(q0['valid_until'] == today(days), f'platnost nové nabídky se počítá od českého dne ({q0["valid_until"]}, {days} dní)')
qd = quote(A, CA); url = A.post(B + f'/api/quotes/{qd}/share', json={'publish': True}).json()['url']; path = '/n/' + url.split('/n/')[1]
A.put(B + f'/api/quotes/{qd}', json={'company_id': CA, 'title': 'Jiná', 'status': 'koncept', 'valid_until': '2099-12-31', 'lines': [line, line]}); A.post(B + f'/api/quotes/{qd}/share', json={'publish': True})
ok(A.post(B + f'/api/quotes/{qd}/versions/1/restore').status_code == 200 and A.post(B + f'/api/quotes/{qd}/share', json={'publish': True}).status_code == 200, 'obnovení verze 1 a zveřejnění jako verze 3')
# Poslední úprava 26. 12. večer, zveřejnění 27. 12. v 0:30 českého času (v UTC je pořád 26.).
sql(f"UPDATE quotes SET updated = {int(time.mktime(time.strptime('2026-12-26 20:00', '%Y-%m-%d %H:%M')) * 1000)} WHERE id = '{qd}'")
sql(f"UPDATE quote_versions SET created = 1798327800000 WHERE quote_id = '{qd}' AND version = 3")


def pdf_date(c, u):
    open('/tmp/qa4.pdf', 'wb').write(c.get(B + u).content)
    t = flat(subprocess.run(['pdftotext', '-layout', '/tmp/qa4.pdf', '-'], capture_output=True, text=True).stdout)
    return re.search(r'Datum:? ?(\d+\. ?\d+\. ?\d+)', t).group(1).replace(' ', '')


pub = flat(re.sub(r'<[^>]+>', ' ', X.get(B + path).text)).replace(' ', '')
dates = {'PDF v aplikaci': pdf_date(A, f'/api/quotes/{qd}/pdf'), 'PDF zákazníka': pdf_date(X, path + '/pdf'), 'PDF verze 3': pdf_date(A, f'/api/quotes/{qd}/versions/3/pdf'), 'stránka zákazníka': re.search(r'Datum:?(\d+\.\d+\.\d{4})', pub).group(1)}
ok(set(dates.values()) == {'27.12.2026'}, f'všude stejné datum {dates}')

print('--- 5. Připomínky ve všech stavech')
sql('DELETE FROM email_log'); sql(f"UPDATE quotes SET sent_at = NULL"); A.put(B + '/api/settings', json={'remind': 'customer', 'remindDays': 3})
old = int((time.time() - 4 * 86400) * 1000)


def sent(n, share=True, **cols):
    q = quote(A, CA, title=n)
    if share:
        A.post(B + f'/api/quotes/{q}/share', json={'publish': True})
    sql(f"INSERT INTO email_log (id, tenant_id, quote_id, to_addr, kind, status, created) VALUES ('r{n}{run}', {TEN('a')}, '{q}', '{n}@x.cz', 'quote', 'sent', {old})")
    s = {'status': 'odeslana', 'sent_at': old, **cols}
    sql(f"UPDATE quotes SET {', '.join(f'{k} = ' + (repr(v) if v is not None else 'NULL') for k, v in s.items())} WHERE id = '{q}'")
    return q


S = {'aktivni': sent('aktivni'), 'prijata': sent('prijata', status='prijata', accepted_at=old), 'zamitnuta': sent('zamitnuta', status='zamitnuta'), 'fakturovana': sent('fakturovana', status='fakturovana', invoice_no=f'F{run}'),
     'prosla': sent('prosla', valid_until='2020-01-01'), 'koncept': sent('koncept', status='koncept'), 'zrusena': sent('zrusena'), 'obnovena': sent('obnovena')}
for k in ('zrusena', 'obnovena'):
    ok(A.delete(B + f'/api/quotes/{S[k]}/share').status_code == 200, f'{k}: řemeslník odkaz zruší')
ok(A.post(B + f'/api/quotes/{S["obnovena"]}/share', json={}).status_code == 200, 'obnovena: a vědomě vytvoří nový')
sql(f"DELETE FROM users WHERE email = 'boss@x.cz'"); reg(ADM, 'adm'); sql(f"UPDATE users SET email = 'boss@x.cz', email_verified = 1 WHERE email = '{mail('adm')}'")
ADM = client(f'10.65.{run % 250}.7'); ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW})
r = ADM.post(B + '/api/admin/reminders').json()
to = sorted(x['to_addr'].split('@')[0] for x in sql("SELECT to_addr FROM email_log WHERE kind = 'reminder'"))
ok(to == ['aktivni', 'obnovena'], f'připomínka přijde jen k platné nabídce s odkazem ({to}, {r})')
z = A.get(B + f'/api/quotes/{S["zrusena"]}').json()['quote']
ok(z['share_token'] is None and len(z['versions']) == 1, 'zrušený odkaz zůstane zrušený a historie verzí zachovaná')
m = A.get(B + f'/api/quotes/{S["aktivni"]}/emails').json()['emails'][0]
ok(m['doc'] == 'reminder' and m['version'] == 1, 'připomínka je v historii i s verzí')
ok(ADM.post(B + '/api/admin/reminders').json()['sent'] == 0, 'druhá připomínka nepřijde')

print('--- 6. Ceník a dokumenty')
data = X.get(B + '/api/plans').json()
save = {f"{p['id']} {m}": (p['prices']['1'] * m - p['prices'][str(m)], round(100 - p['prices'][str(m)] / (p['prices']['1'] * m) * 100, 2)) for p in data['plans'] for m in (3, 6, 12)}
want = {3: 5, 6: 10, 12: 20}
ok(all(abs(v[1] - want[int(k.split()[1])]) < 0.5 for k, v in save.items()), f'skutečné slevy odpovídají zaokrouhleným ({save})')
ok(data['trial']['mails'] == 3, 'veřejný ceník zná limit e-mailů')
page = {f: X.get(B + f).text for f in ('/podminky', '/soukromi', '/')}
bad = []
for src, h in page.items():
    for href in re.findall(r'href="([^"]*#[\w-]+)"', h):
        p, a = href.split('#'); p = p or src
        if p in page and f'id="{a}"' not in page[p]:
            bad.append(href)
ok(not bad and 'id="dodani"' in page['/podminky'], f'všechny kotvy v dokumentech někam vedou, i starší #dodani ({bad})')
terms = flat(re.sub(r'<[^>]+>', ' ', page['/podminky']))
ok('3 e-maily odeslané z aplikace' in terms and 'Platí to u všech tarifů' in terms, 'podmínky uvádějí limit e-mailů a zvlášť potvrzení adresy')
ver = re.search(r"TERMS_VERSION = '([\d-]+)'", open(ROOT + '/src/worker.js').read()).group(1).split('-')
ok(f"Znění z {int(ver[2])}. prosince {ver[0]}" in terms, 'datum podmínek odpovídá verzi, kterou uživatel odsouhlasí')

print('--- 7. V prohlížeči (zařízení s americkým časem)')
U = client(f'10.65.{run % 250}.8'); t = time.time() - 0.5; tok = reg(U, 'u')
CU = U.post(B + '/api/companies', json={'name': 'Ploty QA'}).json()['id']; qu = quote(U, CU)
with sync_playwright() as p:
    b = p.chromium.launch()

    def ctx(c, w=1280, h=900):
        x = b.new_context(viewport={'width': w, 'height': h}, locale='cs-CZ', timezone_id='America/Los_Angeles', extra_http_headers={'cf-connecting-ip': f'10.65.{run % 250}.8'})
        x.add_cookies([{'name': k.name, 'value': k.value, 'url': B} for k in c.cookies]); return x
    errs = []; cu = ctx(U); pg = cu.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n, el=None: SHOTS and (pg.locator(el) if el else pg).screenshot(path=f'{SHOTS}/{n}.png')
    txt = lambda s: flat(pg.inner_text(s))
    pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('.setup'); pg.click('[data-act=hideSetup]')
    pg.goto(B + '/app#/nastaveni'); pg.wait_for_selector('.verify-box [data-act=resendVerify]')
    ok('zatím není potvrzený' in txt('.verify-box'), 'Nastavení ukazuje stav i se skrytým průvodcem')
    pg.goto(B + f'/app#/nabidka/{qu}'); pg.click('[data-act=sendNow]'); pg.wait_for_selector('#sendDlg[open]')
    ok('zbývají 3' in txt('.mails-left') and 'Platí to u všech tarifů' in txt('#sendDlg .verify-box'), 'okno odesílání odděluje limit e-mailů od potvrzení')
    shot('overeni-dialog', '#sendDlg')
    pg.click('#sendDlg [data-act=sendSelf]'); pg.wait_for_timeout(700)
    ok(pg.locator('#sendDlg[open]').count() == 1 and sql(f"SELECT COUNT(*) AS n FROM email_log WHERE quote_id = '{qu}'")[0]['n'] == 0, 'bez potvrzení se neodešle a okno zůstane')
    pg.click('#sendDlg [data-act=resendVerify]'); pg.wait_for_selector('#sendDlg button:has-text("Odkaz odeslaný")')
    ok('Odkaz jsme vám teď poslali' in txt('#sendDlg .verify-box') and pg.is_disabled('#sendDlg [data-act=resendVerify]'), 'po odeslání je jasné potvrzení a tlačítko chvíli nejde')
    p2 = cu.new_page(); p2.goto(B + f'/app#/overit/{tok}'); p2.wait_for_selector('h2:text-is("E-mail je potvrzený")')
    pg.locator('#sendDlg .verify-box').wait_for(state='hidden')
    ok(True, 'druhá karta pozná potvrzení sama, bez obnovení a nového přihlášení')
    pg.click('#sendDlg [data-act=sendSelf]'); pg.wait_for_selector('#sendDlg', state='hidden')
    pg.click('[data-act=sendNow]'); pg.wait_for_selector('#sentLog li')
    ok('Cenová nabídka' in txt('#sentLog') and 'Odesláno sobě' in txt('#sentLog') and mail('u') in txt('#sentLog'), 'historie říká co, komu a kdy')
    ok('zbývají 2' in txt('.mails-left'), 'počet zbývajících e-mailů se změnil')
    p2.goto(B + '/app#/overit/' + 'x' * 43); p2.reload(); p2.wait_for_selector('h2:text-is("E-mail se nepodařilo potvrdit")')
    ok(True, 'neplatný odkaz řekne, že se to nepovedlo')
    sql('DELETE FROM email_log')
    codes = [A.post(B + f'/api/quotes/{qa}/send', json={'self': True, 'doc': d}).status_code for d in ('quote', 'quote', 'invoice')]
    ok(codes == [200] * 3, f'tři odeslání pro historii {codes}')
    ca = ctx(A); pg = ca.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B + f'/app#/nabidka/{qd}'); pg.click('[data-view=quote]'); pg.wait_for_selector('#docview .paper')
    ok('27. 12. 2026' in txt('#docview .paper') and '26. 12. 2026' not in txt('#docview .paper'), 'náhled má stejné datum jako zákazník i na zařízení v jiném pásmu')
    pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('h1'); pg.goto(B + f'/app#/nabidka/{qa}'); pg.wait_for_selector(f'h1:has-text("{no}")'); pg.click('[data-view=invoice]'); pg.click('[data-act=sendDialog][data-kind=invoice]'); pg.wait_for_selector('#sendDlg[open]')
    pg.wait_for_selector('#sentLog li'); shot('historie', '#sendDlg')
    ok(f'Faktura {inv}' in txt('#sentLog') and 'verze' in txt('#sentLog') and 'Starší (' in txt('#sentLog'), 'u faktury je vidět číslo, u nabídky verze a starší záznamy jsou sbalené')
    pg.locator('#sendDlg').evaluate('d => d.close()')
    print('    změna tarifu u přihlášeného')
    cu2 = ctx(U); pg = cu2.new_page(); pg.goto(B + '/app#/nabidky'); pg.wait_for_selector('#planNote')
    sql(f"UPDATE tenants SET plan = 'tester' WHERE id = {TEN('u')}")
    pg.goto(B + '/app#/predplatne'); pg.wait_for_selector('.plan-cards')
    ok('testovací účet' in txt('.plan-note') and 'z 300' in txt('.head') and 'zkušební' not in txt('.head'), 'Předplatné má po změně role hned nové limity')
    ok('ušetříte 598 Kč' in txt('.plan-cards') and 'asi −20 %' in txt('.period-tabs'), 'úspora je v korunách a procenta jsou přibližná')
    pg.goto(B + '/#cenik'); pg.wait_for_selector('[data-period="6"]'); pg.wait_for_timeout(600); pg.click('[data-period="6"]')
    ok('ušetříte 145 Kč' in txt('[data-plan=start]') and '3 e-maily' in txt('.plans'), 'veřejný ceník ukazuje stejnou úsporu a limit e-mailů')
    shot('cenik', '#cenik')
    pg.set_viewport_size({'width': 390, 'height': 844}); ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'ceník se vejde na mobil')
    print('    kotvy v dokumentech')
    for w in (1280, 390):
        pg.set_viewport_size({'width': w, 'height': 844}); hidden = []
        for path in ('/podminky', '/soukromi'):
            pg.goto(B + path)
            for a in pg.evaluate("[...document.querySelectorAll('.legal [id]')].map((x) => x.id)"):
                pg.goto(B + path + '#' + a); pg.wait_for_timeout(120)
                r = pg.evaluate("(id) => { const e = document.getElementById(id).getBoundingClientRect(); const h = document.querySelector('header').getBoundingClientRect(); return [e.top, h.bottom, innerHeight]; }", a)
                if not r[1] - 1 <= r[0] < r[2]:
                    hidden.append((path, a, [round(x) for x in r]))
        ok(not hidden, f'cíl každé kotvy je po otevření odkazu vidět pod horní lištou, šířka {w} ({hidden})')
    ok(not errs, f'bez chyb v aplikaci ({errs})')
    b.close()

print()
if FAILS:
    print(f'SELHALO {len(FAILS)}:')
    for f in FAILS:
        print(' -', f)
    sys.exit(1)
print('VŠECHNY TESTY ČTVRTÉHO KOLA PROŠLY')
