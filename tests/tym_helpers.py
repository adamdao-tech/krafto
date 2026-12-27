"""Pomůcky pro testy týmu: účet, tarif, pozvánka a její přijetí."""
import time
from helpers import B, client, mail_links, sql, today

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
