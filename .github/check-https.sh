#!/usr/bin/env bash
# Opens ResinHelm through Caddy as another device would: by name, over HTTPS,
# trusting only Caddy's root certificate. Set COMPOSE_FILE as for Compose.
# Made for Linux. On Windows, curl also needs --ssl-no-revoke, because Caddy's
# certificates don't say where to check whether they were revoked.
set -euo pipefail
root=/data/caddy/pki/authorities/local/root.crt
for _ in $(seq 20); do
  docker compose --profile https cp "caddy:$root" root.crt && break
  sleep 1
done
get() {
  curl --silent --show-error --cacert root.crt --retry 10 --retry-delay 1 --retry-all-errors \
    --resolve resinhelm.test:80:127.0.0.1 --resolve resinhelm.test:443:127.0.0.1 "$@"
}
get --fail https://resinhelm.test/api/v1/health
test "$(get --output /dev/null --write-out '%{http_code}' https://resinhelm.test/api/v1/printers)" = 401
test "$(get --output /dev/null --write-out '%{redirect_url}' http://resinhelm.test/)" = https://resinhelm.test/
rm root.crt
