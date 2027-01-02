# A directory without a town

Manytowns can keep a directory without running a playable town. Towns run the engine in their own
game repositories and on their own hosts. A directory does not start, stop or update them. It holds
public discovery records and private setting inquiries. It has no player entry room, character editor,
game server, maps, avatar service or NPC supervisor.

The coordinator uses the existing discovery protocol:

1. `/settings.json` names each published setting and the HTTPS origin of its list keeper.
2. The keeper serves `/worlds.json`. A town reports only its address; the keeper reads `/world.json`
   from that address and checks the setting and public status itself.
3. A town reads its setting's list and keeps its last successful copy when the keeper is down.

The coordinator also keeps `/worlds.json` for towns with no setting. It never registers itself as a
town and has no `/world.json`. A setting's keeper can remain a town using `site.worldLists.keepsList`.
Set `site.worldLists.directory` in each game's configuration to this directory's public origin. Set
`settingHome` only when deliberately bypassing directory lookup. See [Other worlds](running.md#other-worlds).

Discovery is not a grant to travel, sign in, read a paper or administer a town. Existing staff choices,
world keys, crossing passes, room tokens and each town's server checks remain authoritative. Keep every
town's database, secrets, sign-in configuration, map volume and mutable game state separate. No town
gives its database URL, admin token, proxy assertion or room-token secret to the directory. A shared
identity provider is possible only through its existing OIDC and forward-auth contracts, with separate
client and assertion credentials for each installation.

## Run the coordinator

Use a separate checkout of the engine and a separate Compose project. Do not combine this file with
`docker-compose.yml`, `docker-compose.blank.yml` or a game's overrides:

```bash
bash scripts/gen-coordinator-env.sh .env.coordinator
# Edit .env.coordinator: public HTTPS origin and PLATFORM_ADMIN_EMAILS.
docker compose --env-file .env.coordinator -p directory -f docker-compose.coordinator.yml build
docker compose --env-file .env.coordinator -p directory -f docker-compose.coordinator.yml up -d
```

The only long-running services are `coordinator-db` and `coordinator`. The one-shot `coordinator-init`
applies the existing engine schema to a **new, empty coordinator database**, then configures the same
restricted runtime login as the town API. It creates no world, hub or room. Its separate migration
marker refuses a town database or any unrelated populated schema. The owner password belongs only to
the database and initializer; the HTTP service receives the runtime password. Keep both stable across
restarts. Use URL-safe random passwords from the generator.

The HTTP service binds to `127.0.0.1:3100` by default. Only `/healthz`, directory pages and feeds, theme
assets, notices and public inquiry forms are public. `/manager/` redirects signed-in staff to the
directory tools. Staff can publish settings and moderate the list; GMs can read it. Staff and GMs can
handle inquiries. No other game management pages exist here.

### HTTPS and staff sign-in

Put the existing Authentik forward-auth gateway in front of this loopback service. Use the same
trusted ingress pattern as the town stack:

- Send only `/manager` and its descendants through Authentik forward-auth. Route the outpost's
  `/outpost.goauthentik.io/` paths to that outpost, including its sign-out endpoint.
- Strip client-supplied `X-Authentik-*` and `X-Manytowns-Proxy-Assertion` headers. Copy identity only from
  successful forward-auth, then **overwrite** the assertion with this coordinator's
  `PROXY_ASSERTION_TOKEN`. Never accept identity assertions from a town or the public browser.
- Keep the raw service port private. Configure the outpost's external host as the exact
  `COORDINATOR_PUBLIC_URL`, and restrict its application to the intended directory staff.
- Browser writes must have the coordinator's Origin (or same-origin Referer when Origin is absent).
  The existing manager guard checks this before player provisioning and permission refresh.

The standalone file deliberately does not provision a public host or an identity provider. Configure
the gateway using the existing hosting contract; without it the public directory works and manager
requests return 401. `PLATFORM_ADMIN_EMAILS` bootstraps staff only from a verified forward-auth identity.
Do not send assertion headers from a browser to work around sign-in.

## Independent town hosts

A game continues to build and start the reusable engine through its own setup/start scripts. Its
`GAME`, theme, templates and entry room come from that game. The engine's environment generator leaves
`START_ROOM_URL` empty; it supplies no town. Give every host its own Compose project, private keyring,
database, map/game volumes and HTTPS origins. Each host can upgrade its engine pin independently.

For two towns of a setting, publish the setting's keeper origin in this coordinator, configure both
towns with the same setting id and directory origin, and explicitly make each town public on Other
worlds. The keeper verifies their reports; only its staff can mark them official. No automatic trust
is added by publishing a record.

## Restart and upgrade

Back up the coordinator database and its private keyring using your site's approved backup process.
Do not copy a town's accounts or environment into it. Pin the engine revision or image before an
upgrade, read its migration notes, build the new image and run `up -d` with the same Compose project
and environment. The initializer is safe to repeat and the database volume keeps the directory and
inquiries. Restarting or upgrading the coordinator does not restart a town. A town upgrade does not
change this database. Do not downgrade a migrated database without restoring its matching backup.

## Isolated verification

Use disposable Postgres 17 services and fresh synthetic data only. The API suite includes
`test/coordinator.test.ts`: coordinator-only startup, empty playable state, no game endpoints,
restricted database login, forged identity and cross-origin rejection, persistent directory state and
refusal of an unrelated database. Set `DATABASE_URL` to the disposable cluster before running it.

For real multi-host checks, use the exact paired engine and game branch revisions, separate game
folders, database clusters, state volumes and localhost origins. Explicitly point the games at the
local directory so no finder can call the default public directory. Check both reports, discovery
through the setting keeper, local character/paper/room isolation, rejection of cross-town credentials,
and restart/upgrade retention. Run the same checks with current `main` merged into a temporary
integration checkout. Report those refs and actual results; the contract suite alone does not prove
the paired game works.

The repeatable process harness is `packages/api/tools/verify-hosting.ts`. Build the play runtime with
`(cd rpgjs && npm run build)`, then give it three **different disposable loopback Postgres clusters**
and two independently configured local copies of a game. Each game's settings must name
`http://directory.localhost:33160` as its coordinator. Install each engine checkout's dependencies and
generate its ignored avatar catalog first. For example:

```bash
HOSTING_DIRECTORY_DATABASE_URL=postgres://platform:test@localhost:5540/platform \
HOSTING_TOWN_A_DATABASE_URL=postgres://platform:test@localhost:5541/platform \
HOSTING_TOWN_B_DATABASE_URL=postgres://platform:test@localhost:5542/platform \
HOSTING_DIRECTORY_PORT=33160 \
HOSTING_GAME_A=/tmp/engine/games/town-one/src/game.ts \
HOSTING_GAME_B=/tmp/engine/games/town-two/src/game.ts \
HOSTING_INITIAL_ENGINE_ROOT=/tmp/previous-engine \
HOSTING_UPGRADE_ENGINE_ROOT=/tmp/engine \
HOSTING_PLAY_RUNTIME=/tmp/engine/rpgjs/dist/server/node.js \
pnpm --filter @manytowns/api exec tsx tools/verify-hosting.ts
```

It creates only a new `manytowns_hosting_probe` database in each cluster and refuses to overwrite an
existing one. It removes those databases and stops its own processes when done. The process-local
`.localhost` aliases resolve to loopback; authentication and discovery validation run unchanged.
The isolated test uses the repository's synthetic prop/appearance manifests, direct asserted staff
requests on private loopback API ports, and real HTTP discovery through a local ingress. It does not
test public TLS, a real identity provider, avatar rendering, map publication or a browser playthrough.
