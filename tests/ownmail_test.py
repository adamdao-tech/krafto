"""Odeslání nabídky z vlastní pošty: sdílení s PDF v mobilu, mailto na počítači, ruční potvrzení a izolace účtů. Potřebuje Playwright."""
import sys, time
from urllib.parse import unquote
from helpers import B, FAILS, client, ok, sql
from playwright.sync_api import sync_playwright

run = str(int(time.time()))
PW = 'Tajne-heslo-123'


def account(n):
    c = client(f'10.88.0.{n}')
    r = c.post(B + '/api/auth/register', json={'terms': True, 'email': f'own{n}{run}@x.cz', 'password': PW})
    ok(r.status_code == 201, f'účet {n} ({r.status_code})')
    return c


def quote(c, **kw):
    q = c.post(B + '/api/quotes').json()
    qid = (q.get('quote') or q)['id']
    body = {'status': 'koncept', 'title': 'Plot & brána', 'customer_name': 'Jana', 'customer_email': 'jana@example.cz', 'valid_until': '2099-12-31',
            'lines': [{'kind': 'material', 'name': 'Panel', 'unit': 'ks', 'qty': 2, 'unit_price': 500}], **kw}
    ok(c.put(B + f'/api/quotes/{qid}', json=body).status_code == 200, 'nabídka uložena')
    return qid


A, X = account(1), account(2)
sql("UPDATE tenants SET plan = 'tester'; UPDATE users SET email_verified = 1")  # zkušební verze má jen 3 nabídky
get = lambda qid: A.get(B + f'/api/quotes/{qid}').json()['quote']
own = lambda c, qid, **b: c.post(B + f'/api/quotes/{qid}/sent-own', json=b)

print('--- API')
q1 = quote(A)
ok(own(X, q1, to='zlo@example.cz').status_code == 404, 'cizí účet nabídku neoznačí')
ok(get(q1)['status'] == 'koncept' and A.get(B + f'/api/quotes/{q1}/emails').json()['emails'] == [], 'data oběti beze změny')
ok(client('10.88.0.9').post(B + f'/api/quotes/{q1}/sent-own', json={}).status_code == 401, 'bez přihlášení 401')
ok(own(A, q1, to='a@b.cz\r\nBcc: x@x.cz').status_code == 400, 'neplatná adresa 400')
ok(own(A, q1, doc='invoice').status_code == 400, 'nevystavená faktura 400')
ok(own(A, quote(A, lines=[]), to='').status_code == 400, 'prázdná nabídka 400')
r = own(A, q1, to='')
ok(r.status_code == 200 and get(q1)['status'] == 'odeslana', 'bez adresy (třeba WhatsApp) se nabídka označí jako odeslaná')
row = sql(f"SELECT status, kind FROM email_log WHERE quote_id = '{q1}'")
ok(row == [{'status': 'own', 'kind': 'quote'}], f'v přehledu odeslání je záznam mimo limity e-mailů ({row})')
sql(f"UPDATE quotes SET status = 'prijata' WHERE id = '{q1}'")
own(A, q1)
ok(get(q1)['status'] == 'prijata', 'přijatá nabídka se nevrátí na odeslanou')

SHARE = """navigator.canShare = (d) => !!(d.files && d.files.length);
navigator.share = async (d) => { window.shared = (window.shared || 0) + 1;
  if (window.shared === 1) throw new DOMException('zruseno', 'AbortError');
  const h = new TextDecoder().decode((await d.files[0].arrayBuffer()).slice(0, 4));
  window.last = { active: navigator.userActivation.isActive, name: d.files[0].name, type: d.files[0].type, head: h, text: d.text, title: d.title }; };"""

with sync_playwright() as p:
    b = p.chromium.launch()

    def page(mobile):
        o = {'viewport': {'width': 390, 'height': 844}, 'has_touch': True, 'is_mobile': True} if mobile else {'viewport': {'width': 1280, 'height': 800}}
        ctx = b.new_context(**o)
        ctx.add_cookies([{'name': c.name, 'value': c.value, 'url': B} for c in A.cookies])
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=B)
        if mobile:
            ctx.add_init_script(SHARE)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if 'Content Security' in m.text else None)
        return pg

    def dialog(pg, qid):
        pg.goto(B + '/app#/nabidka/' + qid)
        pg.click('.docnav [data-view=quote]')
        pg.click('[data-act=sendDialog]')
        pg.locator('[data-act=ownMail]').wait_for()

    errs = []
    print('--- Mobil')
    q2 = quote(A)
    pg = page(True)
    dialog(pg, q2)
    pg.screenshot(path='/tmp/own-m1.png')
    pg.locator('[data-act=ownMail]').scroll_into_view_if_needed()
    pg.screenshot(path='/tmp/own-m2.png')
    pg.click('[data-act=ownMail]')
    pg.locator('[data-act=ownShare]').wait_for()
    pg.click('[data-act=ownShare]')
    pg.wait_for_timeout(300)
    ok(not pg.is_visible('#ownAsk'), 'zrušené sdílení se na odeslání neptá')
    pg.click('[data-act=ownShare]')
    pg.locator('#ownAsk').wait_for()
    s = pg.evaluate('window.last')
    ok(s['active'] and s['head'] == '%PDF' and s['type'] == 'application/pdf' and s['name'].startswith('Nabidka-'), f"sdílí se PDF ({s['name']})")
    ok('/n/' in s['text'] and 'v příloze' in s['text'] and 'Plot & brána' in s['title'], 'text má odkaz a předmět název zakázky')
    ok(get(q2)['status'] == 'koncept', 'samo sdílení stav nezmění')
    pg.click('[data-what=to]')
    ok(pg.evaluate('navigator.clipboard.readText()') == 'jana@example.cz', 'adresa zákazníka jde zkopírovat')
    ok(pg.evaluate("document.querySelector('#sendDlg').scrollWidth <= document.querySelector('#sendDlg').clientWidth"), 'okno se na mobil vejde')
    pg.screenshot(path='/tmp/own-m3.png')
    pg.click('[data-act=ownDone]')
    pg.wait_for_timeout(800)
    ok(get(q2)['status'] == 'odeslana' and not pg.is_visible('#sendDlg'), 'po potvrzení je nabídka odeslaná')
    pg.click('[data-act=sendDialog]')
    pg.locator('#sentLog li').wait_for()
    ok('z vašeho e-mailu' in pg.inner_text('#sentLog'), 'v historii je odeslání z vlastního e-mailu')

    print('--- Počítač')
    q3 = quote(A)
    pg = page(False)
    dialog(pg, q3)
    pg.screenshot(path='/tmp/own-d1.png')
    pg.click('[data-act=ownMail]')
    link = pg.locator('#ownBox a[href^=mailto]')
    link.wait_for()
    pg.screenshot(path='/tmp/own-d2.png')
    href = link.get_attribute('href')
    ok(href.startswith('mailto:jana@example.cz?subject=') and 'Plot%20%26%20br' in href and len(href) <= 1900, f'mailto má adresu a předmět ({len(href)} znaků)')
    body = unquote(href.split('&body=')[1])
    ok('/n/' in body and 'v příloze' not in body and '\r\n' in body, 'text má odkaz a neslibuje přílohu')
    pg.click('[data-what=text]')
    pg.locator('#ownAsk').wait_for()
    ok('/n/' in pg.evaluate('navigator.clipboard.readText()'), 'text jde zkopírovat')
    pg.click('[data-act=ownBack]')
    pg.uncheck('[name=link]')
    pg.fill('[name=message]', 'Vlastní zpráva. ' + 'ž' * 900)
    pg.click('[data-act=ownMail]')
    link.wait_for()
    href = link.get_attribute('href')
    ok('body=' not in href and pg.is_visible('.own-box .plan-note'), 'dlouhou zprávu nabídne zkopírovat')
    ok('připojte' in pg.inner_text('#ownBox'), 'bez odkazu řekne, že PDF je třeba připojit')
    ok(not errs, f'bez chyb v prohlížeči ({errs})')
    b.close()

print(f'\n{len(FAILS)} chyb')
sys.exit(1 if FAILS else 0)
