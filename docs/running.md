# Running Manytowns

## What runs

Docker starts it all from `docker-compose.yml`, with what a new game changes in
`docker-compose.blank.yml`.

| Part             | What it does                                            |
| ---------------- | ------------------------------------------------------- |
| `reverse-proxy`  | Sends each address to the right part                    |
| `game`           | The town people walk around in                          |
| `api`            | Papers, doors, characters, staff pages: everything else |
| `map-storage`    | Hands out the maps                                      |
| `npc-supervisor` | Moves the townspeople nobody is playing                 |
| `avatar`         | Draws the characters                                    |
| `authentik-*`    | Accounts, signing in, and the emails for both           |
| `platform-db`    | The game's database                                     |

It answers at four addresses, each in front of the one you chose: `play.`, `app.`, `maps.` and `auth.`.
An address that ends in `.localhost` works on your own computer only, and needs nothing set up.

## The first time

Copy Anytown and follow its README. You need Docker with Compose 2.24.4 or newer, git, Python 3 and
`openssl`. Its two scripts do the work:

- `setup.sh` fetches the engine into `engine/`, inside your game's folder, and writes `.env`, beside your
  settings, with every key to your game. Never share that file, and keep a copy somewhere safe.
- `start.sh` fetches the art characters are drawn from, builds everything and starts it. The first time
  takes ten minutes or more. The art is about 390 MB, takes about 920 MB of disk, and comes apart from the
  engine because its parts have licenses of their own.

**Don't change anything in `engine/`.** Your game is copied into it each time you start.

These work there:

```bash
docker compose ps            # what is running
docker compose logs -f api   # what one part is doing
docker compose down          # stop everything, and keep what is saved
```

`docker compose down -v` deletes it all: accounts, characters and maps.

## Adding to what runs

Your game can add containers, settings, sign-in and addresses without changing a file of the engine's. Put a
`compose.yml` in your game's folder. Compose lays it over the engine's when it comes last in `COMPOSE_FILE`
in `.env`:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.blank.yml:games/mytown/compose.yml
```

Paths in it start at the engine's folder, not at your game's. This one has some of everything:

```yaml
services:
  # A container of its own.
  mytown-clock:
    image: example/clock:1.0
    networks: [app]

  api:
    # A setting for the game's server.
    environment:
      MYTOWN_CLOCK_URL: http://mytown-clock
    labels:
      # One more fact about who is signed in (below).
      traefik.http.middlewares.authentik-fa.forwardauth.authResponseHeaders: "X-Authentik-Mytown-Id"
      # An address anybody can open without signing in.
      traefik.http.routers.mytown-gate.rule: "Host(`gate.example.com`)"
      traefik.http.routers.mytown-gate.entryPoints: "web"
      traefik.http.routers.mytown-gate.service: "platform-app"

  # Sign-in: more blueprints, and pictures for its pages.
  authentik-server: &sign-in
    environment:
      MYTOWN_SIGN_IN_SECRET: ${MYTOWN_SIGN_IN_SECRET:-}
    volumes:
      - ./games/mytown/blueprints:/blueprints/game:ro
      - ./games/mytown/sign-in:/web/dist/assets/game:ro
  authentik-worker: *sign-in
```

- `docker compose config` shows everything together before you start it.
- `docker-compose.blank.yml` brings signing up with an email address. A game with its own sign-in leaves it
  out, and sets `GAME` and `THEME` as it does.
- **An open address skips the sign-in for every page of the server.** Name only the paths you mean, with
  `&& PathPrefix(...)`, and have the game check who asks. Headers that start with `X-Authentik-` can't be
  trusted there: anybody can send them.
- Blueprints of your own go in `/blueprints/game`. `/blueprints/custom` is the engine's, and can't take new files.
- Blueprints in the folder are read as they change. To read one now:
  `docker compose exec authentik-worker ak apply_blueprint game/mine.yaml`.

**One more fact about who is signed in** needs the label above and a blueprint. The engine leaves a place for
it, called `manytowns-app-from-the-game`, and never writes over what you put there:

```yaml
version: 1
metadata:
  name: mytown-sign-in
entries:
  - model: authentik_providers_oauth2.scopemapping
    state: present
    identifiers:
      name: manytowns-app-from-the-game
    attrs:
      name: manytowns-app-from-the-game
      scope_name: ak_proxy
      expression: |
        mine = request.user.attributes.get("mytown_id")
        if not mine:
            return {}
        return {"ak_proxy": {"user_attributes": {"additionalHeaders": {"X-Authentik-Mytown-Id": str(mine)}}}}
```

The proxy throws away that header when a browser sends it, so behind the sign-in the server can trust it.

## A real address

Point the four addresses at your server. Compose answers in plain HTTP, and only to your own computer
until you change `HTTP_PORT` in `.env`. Put something in front of it that does HTTPS: browsers don't give
a page the microphone without it.

In `.env`, `TRUSTED_PROXIES` says where that something reaches Docker from, as address ranges with commas
between them. Anytown's `setup.sh` fills it in for something on the same computer. Without it, links in
emails start with `http://`, and the limits on sign-up count all your players as one.

Two games can run on one server. In the second one's `.env`, choose ports nobody else has: `HTTP_PORT`, such
as `127.0.0.1:8081`, and `PLATFORM_DB_PORT`, such as `5434`. A game on 0.1.1 or older can be the first one.

## Email

Nobody can confirm an account or reset a password until the site can send mail. Fill in the
`AUTHENTIK_EMAIL__` lines in `.env` with your mail provider's details, then run `start.sh`. For
[Resend](https://resend.com/docs/send-with-smtp), once your domain is verified there:

```bash
AUTHENTIK_EMAIL__HOST=smtp.resend.com
AUTHENTIK_EMAIL__PORT=587
AUTHENTIK_EMAIL__USERNAME=resend
AUTHENTIK_EMAIL__PASSWORD=your API key, with sending access only
AUTHENTIK_EMAIL__USE_TLS=true
AUTHENTIK_EMAIL__FROM=Mytown <hello@example.com>
SIGN_UP_MAILS_A_DAY=80
```

`SIGN_UP_MAILS_A_DAY` stops sign-up short of your provider's daily limit, so people can still reset a
password. Leave it out for no daily limit. If your host blocks port 587, Resend also answers at 2587.
Leave open and click tracking off: it changes the links, and your privacy page would have to say so.

Send yourself one, in `engine/`:

```bash
docker compose exec authentik-worker ak test_email you@example.com
```

## Log in with Discord or Google

Where people sign up with an email address, they can also log in with Discord, Google or both. Each appears
once its two lines in `.env` are filled in. You register your town with the service first, which is free:

| Service | Where to register                                                        | Return address                                               |
| ------- | ------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Discord | [Your applications](https://discord.com/developers/applications), OAuth2 | `https://auth.<your address>/source/oauth/callback/discord/` |
| Google  | [Your clients](https://console.cloud.google.com/auth/clients)            | `https://auth.<your address>/source/oauth/callback/google/`  |

Copy the return address exactly, with the slash at the end. At Google, choose "Web application", and publish
the app under Audience: until then, only the testers you name can use it. Then, in `.env`:

```bash
DISCORD_CLIENT_ID=the client ID
DISCORD_CLIENT_SECRET=the client secret
GOOGLE_CLIENT_ID=the client ID
GOOGLE_CLIENT_SECRET=the client secret
```

Say in your privacy notice that you use them, then run `start.sh`.

- The first time, people confirm that they are 18 or older. Their address has to be confirmed at the service.
- An address that already has an account here is never joined to it by itself. Its owner logs in the usual
  way, then connects the service on the Account page. They can remove it there too.
- The town keeps the person's number at the service and the email address, and throws away the rest.
- To stop using a service, empty its lines and run `start.sh`. People who came that way still get in with
  "Forgot password?".

## Looking after it

**Back up** the two databases, the maps and `.env` together, and try the copy once before you need it. In
`engine/`:

```bash
to=~/town-backup && mkdir -p "$to" && cp .env "$to"
docker compose exec -T platform-db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$to/game.sql"
docker compose exec -T authentik-db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$to/accounts.sql"
docker compose cp map-storage:/maps "$to/maps"
```

A backup still holds the accounts deleted after it was made. Throw old ones away, and if you ever restore
one, delete those accounts again.

**Delete an account** when a player writes to ask for it: check that they wrote from the account's own
address, then use Delete account on their page under Manage. Only a GM can.

**Update** after a backup: read what the new version says about updating, change `ENGINE_VERSION` in
your game's `engine.sh`, then run `setup.sh` and `start.sh`. Your keys stay.

## Working on the engine

This needs Node 24, pnpm, Python 3 and Docker.

```bash
pnpm install
docker run -d --name manytowns-test -p 5432:5432 \
  -e POSTGRES_DB=platform -e POSTGRES_USER=platform -e POSTGRES_PASSWORD=test postgres:17-alpine
export DATABASE_URL=postgres://platform:test@127.0.0.1:5432/platform
pnpm --filter ./packages/db test
```

`rpgjs` is a project of its own, with npm: `cd rpgjs`, then `npm ci` and `npm test`.
