#!/usr/bin/env bash
# Local Postgres for running the app locally with real (not demo) storage. Usage:
#   scripts/local-db.sh up        # create or start the container, then apply migrations
#   scripts/local-db.sh migrate   # apply drizzle/*.sql migrations (drizzle-kit migrate)
#   scripts/local-db.sh psql      # open psql in the container
#   scripts/local-db.sh url       # print the DATABASE_URL (contains the password; do not paste it anywhere)
#   scripts/local-db.sh stop
# The connection URL (with a generated password) lives outside the repo in $GOOGLE_CONFIG_DIR
# (default ~/.config/coach-platform/database-url, mode 600). The port binds to 127.0.0.1 only.
# To use it: DATABASE_URL="$(scripts/local-db.sh url)" npm run dev   (real data needs coach sign-in set up).
set -euo pipefail

NAME=coach-platform-db
VOLUME=coach-platform-pgdata
PORT="${COACH_DB_PORT:-5433}"
CONFIG_DIR="${GOOGLE_CONFIG_DIR:-$HOME/.config/coach-platform}"
URL_FILE="$CONFIG_DIR/database-url"
cd "$(dirname "$0")/.."

url() {
  [[ -f "$URL_FILE" ]] || { echo "no $URL_FILE yet; run: scripts/local-db.sh up" >&2; exit 1; }
  cat "$URL_FILE"
}

wait_ready() {
  for _ in $(seq 1 60); do
    docker exec "$NAME" pg_isready -U coach -d coach -q && return 0
    sleep 1
  done
  echo "postgres did not become ready" >&2
  exit 1
}

migrate() {
  DATABASE_URL="$(url)" npx drizzle-kit migrate
}

case "${1:-}" in
  up)
    if docker container inspect "$NAME" >/dev/null 2>&1; then
      docker start "$NAME" >/dev/null
    else
      if [[ -f "$URL_FILE" ]]; then
        # Reuse the saved password so an existing volume still accepts it.
        password="$(sed -E 's#^postgres://coach:([^@]+)@.*#\1#' "$URL_FILE")"
      else
        password="$(openssl rand -hex 24)"
        mkdir -p "$CONFIG_DIR"
        (umask 077 && printf 'postgres://coach:%s@127.0.0.1:%s/coach\n' "$password" "$PORT" >"$URL_FILE")
      fi
      docker run -d --name "$NAME" --restart unless-stopped \
        -p "127.0.0.1:$PORT:5432" -v "$VOLUME:/var/lib/postgresql/data" \
        -e POSTGRES_USER=coach -e POSTGRES_DB=coach -e POSTGRES_PASSWORD="$password" \
        postgres:17 >/dev/null
    fi
    wait_ready
    migrate
    echo "local database ready on 127.0.0.1:$PORT (URL in $URL_FILE)"
    ;;
  migrate) migrate ;;
  psql) docker exec -it "$NAME" psql -U coach -d coach ;;
  url) url ;;
  stop) docker stop "$NAME" >/dev/null && echo stopped ;;
  *) sed -n '2,10p' "$0" >&2; exit 2 ;;
esac
