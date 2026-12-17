# Shared by scripts/copy-db-to-neon.sh and scripts/psql-target.sh (sourced, not run). Turns a postgres:// url into libpq
# environment variables, so the url can reach a tool inside the coach-platform-db container through `docker exec -e
# NAME` (by name) and never sits on a command line. The caller defines die().

is_local_host() { [[ "$1" =~ ^(localhost|127\.0\.0\.1|::1|\[::1\]|/.*)$ ]]; }

# Percent-decoding for a url's parts; a backslash is doubled first so printf %b leaves it as it is.
pct_decode() { local s="${1//\\/\\\\}"; printf '%b' "${s//%/\\x}"; }

# Splits a postgres:// url into libpq environment variables (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE and the
# query parameters below), set in the calling shell. An unknown parameter is refused rather than silently dropped.
url_to_pgenv() {
  local url="$1" rest auth hostport query param key value
  unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGCHANNELBINDING PGOPTIONS PGCONNECT_TIMEOUT PGSSLROOTCERT PGTARGETSESSIONATTRS
  [[ "$url" =~ ^postgres(ql)?:// ]] || die "a database url must start with postgres:// or postgresql://"
  rest="${url#*://}"
  query=""
  if [[ "$rest" == *\?* ]]; then query="${rest#*\?}"; rest="${rest%%\?*}"; fi
  if [[ "$rest" == */* ]]; then export PGDATABASE; PGDATABASE="$(pct_decode "${rest#*/}")"; rest="${rest%%/*}"; fi
  if [[ "$rest" == *@* ]]; then
    auth="${rest%@*}"
    hostport="${rest##*@}"
    export PGUSER; PGUSER="$(pct_decode "${auth%%:*}")"
    if [[ "$auth" == *:* ]]; then export PGPASSWORD; PGPASSWORD="$(pct_decode "${auth#*:}")"; fi
  else
    hostport="$rest"
  fi
  if [[ "$hostport" =~ ^(.*):([0-9]+)$ ]]; then
    export PGHOST="${BASH_REMATCH[1]}" PGPORT="${BASH_REMATCH[2]}"
  elif [[ -n "$hostport" ]]; then
    export PGHOST="$hostport"
  fi
  if [[ -n "$query" ]]; then
    IFS='&' read -ra params <<<"$query"
    for param in "${params[@]}"; do
      key="${param%%=*}"
      value="$(pct_decode "${param#*=}")"
      case "$key" in
        sslmode) export PGSSLMODE="$value" ;;
        channel_binding) export PGCHANNELBINDING="$value" ;;
        options) export PGOPTIONS="$value" ;;
        connect_timeout) export PGCONNECT_TIMEOUT="$value" ;;
        sslrootcert) export PGSSLROOTCERT="$value" ;;
        target_session_attrs) export PGTARGETSESSIONATTRS="$value" ;;
        *) die "unsupported parameter in a database url: $key" ;;
      esac
    done
  fi
  export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}" PGAPPNAME="${PG_APP_NAME:-coach-platform-script}"
  # A remote server is reached over TLS with channel binding unless the url says otherwise.
  if [[ -n "${PGHOST:-}" ]] && ! is_local_host "$PGHOST"; then
    export PGSSLMODE="${PGSSLMODE:-require}" PGCHANNELBINDING="${PGCHANNELBINDING:-require}"
  fi
}

PGVARS=(PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGCHANNELBINDING PGOPTIONS PGCONNECT_TIMEOUT PGSSLROOTCERT PGTARGETSESSIONATTRS PGAPPNAME)
