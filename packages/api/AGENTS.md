# API Package Instructions

- This package is the Fastify system-of-record service. It serves the game Admin API,
  `/me` JSON endpoints, server-rendered character pages, the appearance creator,
  and what a game adds to them (`src/game/`).
- `src/world-registry.ts` is inside the map compiler's source closure
  (`COMPILER_SOURCE_CLOSURE_V1`) — the only file in this package that is. Editing
  it fails `packages/wa-maps/test/compiler-golden.test.ts` until the goldens are
  re-blessed in two commits; see `packages/wa-maps/AGENTS.md`. Nothing else here
  carries that obligation, so check before assuming an api change is closure-free.
- Identity for player-facing routes comes from Authentik forward-auth headers via
  `src/identity.ts`; trust them only when the constant-time
  `X-Manytowns-Proxy-Assertion` check also succeeds. Traefik overwrites that header
  after forward-auth. Direct service calls must never synthesize player identity.
- Session-authenticated browser mutation scopes must call `src/browser-origin.ts`
  after trusted proxy/header identity authentication but before DB-backed player
  provisioning, permission refresh, or authorization. Trust `Origin` when present,
  fall back to `Referer` only when `Origin` is absent, and reject missing or
  mismatched sources. Keep this scoped to browser form/API surfaces; never apply it
  globally to bearer-token, room-token, or other server-to-server routes. Keep every
  state-changing browser action on an unsafe HTTP method; GET, HEAD, and OPTIONS are
  intentionally exempt from this guard.
- The game server's routes (admin-api.ts) live at the API root by design. Do not add a path prefix to
  `/api/map` or `/api/room/access`.
- Admin API auth uses the raw `Authorization: <ADMIN_API_TOKEN>` value. Do not add
  a `Bearer` prefix.
- Appearance saves write `character_appearance`, then best-effort call the avatar
  service `/derive`. The avatar service also self-heals stale/missing PNGs through
  `/internal/appearance/:id`, which accepts only `AVATAR_INTERNAL_TOKEN`, never
  `ADMIN_API_TOKEN`; keep eager derive and lazy derive payloads in sync via
  `src/appearance.ts`.
- `src/woka.ts` must version dynamic texture URLs and ids by both appearance time
  and render schema. When avatar geometry/compositing changes, bump its public
  render URL version in lockstep with the avatar service cache schema.
- `../../runtime-data/world/lpc-collection.json` is generated release input, outside
  API source ownership. In a coordinated preview release, the host copy is ignored,
  release-owned state bound to the accepted manifest digest. Do not hand-edit,
  rsync, or replace it outside `activate-preview-release.sh`; the API image must be
  rebuilt and its exact embedded manifest verified before `back` resumes.
- `src/lpc-catalog.ts` is the appearance input security boundary. It consumes the
  tracked producer outputs under `../avatar-media/generated/`; no catalog copy is
  owned by API source. Client-submitted stems/colors must be validated against
  that generated catalog before they can reach the compositor.
- Tests use Vitest + a throwaway Postgres database named `platform_test_api`.
  A reachable admin database URL is required. The DB-backed contract suite has
  one discovered host, `test/api.test.ts`; `test/api/*.cases.ts` modules are
  imported by that host so they share one database/migration/app lifecycle. Do
  not rename a case module to `*.test.ts` without intentionally splitting that
  lifecycle.
