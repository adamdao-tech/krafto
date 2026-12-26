"""Testy sad položek pod zkratkou (22. 12. 2026): výpočet, limity, izolace účtů, výměna ceníku a použití v AI návrhu.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md).
"""
import sys, time
from helpers import ok, client, FAILS, B

PW = 'heslo-bezpecne-1'
run = str(int(time.time()))[-6:]
net = f'10.{int(run) % 200 + 20}.{int(run) // 210 % 250 + 1}'
A, X = client(f'{net}.11'), client(f'{net}.12')
for s, e in ((A, 'kita'), (X, 'kitx')):
    ok(s.post(B + '/api/auth/register', json={'terms': True, 'email': f'{e}{run}@x.cz', 'password': PW, 'tradeKey': 'ploty'}).status_code == 201, f'registrace {e}')

ITEMS = [('Panel 1530', 'ks', 700, 'material'), ('Sloupek', 'ks', 430, 'material'), ('Beton', 'pytel', 82, 'beton'), ('Montáž plotu', 'bm', 390, 'prace')]
bulk = lambda s, items, **k: s.post(B + '/api/items/bulk', json={'items': [dict(zip(('name', 'unit', 'price', 'kind'), i)) for i in items], **k}).json()
src = bulk(A, ITEMS, source='cenik.pdf')['source_id']
bulk(X, ITEMS)
ids = lambda s: {i['name']: i['id'] for i in s.get(B + '/api/items').json()['items']}
a, x = ids(A), ids(X)
row = lambda i, per=0, fixed=0, up=False: {'item_id': i, 'per_unit': per, 'fixed': fixed, 'round_up': up}
rows = [row(a['Panel 1530'], 0.4, 0, True), row(a['Sloupek'], 0.4, 1, True), row(a['Beton'], '0,8', 2, True), row(a['Montáž plotu'], 1)]
kit = lambda **k: {'code': 'plot1', 'name': 'Panelový plot', 'unit': 'bm', 'rows': rows, **k}

print('--- 1. Založení, kontrola vstupů')
r = A.get(B + '/api/kits').json()
ok(r['kits'] == [] and 'plot1' in [k['code'] for k in r['recommended']], 'nový účet nemá žádnou sadu, jen doporučení pro obor')
r = A.post(B + '/api/kits', json=kit(code=' Plot1 '))
ok(r.status_code == 201, f'sada založena ({r.text[:80]})')
K = r.json()['id']
r = A.post(B + '/api/kits', json=kit())
ok(r.status_code == 409 and 'plot1' in r.json()['error'], 'stejná zkratka podruhé 409')
for bad, why in (({'code': 'plot č.1'}, 'zkratka s mezerou a háčkem'), ({'code': 'p'}, 'krátká zkratka'), ({'name': ''}, 'bez názvu'), ({'unit': ''}, 'bez jednotky'), ({'rows': []}, 'bez položek'),
                 ({'rows': [row(a['Beton'])]}, 'položka bez množství'), ({'rows': [row(a['Beton'], -1)]}, 'záporné množství'), ({'rows': [row(a['Beton'], 10001)]}, 'množství nad limit'),
                 ({'rows': rows * 8}, 'přes 30 položek'), ({'rows': [row('neexistuje', 1)]}, 'neexistující položka'), ({'rows': [None]}, 'nesmyslný řádek')):
    st = A.post(B + '/api/kits', json=kit(**{'code': 'jina1', **bad})).status_code
    ok(st == 400, f'{why} → 400 ({st})')
r = A.get(B + '/api/kits').json()
ok(len(r['kits']) == 1 and r['kits'][0]['code'] == 'plot1' and len(r['kits'][0]['rows']) == 4, 'v seznamu je jedna sada se 4 položkami')
ok('plot1' not in [k['code'] for k in r['recommended']], 'uložená zkratka se už nedoporučuje')

print('--- 2. Výpočet')
exp = lambda s, k, n: s.post(B + f'/api/kits/{k}/expand', json={'amount': n})
r = exp(A, K, 25).json()
ok([l['qty'] for l in r['lines']] == [10, 11, 22, 25], f"25 bm → 10 panelů, 11 sloupků, 22 pytlů, 25 bm ({[l['qty'] for l in r['lines']]})")
ok([l['unit_price'] for l in r['lines']] == [700, 430, 82, 390], 'ceny z ceníku')
ok('25 bm × 0,4 + 1, zaokrouhleno nahoru' in r['lines'][1]['reason'], r['lines'][1]['reason'])
ok([l['qty'] for l in exp(A, K, '25,5').json()['lines']] == [11, 12, 23, 25.5], '25,5 bm s čárkou')
ok(exp(A, K, 0).status_code == 400 and exp(A, K, 'abc').status_code == 400 and exp(A, K, -5).status_code == 400, 'nulové a neplatné množství 400')
p = A.post(B + '/api/kits/preview', json={'code': 'plot1', 'unit': 'bm', 'amount': 25, 'rows': rows}).json()
ok(p == exp(A, K, 25).json(), 'náhled dává přesně stejný výsledek jako uložená sada')
A.put(B + '/api/settings', json={'markupMaterial': 10})
ok(exp(A, K, 25).json()['lines'][0]['unit_price'] == 770, 'přirážka 10 % se do sady promítne')
A.put(B + '/api/settings', json={'markupMaterial': 0})

print('--- 3. Izolace účtů')
ok(X.get(B + '/api/kits').json()['kits'] == [], 'cizí účet sadu nevidí')
ok(exp(X, K, 25).status_code == 404, 'cizí účet ji nepoužije')
ok(X.put(B + f'/api/kits/{K}', json=kit(rows=[row(x['Beton'], 1)])).status_code == 404, 'cizí účet ji nezmění')
ok(X.delete(B + f'/api/kits/{K}').status_code == 404, 'cizí účet ji nesmaže')
ok(X.post(B + '/api/kits', json=kit()).status_code == 400, 'sada s cizí položkou 400')
ok(X.post(B + '/api/kits/preview', json={'unit': 'bm', 'amount': 1, 'rows': rows}).status_code == 400, 'náhled s cizí položkou 400')
ok(len(A.get(B + '/api/kits').json()['kits'][0]['rows']) == 4, 'sada oběti beze změny')
ok(client(f'{net}.13').get(B + '/api/kits').status_code == 401, 'bez přihlášení 401')
r = X.post(B + '/api/kits', json=kit(tenant_id='cizi', rows=[row(x['Beton'], 1)]))
ok(r.status_code == 201, 'stejnou zkratku může mít i jiný účet')
X.delete(B + f"/api/kits/{r.json()['id']}")

print('--- 4. AI návrh')
intake = lambda s, t: s.post(B + '/api/ai/intake', json={'text': t, 'images': []}).json()
r = intake(A, 'U Nováků plot1 25 metrů')
ok([l['qty'] for l in r['lines'][:4]] == [10, 11, 22, 25] and len(r['lines']) == 5, 'položky sady jsou první a spočítané kódem, pak zbytek návrhu')
ok(r['lines'][0]['unit_price'] == 700 and r['warnings'] == [], 'ceny z ceníku, bez upozornění')
r = intake(A, 'neznama 5')
ok(len(r['lines']) == 1 and any('neznama' in w for w in r['warnings']), f"neznámá zkratka jen upozornění ({r['warnings']})")
r = intake(X, 'plot1 25')
ok(len(r['lines']) == 1 and any('plot1' in w for w in r['warnings']), 'AI u cizího účtu sadu nepoužije')

print('--- 5. Výměna ceníku a smazaná položka')
bulk(A, [(n, u, c + 100, k) for n, u, c, k in ITEMS[:3]], source='cenik.pdf', replace=src)
r = exp(A, K, 25).json()
ok([(l['qty'], l['unit_price']) for l in r['lines']] == [(10, 800), (11, 530), (22, 182)], f"po nahrazení ceníku sada najde položky podle názvu, s novými cenami ({r['lines']})")
ok(r['warnings'] == ['Položka „Montáž plotu“ ze sady plot1 už v ceníku není.'], f"chybějící položka: {r['warnings']}")
k = A.get(B + '/api/kits').json()['kits'][0]
ok([z['missing'] for z in k['rows']] == [False, False, False, True], 'seznam označí chybějící položku')

print('--- 6. Úprava, limit a smazání')
n = ids(A)
ok(A.put(B + f'/api/kits/{K}', json=kit(code='plot2', rows=[row(n['Sloupek'], 1)])).status_code == 200, 'úprava')
k = A.get(B + '/api/kits').json()['kits'][0]
ok(k['code'] == 'plot2' and len(k['rows']) == 1, 'nová zkratka a položky nahrazené')
codes = [A.post(B + '/api/kits', json=kit(code=f's{i}-x', rows=[row(n['Sloupek'], 1)])).status_code for i in range(50)]
ok(codes[:49] == [201] * 49 and codes[49] == 400, 'nejvýš 50 sad na účet')
ok(A.delete(B + f'/api/kits/{K}').status_code == 200 and exp(A, K, 1).status_code == 404, 'smazání')

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY SAD PROŠLY')
