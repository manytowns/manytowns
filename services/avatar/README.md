# Avatar compositor operations

Shared LPC composition code and the creator catalog are owned by
`packages/avatar-media/`. This service is their HTTP/cache consumer; its image
copies the canonical tools and catalog to `/app` without maintaining source
copies here or under the API.

The public avatar PNG and provenance endpoints are read-only. Rendering endpoints
(`/derive`, `/preview`, and `/item-preview`) and the policy-lease invalidation
endpoint (`/invalidate-policy`) require the raw
`AVATAR_INTERNAL_TOKEN`; the API validates catalog selections and supplies that
token over the internal Docker network. The same dedicated token authenticates
the compositor's appearance self-heal read back to the API; the avatar container
must never receive `ADMIN_API_TOKEN`. Never put either credential in browser code.

A figure's other moves (`char-<id>-moves.png`: swing, stab, shoot, cast, fall, sit, gesture, run) are
drawn when first asked for, kept beside its walking sheet and deleted with it. A piece with no art
for a move borrows it from the body or is left out, so an outfit always gets a sheet. Clothes that
were never drawn running walk faster. Under the moves are eight faces, each only the part that
changes, which the game lays over the head. A head or skin a face wasn't drawn for has none.
Whoever changes this layout raises `MOVES_VERSION`, so that kept sheets are drawn again.

Somebody with a wheelchair (a layer like any other) sits in it on both sheets: in every move of the
arms too, and only a bench or a fall takes them out of it. Clothes with no art for sitting are shown
to the waist. What people
hold in a fight (`held-<name>.png`) is the same for everybody and kept in memory. There is no gun in
the library and none is drawn. Both kinds carry provenance.

The compositor caps JSON requests with `AVATAR_MAX_REQUEST_BYTES` (default
262144), bounds renders with `AVATAR_MAX_CONCURRENT_RENDERS` (default 2; others wait up to 8 seconds for their turn), and
bounds public readers with `AVATAR_MAX_CONCURRENT_PUBLIC_GETS` (default 32).
Sockets and API reads have explicit timeouts. Public cache validation is reused
for a bounded TTL. A newly derived cache permits one numeric `?v=` binding, but
later arbitrary version changes cannot bypass that TTL and amplify internal API
traffic. Policy-aware URLs instead carry a character-bound HMAC version with a
monotonic per-character generation; only a correctly signed newer generation
forces an immediate effective-appearance refresh, so replaying older valid URLs
cannot bypass the bounded lease. Eager and cold-start disk snapshots remain
policy-unbound until one authoritative API read succeeds; a failed policy refresh
stays fail-closed for signed, numeric, and bare URL forms. Authenticated
invalidation clears leases without deleting PNGs, and an epoch fence makes
in-flight lazy reads retry instead of reinstalling pre-invalidation state. Once
authoritatively bound, a complete provenance-valid snapshot remains available
during a later transient outage. The validation/negative cache is capped by
`AVATAR_MAX_VALIDATION_CACHE_ENTRIES`.

`/readyz` intentionally scans the complete cache and hydrated asset authority.
The current Compose healthcheck runs it every 30 seconds with a five-second
timeout. Monitor that cost as the cache grows; split the exhaustive audit from
the frequent readiness probe before volume scale can approach that timeout.

## A game's own parts

`GAME_CHARACTERS_ROOT` is the game's `characters` folder, mounted to read only. With it, the game's parts,
skins and builds are drawn beside the library's, and `/readyz` names a sheet that is missing. A figure that
wears one is drawn again when that part changes. Without it nothing is different.

## Local tests

The compositor and LPC provenance tests use the same pinned Pillow version as
the service image. Install it into a virtual environment, then run the explicit
compliance command (the default Node/Turbo test remains Python-independent):

```bash
python3 -m venv /tmp/avatar-test-venv
/tmp/avatar-test-venv/bin/python -m pip install -r services/avatar/requirements.txt
PATH="/tmp/avatar-test-venv/bin:$PATH" pnpm --filter @manytowns/wa-maps test:compliance
```

## Provenance-cache rollout gate

Existing avatar volumes may contain the historical PNG plus `.hash` pair but no
digest-bound `.provenance.json`. Such PNGs deliberately stop serving after the
compliance cutover. Before deploying the new server, run against the prepared
container and mounted production volume:

```bash
python /app/server.py --backfill-cache
python /app/server.py --check-cache
python /app/server.py --preflight
```

All three commands emit one JSON report. Deployment is gated on `failures: []`; any
nonzero exit blocks cutover. `--preflight` additionally checks the mounted LPC
assets, checked preprocessing manifest, API catalog, and private cache. The
token-protected `/readyz` endpoint applies the same offline gate; `/healthz`
remains a cheap liveness check. Backfill fetches each authoritative appearance from
the token-protected API, re-renders it, and writes the PNG, private freshness
hash, public provenance sidecar, and private lineage record. The check is offline
and verifies every cached PNG has a valid digest-bound sidecar, private lineage,
and freshness marker.

Public provenance intentionally contains attribution and license facts only.
Exact selected paths plus input and definition hashes are retained only in the
private `.lineage.json` cache record. Appearance data is not persisted there;
neither lineage nor appearance may be returned or logged.

Marker bodies are accepted only when
`packages/avatar-media/tools/process-undead-pack.py`'s atomic manifest
binds the raw digest/length and identity, crop, processor bytes/version, output
digest, and ULPC notice closure. Production mounts intentionally omit the raw
licensed pack: runtime verification therefore checks the trusted processor,
manifest, notice, and selected output bytes. When raw inputs are locally
available beside the ULPC tree, their bytes are verified as an additional gate.
