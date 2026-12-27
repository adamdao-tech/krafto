"""Sdílené pomocné funkce pro testy (bez spouštění testů při importu)."""
import datetime, glob, json, os, re, subprocess, time
from zoneinfo import ZoneInfo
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


def today(n=0):
    """Den v Česku (stejně počítá server), posunutý o n dní."""
    return (datetime.datetime.now(ZoneInfo('Europe/Prague')).date() + datetime.timedelta(days=n)).isoformat()


def mail_links(pattern, since, want=1):
    """Odkazy z e-mailů, které místní server od času since uložil, od nejstaršího."""
    for _ in range(20):
        files = sorted((os.path.getmtime(f), f) for f in glob.glob(os.path.join(ROOT, '.wrangler/tmp/email/*/email-text/*.txt')) if os.path.getmtime(f) >= since)
        links = [m for _, f in files for m in re.findall(pattern, open(f, encoding='utf-8').read())]
        if len(links) >= want:
            break
        time.sleep(0.3)
    return links
