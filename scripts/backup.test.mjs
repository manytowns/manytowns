// Backs up and restores a very small town: a database, a volume with files and something called api.
// It needs Docker. Run it with `node --test scripts/backup.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const project = `backup-test-${randomBytes(4).toString("hex")}`;
const root = fs.mkdtempSync(join(tmpdir(), "backup-test-"));
const backups = join(root, "backups");
const compose = `services:
  api:
    image: postgres:17-alpine
    entrypoint: ["sleep", "infinity"]
    init: true
    volumes:
      - ./packages/api/package.json:/app/packages/api/package.json:ro
      - rooms:/data
  platform-db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: platform
      POSTGRES_DB: platform
      POSTGRES_PASSWORD: \${PLATFORM_DB_PASSWORD}
    volumes:
      - saved:/var/lib/postgresql/data
volumes:
  rooms:
  saved:
`;

/** A folder with the scripts in it, as the engine's is in a game. */
function town(name, password, { game = "mytown", version = "0.2.0" } = {}) {
  const at = join(root, name);
  fs.mkdirSync(join(at, "packages/api"), { recursive: true });
  fs.cpSync(fileURLToPath(new URL(".", import.meta.url)), join(at, "scripts"), { recursive: true });
  fs.writeFileSync(join(at, "docker-compose.yml"), compose);
  fs.writeFileSync(join(at, "packages/api/package.json"), `{\n  "version": "${version}"\n}\n`);
  fs.writeFileSync(
    join(at, ".env"),
    `GAME=${game}\nCOMPOSE_PROJECT_NAME=${project}\nPLAY_DOMAIN=play.${name}.example\nPLATFORM_DB_PASSWORD=${password}\n`,
  );
  return at;
}
const docker = (at, ...words) =>
  execFileSync("docker", ["compose", ...words], { cwd: at, encoding: "utf8", stdio: "pipe" });
const sql = (at, query) =>
  docker(at, "exec", "-T", "platform-db", ..."psql -U platform -Atc".split(" "), query).trim();
const inRooms = (at, command) => docker(at, "exec", "-T", "api", "sh", "-c", command).trim();
const start = (at) => {
  docker(at, "up", "--detach");
  for (let tries = 0; tries < 60; tries++) {
    const ready = "pg_isready -q -h 127.0.0.1 -U platform".split(" ");
    if (
      spawnSync("docker", ["compose", "exec", "-T", "platform-db", ...ready], { cwd: at })
        .status === 0
    )
      return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  throw new Error("the database doesn't start");
};
/** What a script says, and whether it went well. */
const run = (at, script, ...words) => {
  const { status, stdout, stderr } = spawnSync(join(at, "scripts", script), words, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { ok: status === 0, said: stdout + stderr };
};
const files = () => fs.readdirSync(backups).filter((name) => name.endsWith(".tar"));
const saved = ({ ok, said }) => {
  assert.ok(ok, said);
  return /^Saved: (\S+)/mu.exec(said)[1];
};

let first;
let backup;
before(() => {
  first = town("first", "one");
  start(first);
  sql(
    first,
    `create role reader login; create table people (name text); insert into people values ('Ada');
     grant select on people to reader`,
  );
  inRooms(first, "echo out > /data/lamp; chown 1000:1000 /data/lamp; chmod 640 /data/lamp");
  backup = saved(run(first, "backup.sh", backups));
});
after(() => {
  docker(first, "down", "--volumes", "--timeout", "1");
  fs.rmSync(root, { recursive: true, force: true });
});

const asItWas = (at) => {
  assert.equal(sql(at, "select name from people"), "Ada");
  assert.equal(sql(at, "select has_table_privilege('reader', 'people', 'select')"), "t");
  assert.equal(
    inRooms(at, "cat /data/lamp; stat -c '%u:%g %a' /data/lamp; ls /data"),
    "out\n1000:1000 640\nlamp",
  );
};

test("a backup leaves the town running, and only its owner can read it", () => {
  assert.equal(sql(first, "select 1"), "1");
  assert.equal(fs.statSync(backup).mode & 0o077, 0);
  assert.deepEqual(fs.readdirSync(backups), files());
});

test("a town comes back as it was, and what it was before is kept", () => {
  sql(first, "update people set name = 'Gone'; create table later (n int)");
  inRooms(first, "rm /data/lamp; echo new > /data/later");
  const { ok, said } = run(first, "restore.sh", "--yes", backup);
  assert.ok(ok, said);
  assert.match(said, /Now run start\.sh/u);
  assert.equal(docker(first, "ps", "--quiet"), "");
  start(first);
  asItWas(first);
  assert.equal(sql(first, "select to_regclass('later') is null"), "t");

  const before = /^The town as it is now: (\S+)/mu.exec(said)[1];
  assert.ok(run(first, "restore.sh", "--yes", "--no-copy", before).ok);
  start(first);
  assert.equal(sql(first, "select name from people"), "Gone");
});

test("a stopped town can be backed up, and stays stopped", () => {
  docker(first, "stop", "--timeout", "1");
  saved(run(first, "backup.sh", backups));
  assert.equal(docker(first, "ps", "--quiet"), "");
});

test("on another computer the keys come back, and what setup.sh made stays", () => {
  docker(first, "down", "--volumes", "--timeout", "1");
  const second = town("second", "two");
  // As Anytown has it.
  fs.mkdirSync(join(root, "keys"));
  fs.renameSync(join(second, ".env"), join(root, "keys/.env"));
  fs.symlinkSync("../keys/.env", join(second, ".env"));
  fs.appendFileSync(join(second, ".env"), "ONLY_HERE=yes\n");
  const { ok, said } = run(second, "restore.sh", "--yes", backup);
  assert.ok(ok, said);
  const keys = fs.readFileSync(join(root, "keys/.env"), "utf8");
  assert.match(keys, /^PLATFORM_DB_PASSWORD=one$/mu);
  assert.match(keys, /^PLAY_DOMAIN=play\.second\.example$/mu);
  assert.match(keys, /^ONLY_HERE=yes$/mu);
  assert.ok(fs.lstatSync(join(second, ".env")).isSymbolicLink());
  start(second);
  asItWas(second);
});

test("it starts the town only on the version the backup is from", () => {
  const started = join(root, "started");
  const script = join(root, "start.sh");
  fs.writeFileSync(script, `#!/bin/sh\ntouch ${started}\n`, { mode: 0o755 });
  const newer = town("newer", "one", { version: "0.3.0" });
  const { ok, said } = run(newer, "restore.sh", "--yes", "--no-copy", "--then", script, backup);
  assert.ok(ok, said);
  assert.match(said, /write v0\.2\.0 in engine\.sh/u);
  assert.equal(fs.existsSync(started), false);
  assert.ok(run(first, "restore.sh", "--yes", "--no-copy", "--then", script, backup).ok);
  assert.equal(fs.existsSync(started), true);
});

test("nothing changes with a wrong or damaged file, or without a yes", () => {
  start(first);
  const refused = (words, why, at = first) => {
    const { ok, said } = run(at, "restore.sh", ...words);
    assert.equal(ok, false);
    assert.match(said, why);
    asItWas(first);
  };
  refused([backup], /add --yes/u);
  refused(["--yes", join(root, "nothing.tar")], /there is no/u);
  refused(
    ["--yes", backup],
    /backup of mytown, and this town is other/u,
    town("other", "one", { game: "other" }),
  );
  const whole = fs.readFileSync(backup);
  const broken = join(backups, "broken.tar");
  fs.writeFileSync(broken, whole.subarray(0, whole.length / 2));
  refused(["--yes", broken], /not a whole backup|damaged/u);
  const at = whole.indexOf("PGDMP") + 200;
  whole[at] ^= 255;
  fs.writeFileSync(broken, whole);
  refused(["--yes", broken], /damaged/u);
  fs.rmSync(broken);
});

test("old backups go when asked, and nothing else", () => {
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  const others = [`${project}-notes.tar`, "other-2026-01-01-000000.tar"];
  for (const name of others) fs.writeFileSync(join(backups, name), "");
  const mine = files().filter((name) => !others.includes(name));
  for (const name of files()) fs.utimesSync(join(backups, name), old, old);
  const fresh = saved(run(first, "backup.sh", "--keep-days", "7", backups));
  assert.ok(mine.length > 1);
  assert.deepEqual(files().sort(), [...others, fresh.slice(backups.length + 1)].sort());
});

test("before an update it makes one, and otherwise none", () => {
  // A backup is named after its second, and the last one was made just now.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  const before = (at) => run(at, "backup.sh", "--before-update");
  const newer = town("update", "one", { version: "0.3.0" });
  for (const at of [first, newer])
    fs.appendFileSync(join(at, ".env"), `BACKUP_FOLDER=${backups}\n`);
  assert.deepEqual(before(first), { ok: true, said: "" });
  const made = saved(before(newer));
  assert.ok(made.startsWith(backups));

  // A restored town is on the backup's version until it starts.
  assert.ok(run(newer, "restore.sh", "--yes", "--no-copy", made).ok);
  assert.match(before(newer).said, /from engine 0\.2\.0 to 0\.3\.0/u);

  docker(first, "down", "--volumes", "--timeout", "1");
  assert.deepEqual(before(newer), { ok: true, said: "" });
});

test("a backup never goes in the town's own folder", () => {
  const { ok, said } = run(first, "backup.sh", join(first, "backups"));
  assert.equal(ok, false);
  assert.match(said, /outside/u);
});
