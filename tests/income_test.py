"""Faktury a platby řemeslníka: záloha a doplatek, stavy, izolace účtů a balíček pro účetní."""
import csv, datetime, io, subprocess, sys, time, zipfile
from concurrent.futures import ThreadPoolExecutor
from helpers import B, FAILS, client, ok, sql, today as den

run = int(time.time())
PW = 'Tajne-heslo-123'
A, X = client(f'10.41.{run % 250}.1'), client(f'10.41.{run % 250}.2')
for n, c in (('fa', A), ('fx', X)):
    ok(c.post(B + '/api/auth/register', json={'terms': True, 'email': f'{n}{run}@x.cz', 'password': PW}).status_code == 201, f'registrace {n}')
sql("UPDATE tenants SET plan = 'tester'")
today = datetime.date.fromisoformat(den())
day = lambda n: (today + datetime.timedelta(days=n)).isoformat()
firm = lambda c, name, **k: c.post(B + '/api/companies', json={'name': name, 'ico': '27082440', 'bank_account': '2102075758/2010', **k}).json()['id']
F1, F2 = firm(A, 'Ploty A', vat_payer=1), firm(A, 'Druhá firma')
FX = firm(X, 'Cizí firma')


def quote(c, company, price, customer='Jana'):
    i = c.post(B + '/api/quotes').json()['id']
    r = c.put(B + f'/api/quotes/{i}', json={'company_id': company, 'customer_name': customer, 'lines': [{'name': 'Plot', 'unit': 'ks', 'qty': 1, 'unit_price': price, 'kind': 'prace'}]})
    assert r.status_code == 200, r.text
    return i


def invoice(c, i, **k):
    return c.post(B + f'/api/quotes/{i}/invoice', json=k).json()['invoice_no']


pay = lambda c, i, amount, method='prevod', on=None: c.post(B + f'/api/quotes/{i}/payments', json={'amount': amount, 'method': method, 'paid_on': on or day(0)})
state = lambda i: {q['id']: q['pay'] for q in A.get(B + '/api/quotes').json()['quotes']}[i]
over = lambda c=A: c.get(B + '/api/invoices').json()

print('--- 1. Zápis plateb')
q1 = quote(A, F1, 1000, '=HYPERLINK("x")')
ok(pay(A, q1, 100).status_code == 400 and state(q1) is None, 'bez faktury platbu zapsat nejde')
n1 = invoice(A, q1)
ok(state(q1) == 'open', 'vystavená faktura je nezaplacená')
for b, why in (({'amount': 0}, 'nulová částka'), ({'amount': -5}, 'záporná částka'), ({'method': 'krypto'}, 'neznámý způsob'), ({'method': 'constructor'}, 'podvržený způsob'),
               ({'paid_on': day(2)}, 'datum v budoucnu'), ({'paid_on': '2026-02-31'}, 'neexistující datum'), ({'amount': 1300}, 'víc, než je na faktuře')):
    ok(A.post(B + f'/api/quotes/{q1}/payments', json={'amount': 100, 'method': 'hotove', 'paid_on': day(0), **b}).status_code == 400, f'{why} neprojde')
ok(pay(A, q1, '847,00', on=day(-3)).status_code == 201 and state(q1) == 'open', 'záloha 70 % z 1 210 Kč, faktura je pořád nezaplacená')
o = over()
ok(o['totals']['open'] == 363 and o['invoices'][0]['paid'] == 847, f"zbývá 363 Kč ({o['totals']})")
r = pay(A, q1, 363, 'hotove')
ok(r.status_code == 201 and len(r.json()['payments']) == 2 and state(q1) == 'paid', 'doplatek hotově a faktura je zaplacená')
ok(pay(A, q1, 1).status_code == 409, 'zaplacená faktura další platbu nepřijme')
q2 = quote(A, F2, 500.4)
invoice(A, q2)
with ThreadPoolExecutor(6) as p:
    codes = sorted(x.status_code for x in p.map(lambda _: pay(A, q2, 500, 'karta'), range(6)))
ok(codes.count(201) == 1, f'šestkrát rychle kliknuto, platba je zapsaná jednou ({codes})')
ok(state(q2) == 'paid', 'haléřové zaokrouhlení hotovosti nevadí')
pid = A.get(B + f'/api/quotes/{q2}').json()['quote']['payments'][0]['id']
q3 = quote(A, F2, 2000)
invoice(A, q3, invoice_issued=day(-40), invoice_due=day(-10))
ok(state(q3) == 'late' and over()['totals']['late'] == 2000, 'faktura po splatnosti')
invoice(A, quote(A, F2, 100), invoice_due=day(0))
ok(over()['totals']['late'] == 2000, 'v den splatnosti ještě po splatnosti není')

print('--- 1b. Záloha na faktuře')


def doc(c, i, kind='invoice'):
    f = f'/tmp/doklad-{i}.pdf'
    open(f, 'wb').write(c.get(B + f'/api/quotes/{i}/pdf?doc={kind}').content)
    return ' '.join(subprocess.run(['pdftotext', '-layout', f, '-'], capture_output=True, text=True).stdout.replace('\u00a0', ' ').replace('\u202f', ' ').split())


dq = quote(A, F1, 1000)
inv_dep = lambda i, c=A, **d: c.post(B + f'/api/quotes/{i}/invoice', json={'deposit': {'amount': '847', 'paid_on': day(-3), 'method': 'prevod', **d}})
for d, why in (({'amount': '-5'}, 'záporná'), ({'amount': '1300'}, 'vyšší než cena'), ({'method': 'krypto'}, 'neznámý způsob'), ({'paid_on': day(1)}, 'v budoucnu'), ({'paid_on': ''}, 'bez data')):
    ok(inv_dep(dq, **d).status_code == 400, f'záloha {why} neprojde')
ok(state(dq) is None, 'odmítnutá záloha fakturu nevystaví')
ok(inv_dep(dq, X).status_code == 404, 'cizí účet fakturu nevystaví')
r = inv_dep(dq)
ok(r.status_code == 200 and [p['amount'] for p in r.json()['payments']] == [847], 'záloha se zapíše spolu s fakturou')
t = doc(A, dq)
ok('Celkem: 1 210 Kč' in t and '847 Kč' in t and 'K úhradě: 363 Kč' in t, f'faktura chce jen doplatek ({t[-160:]})')
ok('Základ daně: 1 000 Kč' in t and '210 Kč' in t, 'základ daně a DPH zůstávají z celé zakázky')
pay(A, dq, 363)
ok('K úhradě: 0 Kč' in doc(A, dq) and 'QR platba' not in doc(A, dq), 'platba v den vystavení fakturu doplatí a QR zmizí')
dl = quote(A, F1, 1000)
invoice(A, dl, invoice_issued=day(-5))
pay(A, dl, 500, on=day(-2))
ok('K úhradě: 1 210 Kč' in doc(A, dl) and 'Už zaplaceno' not in doc(A, dl), 'pozdější platba vystavený doklad nemění')
ok('K úhradě' not in doc(A, dl, 'quote'), 'nabídky se to netýká')
for i in (dq, dl):
    sql(f"DELETE FROM quotes WHERE id = '{i}'")  # ať nemění součty v dalších částech

print('--- 2. Cizí účet')
ok(pay(X, q3, 10).status_code == 404 and X.delete(B + f'/api/payments/{pid}').status_code == 404 and over(X)['invoices'] == [], 'cizí platby nejde číst, zapsat ani smazat')
exp = lambda c, a, b, **k: c.get(B + '/api/invoices/export', params={'from': a, 'to': b, **k})
ok(exp(X, day(-60), day(0)).status_code == 404 and exp(X, day(-60), day(0), company=F1).status_code == 404, 'cizí podklady nejde stáhnout ani přes ID firmy')
ok(client('10.41.9.9').get(B + '/api/invoices').status_code == 401, 'bez přihlášení nic')

print('--- 3. Podklady pro účetní')


def pack(*a, **k):
    r = exp(A, *a, **k)
    assert r.status_code == 200, r.text
    z = zipfile.ZipFile(io.BytesIO(r.content))
    assert z.testzip() is None
    t = lambda n: list(csv.reader(io.StringIO(z.read(n).decode('utf-8-sig')), delimiter=';'))
    return z, t('prijate-platby.csv'), t('vystavene-faktury.csv')


z, P, F = pack(day(-3), day(0))
ok(len(P) == 5 and P[-1][0] == 'Celkem' and P[-1][6] == '1710', f'tři platby a součet 1 710 Kč ({P[-1]})')
ok([x[5] for x in P[1:4]] == ['ne', 'ano', 'ano'], 'je vidět, které platby byly při osobním setkání')
row = [x for x in F if x[0] == n1][0]
ok(row[8:14] == ['1000', '21', '210', '1210', '1210', '0'], f'základ, DPH a úhrada sedí ({row[8:14]})')
ok(row[4].startswith("'="), 'Excel text nespustí jako vzorec')
pdfs = [n for n in z.namelist() if n.endswith('.pdf')]
ok(len(pdfs) == 3 and all(z.read(n)[:4] == b'%PDF' for n in pdfs), f'PDF tří faktur ({pdfs})')
z, P, F = pack(day(-3), day(0), company=F1)
ok(len(P) == 4 and len(F) == 2 and len([n for n in z.namelist() if n.endswith('.pdf')]) == 1, 'druhá firma se do podkladů první nedostane')
z, P, F = pack(day(-41), day(-39))
ok(len(P) == 2 and len(F) == 2, 'faktura se řadí podle vystavení, i když zaplacená není')
ok(exp(A, day(-400), day(-300)).status_code == 404 and exp(A, 'x', day(0)).status_code == 400 and exp(A, day(0), day(-1)).status_code == 400, 'prázdné a neplatné období')

print('--- 4. Výdaje')
JPG, PDF = b'\xff\xd8\xff\xe0' + b'u' * 900, b'%PDF-1.4 ' + b'x' * 300
exp_ = lambda c, base='/api/expenses', file=None, id=None, **k: c.request('PUT' if id else 'POST', B + base + (f'/{id}' if id else ''), data={'spent_on': day(-1), 'amount': '1 210,50', 'supplier': 'Stavebniny', 'category': 'material', **k}, files={'file': file} if file else {'x': (None, '')})
r = exp_(A, file=('účtenka č. 1.jpg', JPG, 'image/jpeg'), vat='210,08', company_id=F1, doc_no='F-77')
ok(r.status_code == 201, f'výdaj s fotkou účtenky ({r.text[:80]})')
e1 = r.json()['id']
for k, why in (({'amount': '0'}, 'nulová částka'), ({'spent_on': day(2)}, 'budoucnost'), ({'spent_on': '2026-02-30'}, 'neexistující den'), ({'supplier': ''}, 'bez dodavatele i popisu'),
               ({'vat': '5000'}, 'DPH větší než částka'), ({'company_id': FX}, 'cizí firma'), ({'file': ('a.html', b'<script>', 'text/html')}, 'účtenka v HTML'), ({'file': ('a.svg', b'<svg/>', 'image/svg+xml')}, 'účtenka v SVG')):
    ok(exp_(A, **k).status_code == 400, f'{why} neprojde')
exp_(A, supplier='=1+1', amount=300, company_id=F2, category='nesmysl')
li = A.get(B + '/api/expenses').json()
ok(li['count'] == 2 and {x['category'] for x in li['expenses']} == {'material', 'ostatni'} and 'file_key' not in str(li) and 'tenant_id' not in str(li), 'seznam bez interních klíčů')
ok(A.get(B + f'/api/expenses/{e1}/file').content == JPG, 'účtenku si řemeslník otevře')
ok(X.get(B + '/api/expenses').json()['count'] == 0 and [X.get(B + f'/api/expenses/{e1}/file').status_code, X.delete(B + f'/api/expenses/{e1}').status_code, exp_(X, id=e1).status_code] == [404] * 3, 'cizí výdaj nejde číst, změnit ani smazat')
key = sql(f"SELECT file_key AS k FROM expenses WHERE id = '{e1}'")[0]['k']
ok(key.startswith('t/' + sql(f"SELECT tenant_id AS t FROM expenses WHERE id = '{e1}'")[0]['t'] + '/'), 'účtenka leží ve složce účtu')
ok(exp_(A, id=e1, amount=1000, company_id=F1).status_code == 200 and A.get(B + f'/api/expenses/{e1}/file').content == JPG, 'úprava bez nové účtenky tu starou nechá')
ok(exp_(A, id=e1, amount=1000, company_id=F1, file=('n.pdf', PDF, 'application/pdf')).status_code == 200 and A.get(B + f'/api/expenses/{e1}/file').content == PDF, 'nová účtenka nahradí starou')
z, _, _ = pack(day(-3), day(0))
V = list(csv.reader(io.StringIO(z.read('vydaje.csv').decode('utf-8-sig')), delimiter=';'))
ok(V[-1][6] == '1300' and any(x[2] == "'=1+1" for x in V) and len([n for n in z.namelist() if n.startswith('uctenky/')]) == 1, f'v podkladech jsou výdaje, součet i účtenka ({V[-1]})')
z, _, _ = pack(day(-3), day(0), company=F2)
ok(b'Stavebniny' not in z.read('vydaje.csv'), 'výdaj první firmy není v podkladech druhé')
z = zipfile.ZipFile(io.BytesIO(A.get(B + '/api/account/export').content))
ok(any(n.startswith('uctenky/') for n in z.namelist()) and b'file_key' not in z.read('data.json'), 'export účtu obsahuje i účtenky')

print('--- 5. Výdaje Krafta v adminu')
reg = client(f'10.41.{run % 250}.3')
reg.post(B + '/api/auth/register', json={'terms': True, 'email': f'adm{run}@x.cz', 'password': PW})
sql("DELETE FROM users WHERE email = 'boss@x.cz'")
sql(f"UPDATE users SET email = 'boss@x.cz' WHERE email = 'adm{run}@x.cz'")
ADM = client(f'10.41.{run % 250}.3')
ADM.post(B + '/api/auth/login', json={'email': 'boss@x.cz', 'password': PW})
P_ = '/api/admin/expenses'
ok([A.get(B + P_).status_code, exp_(A, P_).status_code, A.get(B + '/api/admin/accountant', params={'from': day(-3), 'to': day(0)}).status_code] == [404] * 3, 'řemeslník se k výdajům Krafta nedostane')
r = exp_(ADM, P_, supplier='Cloudflare', category='hosting', amount=105, file=('c.pdf', PDF, 'application/pdf'))
pe = r.json().get('id')
ok(r.status_code == 201 and ADM.get(B + P_).json()['count'] == 1 and ADM.get(B + '/api/expenses').json()['count'] == 0, 'výdaj Krafta je oddělený od výdajů účtu správce')
ok(ADM.get(B + f'{P_}/{e1}/file').status_code == 404 and ADM.get(B + f'{P_}/{pe}/file').content == PDF, 'adminová cesta nevydá účtenku řemeslníka')
r = ADM.get(B + '/api/admin/accountant', params={'from': day(-3), 'to': day(0)})
z = zipfile.ZipFile(io.BytesIO(r.content))
ok(r.status_code == 200 and 'Cloudflare' in z.read('vydaje.csv').decode() and 'Stavebniny' not in z.read('vydaje.csv').decode(), 'podklady Krafta mají jen výdaje Krafta')
ok(ADM.delete(B + f'{P_}/{pe}').status_code == 200 and ADM.get(B + P_).json()['count'] == 0, 'výdaj Krafta jde smazat')

print('--- 6. Smazání')
ok(A.delete(B + f'/api/payments/{pid}').status_code == 200 and state(q2) == 'open', 'po smazání platby je faktura zase nezaplacená')
ok(A.delete(B + f'/api/quotes/{q1}').status_code == 409 and state(q1) == 'paid', 'nabídku s vystavenou fakturou nejde smazat')
q9 = quote(A, F2, 10)
ok(X.delete(B + f'/api/quotes/{q9}').status_code == 404 and A.delete(B + f'/api/quotes/{q9}').status_code == 200, 'nabídku bez faktury smaže jen vlastník')
pay(A, q2, 100)
ok(A.post(B + '/api/account/delete', json={'password': PW}).status_code == 200 and sql('SELECT COUNT(*) AS n FROM payments')[0]['n'] == 0, 'se smazáním účtu zmizí i platby')
ok(sql('SELECT COUNT(*) AS n FROM expenses')[0]['n'] == 0, 'a výdaje')

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY FAKTUR A PLATEB PROŠLY')
