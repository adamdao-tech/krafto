// Mobilní náhled pro testování na počítači: dev.krafto.cz/mobil ukáže skutečný web i aplikaci v rámečku široké jako telefon.
// Zapíná ho jen MOBILE_PREVIEW=1 (env.dev ve wrangler.jsonc). Na ostrém webu nesmí být: Krafto se tam nesmí dát vložit do rámečku.
const WIDTHS = [320, 360, 390, 430];
const LINKS = [['/', 'Úvodní stránka'], ['/novinky', 'Co je nového'], ['/app#/nabidky', 'Aplikace'], ['/app#/cenik', 'Ceník'], ['/app#/postup', 'Postup'], ['/podminky', 'Obchodní podmínky']];

const PAGE = `<!doctype html>
<html lang="cs">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Krafto na mobilu (jen dev)</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
<style>
  .sim { display: flex; flex-wrap: wrap; justify-content: center; gap: 24px 56px; padding: 24px; }
  .sim-side { flex: 0 1 300px; }
  .sim h1 { font-size: 26px; margin: 0 0 8px; }
  .sim fieldset { border: 0; margin: 20px 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 18px; }
  .sim legend, .sim h2 { font-size: 16px; font-weight: 700; margin: 0 0 6px; padding: 0; }
  .sim fieldset label { display: flex; flex-direction: row; align-items: center; gap: 8px; min-height: 40px; margin: 0; color: var(--ink); font-size: 16px; }
  .sim fieldset input { width: 20px; height: 20px; min-height: 0; margin: 0; }
  .sim nav a { display: flex; align-items: center; min-height: 40px; color: var(--ink); }
  .sim-phone { border: 10px solid var(--bar); outline: 1px solid var(--line-strong); border-radius: 28px; overflow: hidden; background: var(--bar); }
  .sim-phone iframe { display: block; border: 0; width: 390px; height: 844px; background: var(--paper); }
${WIDTHS.map((w) => `  body:has(#w${w}:checked) .sim-phone iframe { width: ${w}px; }`).join('\n')}
</style>
</head>
<body>
<main class="sim" style="max-width:none">
  <div class="sim-side">
    <h1>Krafto na mobilu</h1>
    <p>Skutečný web i aplikace v šířce telefonu. Přihlášení i data jsou stejná jako v ostatních záložkách.</p>
    <fieldset><legend>Šířka displeje</legend>
${WIDTHS.map((w) => `      <label><input type="radio" name="w" id="w${w}"${w === 390 ? ' checked' : ''}>${w} px</label>`).join('\n')}
    </fieldset>
    <nav aria-label="Co zobrazit"><h2>Otevřít v telefonu</h2>
${LINKS.map(([h, t]) => `      <a href="${h}" target="nahled">${t}</a>`).join('\n')}
    </nav>
    <p class="muted small">Neověří klávesnici telefonu, gesta prstem ani Safari. Odkazy do nové záložky se otevřou mimo telefon.</p>
  </div>
  <div class="sim-phone"><iframe name="nahled" id="nahled" src="/" title="Krafto v šířce telefonu" allow="microphone; camera; clipboard-write; web-share"></iframe></div>
</main>
</body>
</html>`;

export function previewPage() {
  return new Response(PAGE, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  } });
}

// HTML vždy celé, ne „nezměněno“ z mezipaměti prohlížeče, jinak by se do něj úprava níže nedostala.
export function freshRequest(request) {
  if (!request.headers.has('if-none-match') && !request.headers.has('if-modified-since')) return request;
  const headers = new Headers(request.headers);
  headers.delete('if-none-match'); headers.delete('if-modified-since');
  return new Request(request, { headers });
}

// Stránku pustí do rámečku na stejné doméně a schová posuvník, který by na počítači ubral z šířky telefonu.
export function frameable(res) {
  const csp = res.headers.get('content-security-policy');
  if (!csp || !(res.headers.get('content-type') || '').startsWith('text/html')) return res;
  const headers = new Headers(res.headers);
  headers.set('content-security-policy', csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  headers.set('cache-control', 'no-store');
  headers.delete('etag');
  const out = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  return new HTMLRewriter().on('head', { element: (e) => e.append('<style>@media (max-width: 480px) { html { scrollbar-width: none; } }</style>', { html: true }) }).transform(out);
}
