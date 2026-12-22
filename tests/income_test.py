"""Faktury a platby řemeslníka: záloha a doplatek, stavy, izolace účtů a balíček pro účetní."""
import csv, datetime, io, sys, time, zipfile
from concurrent.futures import ThreadPoolExecutor
from helpers import B, FAILS, client, ok, sql

run = int(time.time())
PW = 'Tajne-heslo-123'
A, X = client(f'10.41.{run % 250}.1'), client(f'10.41.{run % 250}.2')
for n, c in (('fa', A), ('fx', X)):
    ok(c.post(B + '/api/auth/register', json={'email': f'{n}{run}@x.cz', 'password': PW}).status_code == 201, f'registrace {n}')
sql("UPDATE tenants SET plan = 'tester'")
today = datetime.date.today()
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

print('--- 4. Smazání')
ok(A.delete(B + f'/api/payments/{pid}').status_code == 200 and state(q2) == 'open', 'po smazání platby je faktura zase nezaplacená')
A.delete(B + f'/api/quotes/{q1}')
ok(sql(f"SELECT COUNT(*) AS n FROM payments WHERE quote_id = '{q1}'")[0]['n'] == 0, 's nabídkou zmizí i její platby')
pay(A, q2, 100)
ok(A.post(B + '/api/account/delete', json={'password': PW}).status_code == 200 and sql('SELECT COUNT(*) AS n FROM payments')[0]['n'] == 0, 'se smazáním účtu zmizí i platby')

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY FAKTUR A PLATEB PROŠLY')
