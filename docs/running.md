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
`openssl`. Two of its scripts do the work:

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
- **A page of your game's own under `/chat`** opens inside the town, where the sign-in's cookie doesn't reach. It
  needs such an address too, on `${APP_DOMAIN}`, with each of its paths:
  ``Host(`${APP_DOMAIN}`) && (Path(`/chat/mill`) || Path(`/chat/mill.json`))``, and a `priority` of `200`. Anybody
  can then open those paths, so keep the page itself empty of secrets, and answer 401 to every request for data
  or a change where `engine.sessionOf(request)` is `null`.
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
emails start with `http://`, the limits on sign-up count all your players as one, and [visitors without an
account](a-game.md#without-an-account) are only counted all together.

Two games can run on one server. In the second one's `.env`, choose ports nobody else has: `HTTP_PORT`, such
as `127.0.0.1:8081`, and `PLATFORM_DB_PORT`, such as `5434`. A game on 0.1.1 or older can be the first one.

## Setting inquiries

A directory with `site.worldLists.keepsList` and no setting can offer a private inquiry form on a
published setting page. Staff enable it by supplying that setting's page content. Its chapter form is
at `/settings/<setting>/contact`; an optional organization form is at `/settings/<setting>/network`.
Only `POST /settings/<setting>/inquiries` is opened through the public proxy.

Requests go into **Manage → Setting inquiries**, on the app address. Only signed-in staff and GMs can
read them or change their status. Check that inbox: this feature does not send email or a notification.
Saving a status does not reply to the requester. Contact details stay in the database and private
staff pages; they are not in the public setting or world lists.

Forms require the play address as their browser source, a signed form token that expires after 30
minutes, bounded fields, and an empty spam-trap field. Repeating the same submitted form does not
create a second request. Rotating the proxy assertion secret expires open forms; saved requests stay.

The API limits each socket peer to 300 submissions an hour and its process to 600. These counters reset
when it restarts and are not shared across replicas. The public proxy adds a 30-per-minute peer limit
with a burst of 60. Behind an HTTPS proxy, many visitors can share one peer address and bucket. These
are generous backstops, not visitor-specific limits. Add those at your trusted outer proxy if needed,
after configuring which proxy addresses and forwarded headers it trusts. Do not take an arbitrary
client's `X-Forwarded-For` header as its identity.

## Mobile controls

The interaction prompt sits at the bottom on a phone. A game can suggest a thumb button opposite the
movement stick instead. To choose a default for this world, put one of these in `.env` and start again:

```bash
MOBILE_INTERACTION_LAYOUT=bottom
# Or: MOBILE_INTERACTION_LAYOUT=thumb
```

Leave it empty or unset to follow the game's choice. Without either, the bottom prompt is used.
Players can override the default in Settings, or choose to follow it again. Their choice is kept in
their browser for this world. The order is player choice, world default, game default, then the
engine's bottom prompt. Computers keep their usual keyboard controls.

## Voice

People near each other can talk, and see each other's camera. Without anything set up, their browsers call each
other directly. **Then each of them can find out the other's internet address**, which says roughly where they
live. To rule that out, put this in `.env` and start again:

```
DIRECT_CALLS=off
```

Voice then goes only through a voice server, which is [LiveKit](https://docs.livekit.io), and it is also better for
crowds. Run one, or rent one, and put `LIVEKIT_HOST`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` in `.env`, all three.
The address starts with `https://`. Players' browsers talk to it themselves.

| Direct calls | Voice server | What players have                                                                                   |
| ------------ | ------------ | --------------------------------------------------------------------------------------------------- |
| on           | none         | Direct calls. This is how it starts                                                                 |
| on           | yes          | The voice server, and direct calls while it doesn't answer                                          |
| off          | yes          | Only the voice server. While it doesn't answer nobody has voice, and whoever wants to talk reads so |
| off          | none         | No voice or cameras, and no buttons for them                                                        |

This is about the engine's own voice. A page of your game that opens calls by itself isn't covered. Without voice, the
page at `/about` still names it.

## Other worlds

To host the directory without running a playable town, see [A directory without a town](coordinator.md).

A player can walk from your world into one that somebody else hosts, and back. Each side decides for itself, on
**Other worlds** on the staff pages:

- **Our doors may lead there.** Draw a door in the map builder and pick that world as where it leads. The first
  time, a player is told who runs it, and has to say that they are 18 or older.
- **Its players may come in here.** They need no account with you. That world vouches for them, so choose with
  care. They come in with their character's name and look, as far as you have the same art. That much
  stays with the other world when they leave, also if they delete their account at home later.

For a way there and back, each of you lists the other. Only staff can change the list; GMs can read it. Take a
world off it, and its doors are shut and its players can't enter another room here. To put one guest out, ban them
like any player.

Both worlds need a real address with HTTPS and version 0.1.8 or later. On one computer, for trying it out, two
`.localhost` addresses do as well.

**Who may come in**, on the same page, is about players from other worlds only. They can need nothing more, a
password, or an invite link that you send them. Each of them gives it once. When you change the password, those who
came in with the old one are asked again.

### Being found

**Your world is private until you make it public.** A new one is in no list, and only people who know its address
can come. The button is on **Other worlds**, under "Is this world public?", and takes it off the list again too.

Once it is public, worlds of the same setting find it by themselves. Every two minutes your world tells whoever
keeps the list its address, and the list reads your page `/world.json`: the world's name, who runs it, how many
people are in it, and what guests need to come in. No player's name or address is in it. Others of the setting then
see your world in their Travel tab. A world without a setting stands in the list at manytowns.com, for anybody to
read. It needs an HTTPS address for that.

A private world can still have guests. Send them its invite link, or have another world open a door to it. Whoever
has its address can read `/world.json` too. While it is private, your world reads the list but says nothing about
itself.

- **Official or not** is for the people who run the setting. No world can say it of itself.
- **An official world's players** can go to an unofficial one from the Travel tab, when that one lets in "players
  from every official world". Nobody has to open a way first. To leave one world out, put it on your own list and
  tick neither box; to leave out all, turn the list in the Travel tab off.
- **When the list is down**, the last one holds, and doors and visits go on.

### Keeping the list for a setting

One world keeps it, usually the first official one. Set `keepsList: true` in its `site.worldLists`. Everybody can
read the list at `/worlds` on its `play.` address. On **Other worlds**, its staff get a page where they mark which
worlds are official and take others off. Then ask whoever keeps the directory at manytowns.com to put your setting
in it, or have every world of the setting name your address as `settingHome`.

The directory is the list kept by a world without a setting. Its staff add and remove settings on that same page, and
everybody can read them at `/settings` on its `play.` address. Each one is shown with the sign-in picture and logo of its
own home, fetched from there, so a setting that changes its look changes it here too. Staff can give it a picture
and lettering here instead, say what it is, link to a website about it, and add a notice in
small print, of which the lines after the first open with "Full credits". Its card can also have a picture for
phones, a panel, a font and colors of its own. A second, see-through picture can lie in front of each picture, in the same
shape. The two stay separate files, for art whose licenses don't allow putting it in one picture. A font needs its license beside it, which the page links to.

A setting that nobody can visit yet needs no address. The page then says "Coming soon" and has no links for it, and
worlds don't find it in the directory. Until "Show it to everybody" is ticked, only staff see it.

## A lighter world

For a place of your own beside a bigger game, such as a farm that a few players share. **Only you log in.** Everybody
else walks in with their character from a world that you let in, so there is no sign-up, no mail and no sign-in
server. It needs about 0.6 GB of memory where a full one needs 1.5 GB, and 3 programs fewer.

In Anytown's `settings.json`, set `"signIn": "host"` and name the `setting` of the bigger game. Then run `setup.sh`
and `start.sh` as usual, and log in with `HOST_PASSWORD` from `.env`.

1. On **Other worlds**, tick "Players from every official world may come in", or add only the worlds you want.
2. Make an invite link there and send it to your friends, or make the world public.

What to know:

- `HOST_PASSWORD` needs 16 characters or more. A new one logs you out everywhere. After 100 wrong ones in an hour,
  nobody can log in for the rest of it, but you stay in where you were.
- Your guests' own world vouches for them. When it is down, they can't come in.
- To put a guest out, ban them on the Players page.
- It needs three addresses with HTTPS: `play.`, `app.` and `maps.` ([A real address](#a-real-address)).
- A game with a sign-in of its own can't use this. A game without Anytown's scripts adds `docker-compose.light.yml`
  to `COMPOSE_FILE`, after `docker-compose.blank.yml`.
- A demo works here too: with [`visitors`](a-game.md#without-an-account) in your game, anybody can try it without an
  account, and there is still no sign-in server.
- To let people sign up later, set `"signIn": "email"` and fill in the mail settings. You keep your characters when
  you use the same email address.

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

**Back up** with one command, in your game's folder. A game copied from Anytown since 0.2.0 has it as `./backup.sh` too.

```bash
engine/scripts/backup.sh                                       # in ~/town-backups
engine/scripts/backup.sh --keep-days 7 /mnt/other-disk/towns   # elsewhere, without those older than a week
```

People can go on playing. It makes one file of everything a town saves: accounts, characters, maps, pictures, what
rooms remember, and the keys in `.env`. Containers of your game's own are in it too, when they keep things in volumes
of Docker's. If one of them is a database other than Postgres, stop the town first: a stopped town can be backed up.

- **Keep a copy on another computer.** One on the same disk is lost with it.
- **Keep it as safe as `.env`.** Whoever has the file has your players' accounts and your keys.
- **Your game's own folder isn't in it**, such as `settings.json` and `src/`. Keep that with git.
- A backup still holds the accounts deleted after it was made. Throw old ones away: `--keep-days` does.

**Before an update** `start.sh` makes one by itself, in a game copied from Anytown since 0.2.0. It does so when the version
in `engine.sh` is another than the town was last on. In an older copy, add this line before `docker compose build`:

```bash
[[ ! -f scripts/backup.sh ]] || scripts/backup.sh --before-update
```

These are never thrown away by themselves, unless you use `--keep-days` for the same folder. To have them elsewhere than in
`~/town-backups`, put `BACKUP_FOLDER=/mnt/other-disk/towns` in `.env`. Every backup without a folder of its own goes there
then.

For one every night at four, run `crontab -e` and add this line, with your own folders:

```
0 4 * * * /home/you/mytown/engine/scripts/backup.sh --keep-days 7 /mnt/other-disk/towns
```

**Restore** with one command too, or with `./restore.sh` where your game has it. Try it once before you need it:

```bash
engine/scripts/restore.sh ~/town-backups/mytown-2027-01-02-040000.tar
```

It checks the file, says what will happen and asks. Then it puts a copy of the town as it is now beside the backup,
stops the town and puts everything back. Then run `start.sh`, which `./restore.sh` does by itself. Accounts deleted
since the backup are back then, so delete them again. If the town as it is now is too broken to copy, add `--no-copy`.

- **On another computer:** put your game's folder there under the same name, run `setup.sh`, then restore. The keys
  come from the backup.
- **To go back to an older version:** restore the backup from before the update first, and change the version after. It
  leaves the town stopped and says which version to write in `engine.sh`. Then run `setup.sh` and `start.sh`.

**Delete an account** when a player writes to ask for it: check that they wrote from the account's own
address, then use Delete account on their page under Manage. Only a GM can.

**Update:** make a backup, unless your `start.sh` does. Read what the new version says about updating ([versions.md](versions.md)), change `ENGINE_VERSION` in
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
