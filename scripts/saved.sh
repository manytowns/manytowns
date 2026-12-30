# shellcheck shell=bash disable=SC2034
# What a town saves, and where. For backup.sh and restore.sh, which read this file in the engine's folder.

fail() {
  printf '%s: %s\n' "$(basename "$0" .sh)" "$*" >&2
  exit 1
}

for tool in docker python3 sha256sum; do
  command -v "$tool" >/dev/null || fail "install $tool first"
done
docker info >/dev/null 2>&1 || fail "Docker doesn't answer. Is it running, and may you use it?"

# A line of an .env file.
value() { sed -n "s/^$1=//p" "$2" | head -n 1; }

# The version in a package.json on standard input.
version_in() { sed -nE 's/^ *"version": *"([^"]+)".*/\1/p' | head -n 1; }

# Fills in what Compose says this town has: `project`, `databases` (services), `folders` (volumes with
# files), and `volume` (what Docker calls each of them). A game's own containers count too.
declare -A volume=()
read_town() {
  local said kind name real
  said="$(docker compose config --format json | python3 -c '
import json, sys
town = json.load(sys.stdin)
print("project", town["name"], "-")
databases, folders = {}, set()
for name, service in sorted(town["services"].items()):
    for mount in service.get("volumes", []):
        if mount["type"] != "volume" or "source" not in mount:
            continue
        if mount["target"].startswith("/var/lib/postgresql"):
            databases[mount["source"]] = name
        else:
            folders.add(mount["source"])
for source, name in databases.items():
    print("database", name, town["volumes"][source]["name"])
for source in sorted(folders - set(databases)):
    print("folder", source, town["volumes"][source]["name"])
')" || fail "Docker Compose can't read this town (above). Run setup.sh first."
  databases=()
  folders=()
  while read -r kind name real; do
    case "$kind" in
      project) project="$name" ;;
      database) databases+=("$name") ;;
      folder) folders+=("$name") ;;
    esac
    volume[$name]="$real"
  done <<<"$said"
  ((${#databases[@]})) || fail "this town has no database"
}

# Which engine what is saved is from: the one that last ran, which isn't always the one in this folder.
# After a restore nothing has run yet, so restore.sh writes it down, with the image that was there then.
restored=runtime-data/restored
image_of_api() {
  local image
  # It prints an empty line when there is none.
  image="$(docker image inspect --format '{{.Id}}' "$project-api" 2>/dev/null)" || image=none
  printf '%s\n' "$image"
}
made_on() {
  local container
  container="$(docker compose ps --all --quiet api | head -n 1)"
  if [[ -n "$container" ]]; then
    docker cp "$container:/app/packages/api/package.json" - | tar -xOf - | version_in
  elif [[ -f "$restored" && "$(value image "$restored")" == "$(image_of_api)" ]]; then
    value engine "$restored"
  elif [[ "$(image_of_api)" != none ]]; then
    docker run --rm --network none --entrypoint cat "$project-api" /app/packages/api/package.json | version_in
  else
    version_in <packages/api/package.json
  fi
}

has_volume() { docker volume inspect "${volume[$1]}" >/dev/null 2>&1; }

# Runs a command in a small container that has one volume at /files, and nothing else.
with_files() {
  docker run --rm --interactive --network none --user root --entrypoint sh \
    --volume "${volume[$1]}:/files" postgres:17-alpine -c "$2"
}

# Runs a command in a running database's container, which knows its own $user and $database.
in_database() {
  docker compose exec -T "$1" sh -c \
    'user="${POSTGRES_USER:-postgres}"; database="${POSTGRES_DB:-$user}"; '"$2"
}

# Starts one database by itself. While an empty one is made it answers inside its container already, and
# then stops once more: so this asks over the network, where it answers only when it is done.
start_database() {
  local try
  docker compose up --detach --no-deps --no-recreate "$1" >/dev/null 2>&1 ||
    fail "$1 doesn't start. This says why: docker compose logs $1"
  for try in {1..90}; do
    ! in_database "$1" 'pg_isready -q -h 127.0.0.1 -U "$user"' </dev/null >/dev/null 2>&1 || return 0
    sleep 1
  done
  fail "$1 doesn't answer. This says why: docker compose logs $1"
}
