#!/usr/bin/env bash
# Puts everything a town has saved in one file: accounts, characters, maps, pictures and keys. People can
# go on playing. A town that is stopped works too, and stays stopped.
#
#   scripts/backup.sh [--keep-days 7] [folder]
#
# The folder is ~/town-backups unless you name another. With --keep-days, this town's backups that are
# older go once the new one is done. Whoever has the file has the accounts and the keys: keep it safe.
# restore.sh puts it back. See "Looking after it" in docs/running.md.
set -euo pipefail
umask 077

usage() {
  echo "usage: backup.sh [--keep-days 7] [folder]" >&2
  exit 1
}
to=""
keep_days=""
from="$PWD"
while (($#)); do
  case "$1" in
    --keep-days)
      keep_days="${2:-}"
      [[ "$keep_days" =~ ^[1-9][0-9]{0,3}$ ]] || usage
      shift
      ;;
    -*) usage ;;
    *)
      [[ -z "$to" && -n "$1" ]] || usage
      to="$1"
      ;;
  esac
  shift
done
[[ -n "$to" ]] || to="${HOME:?name a folder for the backup}/town-backups"
[[ "$to" == /* ]] || to="$from/$to"

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source=scripts/saved.sh
source scripts/saved.sh
[[ -f .env ]] || fail "there is no .env here: run setup.sh first"
read_town

# Not in the game's folder or the engine's, which are copied, built and committed.
to="$(realpath -m "$to")"
for ours in "$(pwd -P)" "$(dirname "$(realpath .env)")"; do
  [[ "$to/" != "$ours/"* ]] || fail "choose a folder outside $ours, because what is in there gets copied"
done
for name in "${databases[@]}"; do
  has_volume "$name" || fail "nothing is saved in $name yet: run start.sh first"
done
mkdir -p "$to"

# Everything is made in here, and moved out when it is whole.
backup="$project-$(date +%Y-%m-%d-%H%M%S)"
work="$(mktemp -d "$to/.$backup.XXXXXX")"
parts="$work/parts"
mkdir "$parts"
started=()
finish() {
  rm -rf -- "${work:?}"
  ((!${#started[@]})) || docker compose stop "${started[@]}" >/dev/null 2>&1 || true
}
trap finish EXIT
trap 'exit 1' INT TERM HUP

# Which engine the data is from: the one that last ran, which isn't always the one in this folder.
made_on() {
  local container
  container="$(docker compose ps --all --quiet api | head -n 1)"
  if [[ -n "$container" ]]; then
    docker cp "$container:/app/packages/api/package.json" - | tar -xOf - | version_in
  elif docker image inspect "$project-api" >/dev/null 2>&1; then
    docker run --rm --network none --entrypoint cat "$project-api" /app/packages/api/package.json | version_in
  else
    version_in <packages/api/package.json
  fi
}

# The databases go first. Files are added before a database names them, so all that it names is there.
for name in "${databases[@]}"; do
  if [[ -z "$(docker compose ps --status running --quiet "$name")" ]]; then
    started+=("$name")
    start_database "$name"
  fi
  printf 'Copying %s.\n' "$name"
  # Who may do what is kept apart from the database itself. Its owner is made with it.
  owner="$(in_database "$name" 'printf %s "$user"' </dev/null)"
  in_database "$name" 'pg_dumpall --roles-only -U "$user"' </dev/null |
    sed -E "/^(CREATE|ALTER) ROLE \"?$owner\"?[ ;]/d" >"$parts/$name.roles"
  in_database "$name" 'pg_dump --format=custom --create -U "$user" "$database"' </dev/null >"$parts/$name.dump"
done
for name in "${folders[@]}"; do
  has_volume "$name" || continue
  printf 'Copying %s.\n' "$name"
  with_files "$name" 'tar -C /files --numeric-owner -czf - .' </dev/null >"$parts/$name.tar.gz"
done
cp .env "$parts/env"
engine="$(made_on)"
[[ -n "$engine" ]] || fail "can't tell which engine version this town is on"
printf 'format=1\ngame=%s\nengine=%s\nmade=%s\n' \
  "$(value GAME .env)" "$engine" "$(date '+%Y-%m-%d %H:%M %Z')" >"$parts/about"
(cd "$parts" && sha256sum -- * >../sums)
mv "$work/sums" "$parts/sums"

tar -C "$parts" -cf "$work/whole.tar" .
mv -n "$work/whole.tar" "$to/$backup.tar"
[[ ! -e "$work/whole.tar" ]] || fail "$to/$backup.tar is there already"
if [[ -n "$keep_days" ]]; then
  day='[0-9][0-9]'
  find "$to" -maxdepth 1 -type f -mmin "+$((keep_days * 1440))" \
    -name "$project-20$day-$day-$day-$day$day$day.tar" -delete
fi
printf 'Saved: %s (%s)\n' "$to/$backup.tar" "$(du -h "$to/$backup.tar" | cut -f 1)"
