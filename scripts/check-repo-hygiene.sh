#!/usr/bin/env bash
# Repository hygiene for this public snapshot. Fails on:
#   - a tracked path containing any of the HYGIENE_PATTERNS strings, an .agents/ or skills/ folder, or a .jsonl file;
#   - a tracked file (as of HEAD) containing any of the strings;
#   - any commit in the history not authored and committed by the owner, carrying trailers, or with any of the strings
#     in its message.
# HYGIENE_PATTERNS is a repository secret (one case-insensitive string per line), kept out of the files and the CI
# logs so neither spells them out. It needs the full history (not a shallow clone). Locally, export the same list:
#   HYGIENE_PATTERNS="<one string per line>" bash scripts/check-repo-hygiene.sh
set -euo pipefail

OWNER_NAME="maddoxrjohnson"
OWNER_EMAIL="276825191+maddoxrjohnson@users.noreply.github.com"

cd "$(git rev-parse --show-toplevel)"
if [[ "$(git rev-parse --is-shallow-repository)" != "false" ]]; then
  echo "hygiene: shallow clone; fetch the full history first" >&2
  exit 2
fi
patterns="${HYGIENE_PATTERNS:-}"
if [[ -z "${patterns//[[:space:]]/}" ]]; then
  echo "hygiene: HYGIENE_PATTERNS is not set" >&2
  exit 2
fi
list="$(mktemp)"
trap 'rm -f "$list"' EXIT
printf '%s\n' "$patterns" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' >"$list"

# Everything git reports is read into variables first, so a git failure stops the script (set -e) instead of
# looking like a clean result.
files="$(git ls-files)"
commits="$(git log --format='%H%x09%an%x09%ae%x09%cn%x09%ce')"
content_hits="$(git grep -I -i -n -F -f "$list" | cut -d: -f1,2)" || [[ $? -eq 1 ]]

failed=0
report() {
  echo "hygiene: $1"
  failed=1
}

# Paths.
while IFS= read -r path; do
  [[ -n "$path" ]] && report "forbidden path: $path"
done <<<"$(grep -i -F -f "$list" <<<"$files" || true; grep -E '(^|/)(\.agents|skills)/|\.jsonl$' <<<"$files" || true)"

# File contents: where, never what.
while IFS= read -r hit; do
  [[ -n "$hit" ]] && report "forbidden string at $hit"
done <<<"$content_hits"

# Commits.
while IFS=$'\t' read -r sha an ae cn ce; do
  [[ -n "$sha" ]] || continue
  if [[ "$an" != "$OWNER_NAME" || "$ae" != "$OWNER_EMAIL" || "$cn" != "$OWNER_NAME" || "$ce" != "$OWNER_EMAIL" ]]; then
    report "commit $sha: not authored and committed by the owner"
  fi
  trailers="$(git log -1 --format='%(trailers:only)' "$sha")"
  if [[ -n "$trailers" ]]; then
    report "commit $sha: has trailers"
  fi
  message="$(git log -1 --format=%B "$sha")"
  if grep -q -i -F -f "$list" <<<"$message"; then
    report "commit $sha: forbidden string in the message"
  fi
done <<<"$commits"

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
echo "hygiene: clean ($(wc -l <<<"$files" | tr -d ' ') files, $(git rev-list --count HEAD) commits)"
