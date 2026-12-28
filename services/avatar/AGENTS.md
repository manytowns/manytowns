# Avatar Service Instructions

- This service is the LPC sprite compositor and derive/preview HTTP service used
  by the API.
- Shared compositor implementation, marker processing, and catalog generation
  belong to `../../packages/avatar-media/`; this service owns only HTTP/cache
  orchestration and consumes exact package inputs in its image.
- Keep the request/response shape for `/derive` and preview endpoints in sync
  with `packages/api/src/appearance.ts` and the API appearance routes.
- The service writes derived PNGs and metadata into its configured avatar data
  directory. Treat derived files as cache/build artifacts, not source.
- Every persisted `char-<uuid>.png` must have a private `.hash` freshness marker,
  a private digest-bound `.lineage.json` record, and a public digest-bound
  `.provenance.json` sidecar. Never serve an unbound PNG, never publish private
  lineage, and never put the appearance payload or API token in provenance or
  logs.
- Do not bypass catalog validation by calling compositor internals directly from
  user-supplied API payloads. The API-side catalog validation is the input
  security boundary.
- The avatar service authenticates both inbound render operations and outbound
  appearance self-heal reads with `AVATAR_INTERNAL_TOKEN`. It must never receive,
  read, or fall back to `ADMIN_API_TOKEN`.
