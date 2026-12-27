#!/usr/bin/env python3
"""Tým: pozvánky (48 hodin, jednou, odvolání, plný tým), přihlášení člena, změna firem a odebrání."""
import concurrent.futures, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from helpers import B, FAILS, client, mail_links, ok, sql, today

run = str(int(time.time()))[-7:]
PW = 'dlouheheslo123'
LINK = r'/app#/pozvanka/([\w-]+)'
N = iter(range(10, 250))


def register(name):
    c = client(f'10.62.0.{next(N)}')
    c.email = f'{name}-{run}@x.cz'
    r = c.post(f'{B}/api/auth/register', json={'email': c.email, 'password': PW, 'name': name, 'companyName': f'Účet {name}', 'terms': True})
    assert r.status_code == 201, r.text
    c.uid = sql(f"SELECT id FROM users WHERE email = '{c.email}'")[0]['id']
    c.tid = sql(f"SELECT tenant_id FROM memberships WHERE user_id = '{c.uid}'")[0]['tenant_id']
    return c


def plan(c, p, days=30):
    sql(f"UPDATE tenants SET plan = '{p}', plan_until = '{today(days)}' WHERE id = '{c.tid}'")


def invite(c, email, **kw):
    """Pošle pozvánku a vrátí odpověď a odkaz z e-mailu."""
    t = time.time()
    r = c.post(f'{B}/api/team/invites', json={'email': email, 'costs_ok': True, 'all_companies': True, **kw})
    return r, (mail_links(LINK, t)[-1] if r.status_code == 201 else None)


def accept(token, name='Petr Novák', pw=PW, c=None):
    c = c or client(f'10.62.1.{next(N)}')
    r = c.post(f'{B}/api/auth/invite/accept', json={'token': token, 'name': name, 'password': pw})
    return c, r


def look(token):
    return client(f'10.62.2.{next(N)}').post(f'{B}/api/auth/invite', json={'token': token})


def login(email, pw=PW):
    c = client(f'10.62.3.{next(N)}')
    return c, c.post(f'{B}/api/auth/login', json={'email': email, 'password': pw})


def team(c):
    return c.get(f'{B}/api/team').json()


e = lambda n: f'{n}-{run}@tym.cz'

# ---------- Kdo smí zvát ----------
boss = register('sef')
fa = boss.post(f'{B}/api/companies', json={'name': 'Firma A'}).json()['id']
r, _ = invite(boss, e('a'))
ok(r.status_code == 403 and r.json()['code'] == 'unverified', 'bez potvrzeného e-mailu zvát nejde')
sql(f"UPDATE users SET email_verified = 1 WHERE id = '{boss.uid}'")
ok(invite(boss, e('a'))[0].status_code == 402, 've zkušební verzi zvát nejde')
plan(boss, 'profi')
ok(invite(boss, e('a'))[0].status_code == 402, 'v tarifu Profi zvát nejde')
plan(boss, 'tym')
fb = boss.post(f'{B}/api/companies', json={'name': 'Firma B'}).json()['id']
stranger = register('cizinec')
plan(stranger, 'tym')
sql(f"UPDATE users SET email_verified = 1 WHERE id = '{stranger.uid}'")
fx = stranger.post(f'{B}/api/companies', json={'name': 'Firma X'}).json()['id']

r = boss.post(f'{B}/api/team/invites', json={'email': e('a'), 'all_companies': True})
ok(r.status_code == 400 and 'nákupní ceny' in r.json()['error'], 'bez potvrzení, že kolega uvidí nákupní ceny, pozvánka neodejde')
ok(invite(boss, 'nesmysl')[0].status_code == 400, 'neplatný e-mail')
ok(invite(boss, e('a'), all_companies=False)[0].status_code == 400, 'aspoň jedna firma')
ok(invite(boss, e('a'), all_companies=False, companies=[fa, fx])[0].status_code == 400, 'cizí firmu do pozvánky podstrčit nejde')
ok(invite(boss, stranger.email)[0].status_code == 409, 'e-mail s vlastním účtem v první fázi pozvat nejde')
ok(invite(boss, 'boss@x.cz')[0].status_code == 409, 'adresu správce platformy pozvat nejde')
ok(team(boss)['invites'] == [] and sql(f"SELECT COUNT(*) AS n FROM invites WHERE tenant_id = '{boss.tid}'")[0]['n'] == 0, 'po odmítnutých pokusech žádná pozvánka nevznikla')

# ---------- Pozvánka ----------
r, tok = invite(boss, e('petr').upper(), all_companies=False, companies=[fa])
ok(r.status_code == 201 and tok and tok not in r.text, 'pozvánka odešla e-mailem a odkaz se v odpovědi nevrací')
row = sql(f"SELECT token_hash, expires - created AS ttl, email FROM invites WHERE tenant_id = '{boss.tid}'")[0]
ok(row['token_hash'] != tok and row['ttl'] == 48 * 3600000 and row['email'] == e('petr'), 'v databázi je jen otisk odkazu a platnost 48 hodin')
i = look(tok).json()
ok(i['email'] == e('petr') and i['account'] == 'Účet sef' and i['inviter'] == 'sef', 'pozvaný vidí, kdo a kam ho zve')
ok(look('x' * 43).json().get('code') == 'unknown' and look('').status_code == 400, 'neznámý odkaz nic neprozradí')
t = team(boss)
ok(t['seats'] == {'max': 5, 'used': 2} and t['invites'][0]['companies'] == [fa] and 'token' not in str(t), 'majitel vidí čekající pozvánku a obsazená místa')
iid = t['invites'][0]['id']
ok(stranger.delete(f'{B}/api/team/invites/{iid}').status_code == 404 and stranger.post(f'{B}/api/team/invites/{iid}/resend').status_code == 404, 'cizí majitel s pozvánkou nic neudělá')

t0 = time.time()
ok(boss.post(f'{B}/api/team/invites/{iid}/resend').status_code == 200, 'pozvánku jde poslat znovu')
tok2 = mail_links(LINK, t0)[-1]
ok(tok2 != tok and look(tok).json()['code'] == 'unknown' and look(tok2).status_code == 200, 'nový odkaz zneplatní ten starý')
sql(f"UPDATE invites SET expires = {int(time.time() * 1000) - 1} WHERE id = '{iid}'")
c, r = accept(tok2)
ok(r.status_code == 400 and r.json()['code'] == 'expired' and look(tok2).json()['code'] == 'expired', 'po 48 hodinách odkaz neplatí')
ok(team(boss)['seats']['used'] == 1 and team(boss)['invites'][0]['expired'], 'propadlá pozvánka nezabírá místo a majitel ji vidí')
t0 = time.time()
boss.post(f'{B}/api/team/invites/{iid}/resend')
tok3 = mail_links(LINK, t0)[-1]

c, r = accept(tok3, name='')
ok(r.status_code == 400, 'bez jména to nejde')
ok(accept(tok3, pw='kratke')[1].status_code == 400, 'krátké heslo to nepustí')
with concurrent.futures.ThreadPoolExecutor(6) as ex:
    res = list(ex.map(lambda k: accept(tok3), range(6)))
good = [c for c, r in res if r.status_code == 201]
ok(len(good) == 1 and sql(f"SELECT COUNT(*) AS n FROM memberships WHERE tenant_id = '{boss.tid}'")[0]['n'] == 2 and sql(f"SELECT COUNT(*) AS n FROM users WHERE email = '{e('petr')}'")[0]['n'] == 1,
   f'šest přijetí naráz založí právě jednoho člena {[r.status_code for _, r in res]}')
petr = good[0]
ok(look(tok3).json()['code'] == 'used' and accept(tok3)[1].status_code == 400, 'použitá pozvánka podruhé nejde')
me = petr.get(f'{B}/api/me').json()
ok(me['user'] == {'email': e('petr'), 'name': 'Petr Novák', 'role': 'kolega', 'isAdmin': False, 'verified': True}, 'člen je rovnou přihlášený a má potvrzený e-mail')
ok(me['can'] == {'company': False, 'settings': False, 'billing': False, 'team': False, 'account': False, 'pricesDelete': False, 'costs': True}, 'aplikace ví, co kolega smí')
ok([x['name'] for x in petr.get(f'{B}/api/companies').json()['companies']] == ['Firma A'], 'přístup má jen k vybrané firmě')
ok(all(petr.request(m, f'{B}/api/team{p}', json={}).status_code == 403 for m, p in [('GET', ''), ('POST', '/invites'), ('DELETE', '/invites/x'), ('PUT', '/members/x'), ('DELETE', '/members/x')]), 'kolega tým nespravuje')
p2, r = login(e('petr'))
ok(r.status_code == 200 and p2.get(f'{B}/api/me').status_code == 200, 'přihlásí se svým e-mailem a heslem')
ok(login(e('petr'), 'spatneheslo1')[1].status_code == 401, 'se špatným heslem ne')

# ---------- Odvolání a kolize ----------
r, tok = invite(boss, e('eva'))
eid = r.json()['invite']['id']
ok(boss.delete(f'{B}/api/team/invites/{eid}').status_code == 200 and accept(tok)[1].json()['code'] == 'unknown', 'odvolaná pozvánka neplatí')
ok(boss.post(f'{B}/api/team/invites/{eid}/resend').status_code == 404, 'a znovu ji poslat nejde')
r, tok = invite(boss, e('vlastni'))
own = client('10.62.9.1')
own.post(f'{B}/api/auth/register', json={'email': e('vlastni'), 'password': PW, 'name': 'V', 'companyName': 'V', 'terms': True})
c, r = accept(tok)
ok(r.status_code == 409 and sql(f"SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = '{e('vlastni')}'")[0]['n'] == 1, 'kdo si mezitím založil vlastní účet, o něj nepřijde')
ok(sql(f"SELECT used_at FROM invites WHERE email = '{e('vlastni')}'")[0]['used_at'] is None, 'neúspěšné přijetí pozvánku nespotřebuje')
boss.delete(f"{B}/api/team/invites/{[x for x in team(boss)['invites'] if x['email'] == e('vlastni')][0]['id']}")

# ---------- Plný tým: 5 lidí včetně majitele i čekajících pozvánek ----------
toks = []
with concurrent.futures.ThreadPoolExecutor(6) as ex:
    t0 = time.time()
    res = list(ex.map(lambda k: boss.post(f'{B}/api/team/invites', json={'email': e(f'k{k}'), 'costs_ok': True, 'all_companies': True}), range(6)))
ok(sorted(r.status_code for r in res) == [201] * 3 + [409] * 3 and team(boss)['seats'] == {'max': 5, 'used': 5}, f'z šesti pozvánek naráz projdou jen tři zbývající {[r.status_code for r in res]}')
toks = mail_links(LINK, t0, 3)
sql(f"UPDATE tenants SET plan_until = '{today(-1)}' WHERE id = '{boss.tid}'")
ok(look(toks[0]).json()['code'] == 'team_off' and accept(toks[0])[1].status_code == 403, 'po konci tarifu pozvánku přijmout nejde')
plan(boss, 'tym')
jana, r = accept(toks[0], 'Jana Malá')
ok(r.status_code == 201 and len(jana.get(f'{B}/api/companies').json()['companies']) == 2, 'po prodloužení ano, a se všemi firmami')
boss.post(f'{B}/api/companies', json={'name': 'Firma C'})
ok(len(jana.get(f'{B}/api/companies').json()['companies']) == 3 and len(petr.get(f'{B}/api/companies').json()['companies']) == 1, 'nově přidanou firmu vidí jen ten, kdo má přístup ke všem')

# ---------- Změna firem ----------
pid = [m for m in team(boss)['members'] if m['email'] == e('petr')][0]['id']
ok(boss.put(f'{B}/api/team/members/{pid}', json={'companies': [fb]}).status_code == 200 and [x['name'] for x in petr.get(f'{B}/api/companies').json()['companies']] == ['Firma B'], 'změna firem platí hned')
ok(boss.put(f'{B}/api/team/members/{pid}', json={'companies': [fx]}).status_code == 400 and boss.put(f'{B}/api/team/members/{pid}', json={}).status_code == 400, 'cizí ani žádná firma')
ok(stranger.put(f'{B}/api/team/members/{pid}', json={'companies': [fx]}).status_code == 404 and stranger.delete(f'{B}/api/team/members/{pid}').status_code == 404
   and [x['name'] for x in petr.get(f'{B}/api/companies').json()['companies']] == ['Firma B'], 'cizí majitel s členem nic neudělá')
ok(boss.put(f'{B}/api/team/members/{boss.uid}', json={'companies': [fa]}).status_code == 404 and boss.delete(f'{B}/api/team/members/{boss.uid}').status_code == 404 and boss.get(f'{B}/api/me').status_code == 200, 'majitel sám sebe neomezí ani neodebere')
ok(boss.delete(f'{B}/api/companies/{fb}').status_code == 200 and petr.get(f'{B}/api/companies').json()['companies'] == [], 'smazaná firma zmizí i z přístupu')
boss.put(f'{B}/api/team/members/{pid}', json={'companies': [fa]})

# ---------- Odebrání ----------
q = petr.post(f'{B}/api/quotes').json()['id']
petr.put(f'{B}/api/quotes/{q}', json={'company_id': fa, 'title': 'Petrova práce', 'lines': [{'name': 'X', 'qty': 1, 'unit_price': 10}]})
dev = petr.post(f'{B}/api/auth/device-link').json()['token']
t0 = time.time()
client('10.62.9.2').post(f'{B}/api/auth/forgot', json={'email': e('petr')})
reset = mail_links(r'/app#/heslo/([\w-]+)', t0)[-1]
ok(boss.delete(f'{B}/api/team/members/{pid}').status_code == 200, 'majitel člena odebere')
ok(all(x.get(B + p).status_code == 401 for x in (petr, p2) for p in ('/api/me', '/api/quotes', f'/api/quotes/{q}', f'/api/quotes/{q}/pdf', '/api/invoices/export', '/api/items')), 'obě jeho přihlášená zařízení jsou hned odhlášená')
ok(login(e('petr'))[1].status_code == 401, 'znovu se nepřihlásí')
ok(client('10.62.9.3').post(f'{B}/api/auth/device', json={'token': dev}).status_code == 400 and client('10.62.9.4').post(f'{B}/api/auth/reset', json={'token': reset, 'password': PW}).status_code == 400, 'nepomůže ani dřívější QR kód nebo odkaz na nové heslo')
ok(boss.get(f'{B}/api/quotes/{q}').json()['quote']['title'] == 'Petrova práce', 'jeho nabídka v účtu zůstala')
ok(sql(f"SELECT (SELECT COUNT(*) FROM users WHERE id = '{pid}') + (SELECT COUNT(*) FROM sessions WHERE user_id = '{pid}') + (SELECT COUNT(*) FROM member_companies WHERE user_id = '{pid}') AS n")[0]['n'] == 0, 'po odebraném nezůstaly přihlašovací údaje')
r, tok = invite(boss, e('petr'))
ok(r.status_code == 201 and accept(tok)[1].status_code == 201, 'odebraného jde později pozvat znovu')

# ---------- Tarif skončí ----------
sql(f"UPDATE tenants SET plan_until = '{today(-1)}' WHERE id = '{boss.tid}'")
ok(jana.get(f'{B}/api/quotes').status_code == 403 and login(e('k0'))[1].status_code in (401, 403) and boss.get(f'{B}/api/team').status_code == 200, 'po konci tarifu jsou kolegové venku a majitel tým pořád vidí')
jid = [m for m in team(boss)['members'] if m['name'] == 'Jana Malá'][0]['id']
ok(boss.delete(f'{B}/api/team/members/{jid}').status_code == 200, 'odebrat člena jde i bez tarifu')

# ---------- Export a smazání účtu ----------
ex = boss.get(f'{B}/api/account/export')
ok(ex.status_code == 200, 'export dat účtu funguje i s týmem')
import io, json, zipfile
d = json.loads(zipfile.ZipFile(io.BytesIO(ex.content)).read('data.json'))
ok(d['invites'] and not any('token_hash' in x for x in d['invites']), 'otisky odkazů v exportu nejsou')
ok(boss.post(f'{B}/api/account/delete', json={'password': PW}).status_code == 200 and sql(f"SELECT COUNT(*) AS n FROM users WHERE email = '{e('petr')}'")[0]['n'] == 0, 'se smazáním účtu zmizí i přístupy členů')

print('\n' + ('VŠE OK' if not FAILS else f'NEPROŠLO {len(FAILS)}: ' + '; '.join(FAILS)))
sys.exit(1 if FAILS else 0)
