#!/usr/bin/env bash
set -euo pipefail
umask 077
mkdir -p .cache
fixture=$(mktemp -d "$PWD/.cache/mediconnect-compose.XXXXXX")
project="mediconnect-smoke-$(openssl rand -hex 5)"
compose=(docker compose)
if ! "${compose[@]}" version >/dev/null 2>&1; then compose=(docker-compose); fi
stack=("${compose[@]}" --project-name "$project" -f compose.yaml -f deploy/compose.tls.yaml --profile app)
if [[ ${MEDICONNECT_SMOKE_FULL:-0} == 1 ]]; then stack+=(--profile documents --profile media); fi
cleanup() {
  "${stack[@]}" down >/dev/null 2>&1 || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT
export MEDICONNECT_TLS_DIRECTORY="$fixture"
export MEDICONNECT_POSTGRES_PASSWORD="$(openssl rand -hex 18)"
export APP_DATABASE_URL="postgresql://mediconnect:${MEDICONNECT_POSTGRES_PASSWORD}@postgres:5432/mediconnect"
export APP_JWT_SECRET="$(openssl rand -hex 32)"
export APP_ORIGINS=https://localhost:58443
export MEDICONNECT_API_IMAGE="$project-api:fixture"
export GRAFANA_ADMIN_PASSWORD="$(openssl rand -hex 24)"
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost'   -keyout "$fixture/privkey.pem" -out "$fixture/fullchain.pem" >/dev/null 2>&1

if [[ ${MEDICONNECT_SMOKE_FULL:-0} == 1 ]]; then
  export MEDICONNECT_MINIO_USER="$(openssl rand -hex 12)" MEDICONNECT_MINIO_PASSWORD="$(openssl rand -hex 24)"
  export APP_DOCUMENT_BUCKET=mediconnect-smoke APP_S3_ENDPOINT=http://minio:9000 APP_CLAMAV_HOST=scanner
  export APP_S3_ACCESS_KEY_ID="$MEDICONNECT_MINIO_USER" APP_S3_SECRET_ACCESS_KEY="$MEDICONNECT_MINIO_PASSWORD"
  export MEDICONNECT_TURN_SECRET="$(openssl rand -hex 32)" APP_TURN_URLS='turn:localhost:3478?transport=udp'
  export MEDICONNECT_SMOKE_SCANNER_DIRECTORY="$fixture/signatures"
  mkdir -m 755 "$MEDICONNECT_SMOKE_SCANNER_DIRECTORY"
  printf 'E98456DFE85656E471ADDF0C13EC096F:5:MediConnect.Harmless.QA.Fixture\n' > "$MEDICONNECT_SMOKE_SCANNER_DIRECTORY/only-tests.hdb"
  chmod 644 "$MEDICONNECT_SMOKE_SCANNER_DIRECTORY/only-tests.hdb"
  cat > "$fixture/scanner.yaml" <<'EOF'
services:
  scanner:
    command: [clamd, --config-file=/etc/clamav/clamd.conf]
    volumes:
      - ${MEDICONNECT_SMOKE_SCANNER_DIRECTORY}:/var/lib/clamav:ro
EOF
  stack+=(-f "$fixture/scanner.yaml")
  "${stack[@]}" build minio scanner
  "${stack[@]}" up --detach --wait minio scanner coturn prometheus grafana
fi

"${stack[@]}" build api migrate web
"${stack[@]}" up --detach --wait web worker
site=https://localhost:58443
request=(curl --silent --show-error --fail --cacert "$fixture/fullchain.pem")
"${request[@]}" "$site/" | grep -q '<title>'
"${request[@]}" "$site/api/ready" | grep -q '"ready"'
"${request[@]}" -H 'Origin: https://localhost:58443' -H 'X-MediConnect-Session: cookie' -H 'Content-Type: application/json'   -c "$fixture/cookies"   --data '{"name":"Synthetic Container Patient","email":"smoke@example.test","password":"synthetic-smoke-only","role":"PATIENT"}'   "$site/api/auth/register" | grep -q '"PATIENT"'
"${request[@]}" -b "$fixture/cookies" "$site/api/auth/me" | grep -q '"PATIENT"'
grep -q '^#HttpOnly_' "$fixture/cookies"
status=$(curl --silent --show-error --cacert "$fixture/fullchain.pem" --output /dev/null --write-out '%{http_code}' "$site/internal/metrics")
[[ "$status" == 404 ]]
"${stack[@]}" run --rm migrate | grep -q 'No pending migrations'
# Independent replica and recovery checks. Nginx still fronts the same isolated stack.
"${stack[@]}" exec -T api-replica node -e 'fetch("http://127.0.0.1:5001/api/ready").then(r=>process.exit(r.ok?0:1))'
# A replica restart must leave the durable session available through the edge.
"${stack[@]}" stop api-replica
"${request[@]}" --retry 4 --retry-delay 1 -b "$fixture/cookies" "$site/api/auth/me" | grep -q '"PATIENT"'
"${stack[@]}" up --detach --no-deps --wait api-replica
"${stack[@]}" exec -T api node -e 'const fs=require("node:fs");if(["prisma","@prisma/config"].some(x=>fs.existsSync("node_modules/"+x)))process.exit(1)'
printf '%s\n' 'Compose TLS smoke passed: migration replay, session continuity during replica stop and private metrics.'

if [[ ${MEDICONNECT_SMOKE_FULL:-0} == 1 ]]; then
  NODE_EXTRA_CA_CERTS="$fixture/fullchain.pem" node tests/deploy/production-journey.cjs
  "${stack[@]}" exec -T redis redis-cli ping | grep -q PONG
  "${stack[@]}" exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
  curl --silent --fail --retry 10 --retry-all-errors --retry-delay 1 http://127.0.0.1:53000/api/health | grep -q '"database": "ok"'
  "${stack[@]}" stop worker
  [[ $(docker inspect --format '{{.State.ExitCode}}' "$("${stack[@]}" ps -aq worker)") == 0 ]]
  "${stack[@]}" up --detach --no-deps --wait worker
  printf '%s\n' 'Full profile smoke passed: private documents, TURN listener, Redis, monitoring and graceful worker stop.'
fi

if [[ -n ${MEDICONNECT_SMOKE_PREVIOUS_API_IMAGE:-} ]]; then
  cat > "$fixture/rollback.yaml" <<'EOF'
services:
  api-replica:
    image: ${MEDICONNECT_SMOKE_PREVIOUS_API_IMAGE:?Set a previously built local API image}
EOF
  rollback=("${stack[@]}" -f "$fixture/rollback.yaml")
  "${rollback[@]}" up --detach --no-deps --wait api-replica
  awk -F'\t' '$1 ~ /^#HttpOnly_/ {print $6 "=" $7}' "$fixture/cookies" |
    "${rollback[@]}" exec -T api-replica node -e '
      const cookie = require("node:fs").readFileSync(0, "utf8").trim();
      fetch("http://127.0.0.1:5001/api/auth/me", { headers: { Cookie: cookie } })
        .then(async response => process.exit(response.ok && (await response.json()).user?.role === "PATIENT" ? 0 : 1));
    '
  "${request[@]}" --retry 4 --retry-delay 1 -b "$fixture/cookies" "$site/api/auth/me" | grep -q '"PATIENT"'
  "${stack[@]}" up --detach --no-deps --wait api-replica
  printf '%s\n' 'Local API image rollback passed: prior replica accepted the current session on the migrated database.'
fi
