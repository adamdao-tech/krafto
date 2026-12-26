#!/usr/bin/env bash
# Spustí testy jedním příkazem, každou sadu na čisté databázi.
#   tests/spustit.sh              všechny sady
#   tests/spustit.sh kits flows   jen vybrané (název souboru bez _test.py)
#   tests/spustit.sh --server     jen připraví prostředí a nechá běžet server na http://127.0.0.1:8787
# Všechno běží v dočasné kopii repozitáře, takže místní databáze (.wrangler) ani .dev.vars se nezmění.
# Vypíše jen výsledek sad a nepovedené kontroly; celé výstupy nechá ve složce, kterou vypíše na konci.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
export WRANGLER_SEND_METRICS=false CI=1

[ -d node_modules ] || npm ci --no-fund --no-audit >/dev/null || { echo 'npm ci selhalo.'; exit 2; }
for p in 8787 8799; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then echo "Port $p je obsazený, nejdřív ukončete to, co na něm běží."; exit 2; fi
done

SUITES=()
SERVER=0
for a in "$@"; do
  if [ "$a" = --server ]; then SERVER=1; continue; fi
  a=${a%_test.py}; a=${a##*/}
  [ -f "tests/${a}_test.py" ] || { echo "Sada $a neexistuje. K dispozici: $(ls tests/*_test.py | sed 's|tests/||; s|_test.py||' | tr '\n' ' ')"; exit 2; }
  SUITES+=("$a")
done
if [ ${#SUITES[@]} -eq 0 ]; then for f in tests/*_test.py; do f=${f##*/}; SUITES+=("${f%_test.py}"); done; fi

W=$(mktemp -d "${TMPDIR:-/tmp}/krafto-testy.XXXXXX")
mkdir "$W/repo" "$W/log"
WRANGLER_PID=; MOCK_PID=
stop_server() { [ -n "$WRANGLER_PID" ] && kill -- "-$WRANGLER_PID" 2>/dev/null; [ -n "$WRANGLER_PID" ] && wait "$WRANGLER_PID" 2>/dev/null; WRANGLER_PID=; }
cleanup() { stop_server; [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null; rm -rf "$W/repo" "$W/state"; }
trap cleanup EXIT
trap 'exit 130' INT TERM

# Kopie včetně neuložených změn, bez ignorovaných souborů.
git ls-files -co --exclude-standard -z | while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\0' "$f"; done | tar --null -T - -cf - | tar -xf - -C "$W/repo"
ln -s "$ROOT/node_modules" "$W/repo/node_modules"
cd "$W/repo"
echo 'ADMIN_EMAILS=boss@x.cz' > .dev.vars
node - <<'JS' || exit 2
const fs = require('fs');
const src = fs.readFileSync('wrangler.jsonc', 'utf8')
  .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s || '')
  .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, s) => s || '');
const c = JSON.parse(src);
delete c.routes; delete c.ai; delete c.env;
Object.assign(c.vars, {
  ANTHROPIC_API_URL: 'http://127.0.0.1:8799/v1/messages', ANTHROPIC_API_KEY: 'sk-test-SECRET-123',
  STORAGE_LIMIT_MB: '1', MAIL_GLOBAL_DAILY: '4', REGISTER_PER_HOUR: '200', ALLOW_ADMIN_SIGNUP: '0', APP_URL: 'http://127.0.0.1:8787',
});
fs.writeFileSync('wrangler.mock.jsonc', JSON.stringify(c, null, 2));
JS

python3 tests/mock_claude.py > "$W/log/mock.txt" 2>&1 & MOCK_PID=$!
if ! npx wrangler d1 migrations apply krafto-db --local -c wrangler.mock.jsonc > "$W/log/migrace.txt" 2>&1; then
  echo 'Migrace selhaly:'; tail -20 "$W/log/migrace.txt"; exit 1
fi
cp -r .wrangler/state "$W/state"

start_server() {
  rm -rf .wrangler; mkdir .wrangler; cp -r "$W/state" .wrangler/state
  setsid npx wrangler dev -c wrangler.mock.jsonc --port 8787 --ip 127.0.0.1 --test-scheduled > "$1" 2>&1 & WRANGLER_PID=$!
  for _ in $(seq 120); do
    curl -s --noproxy '*' -o /dev/null -m 2 http://127.0.0.1:8787/api/config && return 0
    kill -0 "$WRANGLER_PID" 2>/dev/null || break
    sleep 0.5
  done
  echo 'Server se nespustil:'; tail -20 "$1"; return 1
}

if [ $SERVER = 1 ]; then
  start_server "$W/log/server.txt" || exit 1
  echo "Běží na http://127.0.0.1:8787 (kopie kódu: $W/repo). Ukončíte Ctrl+C."
  wait "$WRANGLER_PID"; exit 0
fi

BAD=0
for s in "${SUITES[@]}"; do
  start_server "$W/log/$s.server.txt" || { BAD=1; stop_server; continue; }
  t=$SECONDS
  NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost timeout 600 python3 "tests/${s}_test.py" > "$W/log/$s.txt" 2>&1; rc=$?
  stop_server
  good=$(grep -c '^OK' "$W/log/$s.txt"); fails=$(grep -c '^FAIL' "$W/log/$s.txt")
  if [ $rc -eq 0 ] && [ "$fails" -eq 0 ]; then
    echo "OK    $s  ($good kontrol, $((SECONDS - t)) s)"
  else
    BAD=1
    echo "CHYBA $s  ($good v pořádku, $fails nepovedených, kód $rc)"
    grep '^FAIL' "$W/log/$s.txt" | head -20 | sed 's/^/      /'
    grep -q '^Traceback' "$W/log/$s.txt" && tail -6 "$W/log/$s.txt" | sed 's/^/      /'
  fi
done
echo "Celé výstupy: $W/log"
exit $BAD
