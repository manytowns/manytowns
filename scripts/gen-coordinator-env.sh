#!/usr/bin/env bash
# A separate directory keyring; never read or overwrite a town's .env.
set -euo pipefail
umask 077
destination="${1:-.env.coordinator}"
[[ ! -e "$destination" ]] || { echo "Already exists: $destination" >&2; exit 1; }
secret() { openssl rand -hex 32; }
set -o noclobber
cat > "$destination" <<EOF
# Set the HTTPS origin and staff emails before starting outside localhost.
COORDINATOR_PUBLIC_URL=http://directory.localhost:3100
COORDINATOR_PORT=3100
COORDINATOR_DB_PASSWORD=$(secret)
COORDINATOR_API_DB_PASSWORD=$(secret)
PROXY_ASSERTION_TOKEN=$(secret)
PLATFORM_ADMIN_EMAILS=
BRAND_NAME=Manytowns
EOF
echo "Wrote $destination (mode 600). Keep it private."
