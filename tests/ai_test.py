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

if FAILS:
    print(f'\n{len(FAILS)} TESTŮ SELHALO'); sys.exit(1)
print('\nVŠECHNY TESTY AI PROŠLY')
