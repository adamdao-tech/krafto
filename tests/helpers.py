"""Sdílené pomocné funkce pro testy (bez spouštění testů při importu)."""
import json, subprocess
import requests

B = 'http://127.0.0.1:8787'
ROOT = __file__.rsplit('/tests/', 1)[0]
FAILS = []


def ok(cond, msg):
    print(('OK  ' if cond else 'FAIL'), msg)
    if not cond:
        FAILS.append(msg)


def sql(q):
    r = subprocess.run(['npx', 'wrangler', 'd1', 'execute', 'krafto-db', '--local', '-c', 'wrangler.mock.jsonc', '--json', '--command', q],
                       capture_output=True, text=True, cwd=ROOT)
    try:
        return json.loads(r.stdout)[0]['results']
    except Exception:
        return []


def client(ip):
    s = requests.Session()
    s.headers['origin'] = B
    s.headers['cf-connecting-ip'] = ip
    return s
