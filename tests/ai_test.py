"""Testy z 22. 12. 2026: převod cen s DPH při importu ceníku počítá aplikace, ne AI.

Běží proti stejnému prostředí jako security_test.py (viz tests/README.md).
"""
import sys, time
from helpers import ok, client, FAILS, B

PW = 'heslo-bezpecne-1'
run = str(int(time.time()))[-6:]
net = f'10.{int(run) % 200 + 20}.{int(run) // 230 % 250 + 1}'
A = client(f'{net}.7')
ok(A.post(B + '/api/auth/register', json={'email': f'aitest{run}@x.cz', 'password': PW}).status_code == 201, 'registrace')


def imp(text):
    r = A.post(B + '/api/ai/import-pricelist', files={'text': (None, text)})
    return r.status_code, (r.json() if r.headers.get('content-type', '').startswith('application/json') else {})


print('--- 1. Ceník bez DPH zůstane, jak je')
st, r = imp('Panel 100 Kč')
ok(st == 200 and [i['price'] for i in r.get('items', [])] == [100], f"cena beze změny ({r.get('items')})")

print('--- 2. Ceník s DPH, sazba neuvedena: použije se sazba z nastavení (21 %)')
st, r = imp('Ceník, ceny jsou včetně DPH. Panel 121 Kč, Brána 21 790 Kč')
prices = [i['price'] for i in r.get('items', [])]
ok(st == 200 and prices == [100, 18008.26], f"121 → 100 a 21 790 → 18 008,26 ({prices})")
ok(any('s DPH 21 %' in w for w in r.get('warnings', [])), 'upozornění na převod DPH')

print('--- 3. Ceník uvádí 12 % DPH: použije se sazba z ceníku')
st, r = imp('Instalatér, ceny vč. DPH 12 %. Výměna WC 1 790 Kč')
prices = [i['price'] for i in r.get('items', [])]
ok(st == 200 and prices == [1598.21], f"1 790 / 1,12 = 1 598,21 ({prices})")
ok(any('12 %' in w for w in r.get('warnings', [])), 'upozornění uvádí 12 %')

print('--- 4. Volání modelů řady 5.6')
post = lambda t, **k: A.post(B + '/api/ai/intake', json={'text': t, 'images': [], **k})
used = lambda: A.get(B + '/api/me').json()['plan']['usage']['aiTotal']
r = post('plot 20 m')
ok(r.status_code == 200 and len(r.json()['lines']) == 1, 'dotaz bez zakázaných nastavení projde, blok s přemýšlením nevadí')
ok('ai' not in post('plot 20 m', ai={'model': 'claude-opus-5-6', 'effort': 'max'}).json(), 'mimo dev nejde model zvolit v požadavku ani vidět spotřebu')
ok(post(f'selze-schema-1-{run}').status_code == 200, 'odpověď mimo schéma se jednou zopakuje')
n = used()
for t, why in (('schema-2', 'opakovaně mimo schéma'), ('limit', 'useknutá odpověď'), ('odmitnuti', 'odmítnutí')):
    r = post(f'selze-{t}-{run}')
    ok(r.status_code == 502 and r.json().get('error'), f"{why}: {r.json().get('error')}")
ok(used() == n, 'nepovedené dotazy se nezapočítají')

print('--- 5. Dohledání položky podle názvu')
A.post(B + '/api/items/bulk', json={'items': [{'name': n, 'category': c, 'unit': u, 'price': p, 'kind': 'prace'} for n, c, u, p in
       (('Kontejner 3 m³ na suť', 'Obklady materiál', 'ks', 3900), ('Penetrace podkladu', 'Obklady', 'm2', 35))]})
l = post('obklad-material').json()['lines']
ok(l[0]['item_id'] is None and l[0]['unit_price'] == 0, f"materiál mimo ceník se nepřiřadí ke kontejneru ({l[0]['name']})")
ok(l[1]['name'] == 'Penetrace podkladu' and l[1]['unit_price'] == 35, 'podobný název se stejnou jednotkou (m² = m2) se přiřadí')

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY AI PROŠLY')
