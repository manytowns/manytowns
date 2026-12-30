#!/usr/bin/env bash
# Puts a town back as it was in a backup that backup.sh made. What is in the town now goes, after a copy
# of it is made beside the backup.
#
#   scripts/restore.sh [--yes] [--no-copy] [--then start.sh] ~/town-backups/mytown-2027-01-02-030000.tar
#
# --yes doesn't ask first. --no-copy makes no copy of the town as it is now, for when that can't be read
# any more. --then runs your game's start.sh at the end, unless the backup is from another engine version:
# then you choose the version first. See "Looking after it" in docs/running.md.
set -euo pipefail
umask 077

usage() {
  echo "usage: restore.sh [--yes] [--no-copy] [--then start.sh] backup.tar" >&2
  exit 1
}
yes=""
copy=true
then=""
file=""
from="$PWD"
while (($#)); do
  case "$1" in
    --yes) yes=true ;;
    --no-copy) copy="" ;;
    --then)
      then="${2:-}"
      [[ -n "$then" ]] || usage
      shift
      ;;
    -*) usage ;;
    *)
      [[ -z "$file" && -n "$1" ]] || usage
      file="$1"
      ;;
  esac
  shift
done
[[ -n "$file" ]] || usage
[[ "$file" == /* ]] || file="$from/$file"
[[ -z "$then" || "$then" == /* ]] || then="$from/$then"

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source=scripts/saved.sh
source scripts/saved.sh
[[ -f "$file" ]] || fail "there is no $file"
[[ -f .env ]] || fail "there is no .env here: run setup.sh first"
file="$(realpath "$file")"
beside="$(dirname "$file")"

parts="$(mktemp -d "$beside/.restore.XXXXXX")" || fail "copy the backup to a folder you can write in first"
begun=""
kept=""
finish() {
  local status=$?
  rm -rf -- "${parts:?}"
  [[ -n "$begun" && $status != 0 ]] || return 0
  printf '\nrestore: it stopped halfway, and the town is not running. The backup is as it was: run this again' >&2
  [[ -z "$kept" ]] || printf ',\nwith --no-copy. The town as it was before is in %s' "$kept" >&2
  printf '.\n' >&2
}
trap finish EXIT
trap 'exit 1' INT TERM HUP

# All of it is read before anything in the town changes.
tar -C "$parts" -xf "$file" 2>/dev/null && [[ -f "$parts/about" && -f "$parts/sums" && -f "$parts/env" ]] ||
  fail "$file is not a whole backup made by backup.sh"
(cd "$parts" && sha256sum --check --strict sums >/dev/null 2>&1) ||
  fail "$file is damaged. Take another backup."
[[ "$(value format "$parts/about")" == 1 ]] || fail "this backup is from a newer engine: update first"
game="$(value GAME .env)"
theirs="$(value game "$parts/about")"
[[ "$game" == "$theirs" ]] || fail "this is a backup of $theirs, and this town is $game. Both need the same name."
was="$(value engine "$parts/about")"
now="$(version_in <packages/api/package.json)"
read_town

anything=""
for name in "${databases[@]}"; do
  ! has_volume "$name" || anything=true
done

# A town has the same keys as its backup. On another computer setup.sh has made new ones, which don't fit
# what is saved: there the backup's come back, with whatever else you filled in. What setup.sh reads from
# settings.json stays as it is here.
new_keys=""
if [[ "$(value PLATFORM_DB_PASSWORD .env)" != "$(value PLATFORM_DB_PASSWORD "$parts/env")" ]]; then
  new_keys=true
  python3 - .env "$parts/env" >"$parts/new-env" <<'EOF'
import re, sys
ours = """GAME COMPOSE_PROJECT_NAME COMPOSE_FILE BRAND_NAME SHOW_POWERED_BY SETTING_PROPS PROTOCOL
PLAY_DOMAIN APP_DOMAIN MAPS_DOMAIN AUTH_DOMAIN START_ROOM_URL""".split()
here, backup = (
    {line.split("=", 1)[0]: line for line in open(path).read().splitlines() if re.match(r"[A-Za-z_]\w*=", line)}
    for path in sys.argv[1:]
)
print("# It holds the keys to the game: never share or commit it.")
print(*{**here, **backup, **{name: here[name] for name in ours if name in here}}.values(), sep="\n")
EOF
fi

printf 'This puts %s back as it was on %s, on engine %s.\n' "$game" "$(value made "$parts/about")" "$was"
if [[ -n "$anything" ]]; then
  printf 'Everything since then goes: characters, maps, letters and accounts. The town stops meanwhile.\n'
  if [[ -n "$copy" ]]; then
    printf 'First, a copy of the town as it is now is put in %s.\n' "$beside"
  else
    printf 'NO copy is made of the town as it is now.\n'
  fi
fi
[[ -z "$new_keys" ]] || printf 'The keys in .env become those in the backup.\n'
if [[ -z "$yes" ]]; then
  [[ -t 0 ]] || fail "nobody is here to ask: add --yes"
  read -r -p 'Type yes to go on: ' answer
  [[ "$answer" == yes ]] || fail "nothing was changed"
fi

if [[ -n "$anything" && -n "$copy" ]]; then
  said="$(scripts/backup.sh "$beside")" ||
    fail "the town as it is now can't be copied (above), so nothing was changed. To go on without: --no-copy"
  kept="$(sed -nE 's/^Saved: (.*) \([^)]*\)$/\1/p' <<<"$said")"
  printf 'The town as it is now: %s\n' "$kept"
fi

begun=true
printf 'Stopping the town.\n'
docker compose down --remove-orphans >"$parts/said" 2>&1 || { cat "$parts/said" >&2; exit 1; }
if [[ -n "$new_keys" ]]; then
  # In its place at once, so that there is never half a file. In Anytown the engine's is a link.
  keys="$(realpath .env)"
  cp "$parts/new-env" "$keys.new"
  mv "$keys.new" "$keys"
fi

# What the backup doesn't have wasn't there then, so it goes too.
for name in "${folders[@]}"; do
  if [[ ! -f "$parts/$name.tar.gz" ]]; then
    ! has_volume "$name" || docker volume rm "${volume[$name]}" >/dev/null
    continue
  fi
  printf 'Putting back %s.\n' "$name"
  has_volume "$name" || docker volume create --label "com.docker.compose.project=$project" \
    --label "com.docker.compose.volume=$name" "${volume[$name]}" >/dev/null
  with_files "$name" 'find /files -mindepth 1 -delete && tar -C /files --numeric-owner -xzf -' <"$parts/$name.tar.gz"
done
for name in "${databases[@]}"; do
  ! has_volume "$name" || docker volume rm "${volume[$name]}" >/dev/null
  [[ -f "$parts/$name.dump" ]] || continue
  printf 'Putting back %s.\n' "$name"
  start_database "$name"
  in_database "$name" 'psql -q -v ON_ERROR_STOP=1 -U "$user" -d postgres' <"$parts/$name.roles" >/dev/null
  # From template1, because a database can be called postgres, and none can be replaced from inside.
  in_database "$name" 'pg_restore --exit-on-error --clean --if-exists --create -U "$user" -d template1' \
    <"$parts/$name.dump"
  docker compose stop "$name" >/dev/null 2>&1
done
mkdir -p "$(dirname "$restored")"
printf 'engine=%s\nimage=%s\n' "$was" "$(image_of_api)" >"$restored"
begun=""

printf '\nThe town is as it was. Accounts deleted since the backup are back: delete them again.\n'
[[ -z "$kept" ]] || printf 'Once all is well, throw away the copy of how it was before: %s\n' "$kept"
if [[ "$was" != "$now" ]]; then
  printf '\nThe backup is from engine %s, and this is %s. The town is stopped, so choose:\n' "$was" "$now"
  printf -- '- To be on %s: run start.sh, which updates what was in the backup.\n' "$now"
  printf -- '- To be on %s: write v%s in engine.sh, then run setup.sh and start.sh.\n' "$was" "$was"
elif [[ -n "$then" ]]; then
  "$then"
else
  printf 'Now run start.sh.\n'
fi
