"""Náhradní Claude API pro lokální testy (127.0.0.1:8799). Vrací strukturovaná data jako skutečné API
a zaznamenává, kolik volání a s jakým modelem přišlo. MOCK_DELAY=sekundy simuluje dobu odpovědi."""
import json, os, re, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DELAY = float(os.environ.get('MOCK_DELAY', '0'))
SEEN = {}


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        texts = ' '.join(c.get('text', '') for c in body['messages'][0]['content'] if c['type'] == 'text')
        m = re.search(r'strany (\d+)–(\d+)', texts)
        rng = m.groups() if m else ('?', '?')
        print('call', body['model'], rng, 'cache' if 'cache_control' in json.dumps(body) else '-', flush=True)
        if DELAY:
            time.sleep(DELAY)
        if 'Přehled ceníku' in texts:
            bad_step = 'selze-hledani' in texts
            data = {'needs': 'x' if bad_step else [{'what': 'plotový panel 3D 153 cm antracit', 'search': ['panel 3D 1530 RAL 7016']}, {'what': 'sloupky', 'search': ['sloupek 60x40']}]}
        elif 'Ceník řemeslníka' in texts:
            data = {'summary': 'Plot', 'lines': [{'item_no': 1, 'name': 'X', 'unit': 'ks', 'qty': 2, 'kind': 'prace', 'reason': 'r'}], 'questions': []}
            data['off_topic'] = 'mimo-obor' in texts
            if 'mimo-obor' in texts:  # nejhorší případ: model dotaz označí, ale stejně na něj odpoví
                data.update(lines=[{'item_no': 0, 'name': 'RECEPT mouka 250 g', 'unit': 'g', 'qty': 250, 'reason': 'RECEPT pečte'}], questions=['RECEPT chcete kakao?'])
            if 'obklad-material' in texts:
                data['lines'] = [{'item_no': 0, 'name': 'Obklad 30×60 – materiál', 'unit': 'm²', 'qty': 25.1, 'reason': 'r'},
                                 {'item_no': 0, 'name': 'Penetrace podkladu stěn', 'unit': 'm²', 'qty': 25.1, 'reason': 'r'}]
            if 'otazky-ploty' in texts:  # položky mimo ceník a otázky, po odpovědi se množství dopočítá
                ans = re.search(r'Jak dlouhý je plot\? ([\d,]+) m', texts)
                n = float(ans.group(1).replace(',', '.')) if ans else 0
                data['lines'] = ([{'item_no': 1, 'name': 'X', 'unit': 'ks', 'qty': n, 'kind': 'prace', 'reason': 'z odpovědi'}] if n else []) + [
                    {'item_no': 0, 'name': 'Příchytka panelu zelená', 'unit': 'ks', 'qty': 39, 'kind': 'material', 'reason': 'odhad, ověřte'},
                    {'item_no': 0, 'name': 'Neznámá věc', 'unit': 'ks', 'qty': 1, 'kind': 'nevim', 'reason': 'r'}]
                data['questions'] = [] if n else [
                    {'text': 'Jak dlouhý je plot?', 'type': 'number', 'unit': 'm', 'options': [], 'important': True},
                    {'text': 'Chcete podhrabové desky?', 'type': 'yesno', 'unit': '', 'options': [], 'important': False},
                    {'text': 'Jaký je terén?', 'type': 'choice', 'unit': '', 'options': ['Rovina', 'Svah'], 'important': False},
                    {'text': 'Výběr bez možností', 'type': 'choice', 'unit': '', 'options': [], 'important': False}]
            if 'elektro-kancelar' in texts:  # druhý návrh vypínač přejmenuje jen při odpovědi „Některé…“
                more = 'Některé ve vícenásobných' in texts
                again = 'rámečcích? ' in texts
                row = lambda name, qty, kind: {'item_no': 0, 'name': name, 'unit': 'ks', 'qty': qty, 'kind': kind, 'reason': 'podle popisu'}
                data['lines'] = [row('Vypínač bílý řazení 1 včetně rámečku' if more else 'Vypínač bílý řazení 1', 1, 'material'), row('Montáž vypínače řazení 1', 1, 'prace')]
                data['lines'] += [row('Bezdrátový domovní zvonek (tlačítko + přijímač do zásuvky)' if more else 'Bezdrátový domovní zvonek', 1, 'material')]
                data['lines'] += [] if again else [row('Krabice pod omítku', 1, 'material')]
                data['questions'] = [{'text': 'Jsou zásuvky samostatně, nebo ve vícenásobných rámečcích?', 'type': 'choice', 'unit': '', 'options': ['Všechny samostatně', 'Některé ve vícenásobných rámečcích', 'Nevím'], 'important': False}]
            if 'chodba-dlazba' in texts:  # bez šířky nejde nic spočítat, jen se zeptá
                data['lines'] = []
                data['questions'] = [{'text': 'Jak široká je chodba?', 'type': 'number', 'unit': 'm', 'options': [], 'important': True}]
            f = re.search(r'najdi: (.+)', texts)
            if f:  # vrátí čísla položek, které v poslaném výběru opravdu jsou
                rows = dict((r.split(' | ')[1], int(r.split(' | ')[0])) for r in re.findall(r'^\d+ \| .+$', texts, re.M))
                data['lines'] = [{'item_no': rows.get(n.strip(), 0), 'name': 'nenalezeno', 'unit': 'x', 'qty': len(rows), 'reason': 'r'} for n in f.group(1).split(';')]
            job = texts.split('Popis zakázky od řemeslníka:')[-1].split('Navrhni položky')[0]
            # „plot1 25“ v popisu → AI použije sadu; „neznama 5“ → zkratka, kterou účet nemá.
            kits = [{'code': c, 'amount': float(n), 'reason': 'z popisu'} for c, n in re.findall(r'\b(plot1|neznama) (\d+)', job)]
            if kits:
                data['kits'] = kits
                print('kits-in-prompt', 'Sady řemeslníka' in texts, flush=True)
        elif 'DPH 12 %' in texts:
            # Ceník s cenami vč. 12 % DPH: AI ceny jen opíše, převod dělá aplikace.
            data = {'groups': [{'c': 'Sanita', 'k': 'prace', 'rows': [{'n': 'Výměna WC', 'u': 'ks', 'p': 1790}]}], 'vat': 's', 'vat_rate': 12, 'warnings': []}
        elif 'včetně DPH' in texts:
            data = {'groups': [{'c': 'Panely', 'k': 'material', 'rows': [{'n': 'Panel', 'u': 'ks', 'p': 121}, {'n': 'Brána', 'u': 'ks', 'p': 21790}]}], 'vat': 's', 'vat_rate': 0, 'warnings': []}
        else:
            data = {'groups': [{'c': 'Panely', 'k': 'material', 'rows': [{'n': f'Panel {rng[0]}-{rng[1]}', 'u': 'ks', 'p': 100}]}], 'warnings': []}
        if 'summary' in data:
            data['summary'] = f"{body['model']}/{body.get('output_config', {}).get('effort')}"
        # Stejná pravidla jako skutečné API u modelů 5.6: zakázaná nastavení vrací 400.
        bad = [k for k in ('temperature', 'top_p', 'top_k', 'tools', 'tool_choice', 'output_format') if k in body]
        if body.get('thinking', {}).get('type', 'adaptive') != 'adaptive':
            bad.append('thinking')
        if body['messages'][-1]['role'] != 'user':
            bad.append('prefill')
        if body.get('output_config', {}).get('effort') not in ('low', 'medium', 'high', 'xhigh', 'max'):
            bad.append('effort')
        content, stop, status = [{'type': 'thinking', 'thinking': '', 'signature': 'x'}, {'type': 'text', 'text': json.dumps(data)}], 'end_turn', 200
        # Zkouška selhání: „selze-schema-1“ poprvé, „-2“ pokaždé; „selze-limit“ a „selze-odmitnuti“.
        m = re.search(r'selze-(schema-1|schema-2|limit|odmitnuti)-(\w+)', texts)
        if m:
            n = SEEN[m.group(0)] = SEEN.get(m.group(0), 0) + 1
            if m.group(1) == 'schema-2' or (m.group(1) == 'schema-1' and n == 1):
                content, stop = [{'type': 'text', 'text': '{"summary": "use'}], 'schema_enforcement_failed'
            elif m.group(1) == 'limit':
                content, stop = [{'type': 'text', 'text': '{"summary": "use'}], 'max_tokens'
            elif m.group(1) == 'odmitnuti':
                content, stop = [], 'refusal'
        if bad:
            print('BAD REQUEST', bad, flush=True)
            status = 400
        out = {'error': {'message': f'not supported: {bad}'}} if bad else {'content': content, 'stop_reason': stop,
               'usage': {'input_tokens': 3000, 'output_tokens': 400}}
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(out).encode())

    def log_message(self, *a):
        pass


ThreadingHTTPServer(('127.0.0.1', 8799), H).serve_forever()
