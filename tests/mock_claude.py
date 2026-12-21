"""Náhradní Claude API pro lokální testy (127.0.0.1:8799). Vrací strukturovaná data jako skutečné API
a zaznamenává, kolik volání a s jakým modelem přišlo. MOCK_DELAY=sekundy simuluje dobu odpovědi."""
import json, os, re, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DELAY = float(os.environ.get('MOCK_DELAY', '0'))


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        texts = ' '.join(c.get('text', '') for c in body['messages'][0]['content'] if c['type'] == 'text')
        m = re.search(r'strany (\d+)–(\d+)', texts)
        rng = m.groups() if m else ('?', '?')
        print('call', body['model'], rng, 'cache' if 'cache_control' in json.dumps(body) else '-', flush=True)
        if DELAY:
            time.sleep(DELAY)
        if 'Ceník řemeslníka' in texts:
            data = {'summary': 'Plot', 'lines': [{'item_no': 1, 'name': 'X', 'unit': 'ks', 'qty': 2, 'reason': 'r'}], 'questions': []}
        else:
            data = {'groups': [{'c': 'Panely', 'k': 'material', 'rows': [{'n': f'Panel {rng[0]}-{rng[1]}', 'u': 'ks', 'p': 100}]}], 'warnings': []}
        out = {'content': [{'type': 'text', 'text': json.dumps(data)}], 'stop_reason': 'end_turn',
               'usage': {'input_tokens': 3000, 'output_tokens': 400}}
        self.send_response(200)
        self.send_header('content-type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(out).encode())

    def log_message(self, *a):
        pass


ThreadingHTTPServer(('127.0.0.1', 8799), H).serve_forever()
