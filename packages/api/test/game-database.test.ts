import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseUrl, startEngineDatabase } from "@manytowns/db";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startGameDatabase } from "../src/first-start/game-database.ts";

const name = `platform_test_game_${crypto.randomUUID().slice(0, 8)}`;
const url = Object.assign(new URL(databaseUrl()), { pathname: `/${name}` }).toString();
let admin: pg.Pool;
let pool: pg.Pool;
let migrations: string;

const write = (file: string, text: string) => writeFileSync(join(migrations, file), text);
const start = () => startGameDatabase({ url, migrations });
/** As the server, which signs in with fewer rights than the owner. */
async function asServer(text: string) {
  const client = await pool.connect();
  try {
    await client.query("begin; set local role manytowns_api_runtime");
    return (await client.query(text)).rows;
  } finally {
    await client.query("rollback");
    client.release();
  }
}
const hasTable = async (table: string) =>
  (await pool.query("select to_regclass($1) is not null as is", [table])).rows[0].is as boolean;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: databaseUrl() });
  await admin.query(`create database "${name}"`);
  pool = new pg.Pool({ connectionString: url });
}, 60_000);
afterAll(async () => {
  await pool.end();
  await admin.query(`drop database if exists "${name}"`);
  await admin.end();
});

describe("a game's own tables", () => {
  beforeAll(() => void (migrations = mkdtempSync(join(tmpdir(), "game-"))));
  afterAll(() => rmSync(migrations, { recursive: true }));
  beforeEach(() => write("0001_mills.sql", MILLS));
  const MILLS = `create table mill_sacks (id serial primary key, owner uuid references players(id), count integer not null);
--> statement-breakpoint
create view mill_totals as select sum(count) as total from mill_sacks;`;

  it("wait for the engine's", async () => {
    await expect(start()).rejects.toThrow("engine's own tables");
    await startEngineDatabase({ url });
  }, 60_000);

  const engineRights = async () =>
    (
      await pool.query(
        `select relname, relacl::text from pg_class
          where relnamespace = 'public'::regnamespace and relname not like 'mill%' order by 1`,
      )
    ).rows;

  it("are made once, and the server can use them", async () => {
    expect(await Promise.all([start(), start()]).then((ran) => ran.flat())).toEqual([
      "0001_mills.sql",
    ]);
    expect(await asServer("insert into mill_sacks (count) values (3) returning id, count")).toEqual(
      [{ id: expect.any(Number), count: 3 }],
    );
    expect(await asServer("select * from mill_totals")).toEqual([{ total: null }]);
    await expect(asServer("create table mine (id int)")).rejects.toThrow("permission denied");
  });

  it("keep narrower rights that a file gives itself, and leave the engine's alone", async () => {
    const before = await engineRights();
    write(
      "0002_ledger.sql",
      `create table mill_ledger (line text);
       grant select, insert on mill_ledger to manytowns_api_runtime;`,
    );
    expect(await start()).toEqual(["0002_ledger.sql"]);
    await asServer("insert into mill_ledger values ('one sack')");
    await expect(asServer("delete from mill_ledger")).rejects.toThrow("permission denied");
    expect(await engineRights()).toEqual(before);
    // The engine's next version finds its own database as it left it.
    await startEngineDatabase({ url });
  });

  it("stay as they were when a file fails", async () => {
    write("0003_wheel.sql", "create table mill_wheel (id int);");
    write("0004_wrong.sql", "create tabel oops (id int);");
    await expect(start()).rejects.toThrow("0004_wrong.sql: syntax error");
    expect(await hasTable("mill_wheel")).toBe(false);
    rmSync(join(migrations, "0004_wrong.sql"));
    expect(await start()).toEqual(["0003_wheel.sql"]);
    expect(await hasTable("mill_wheel")).toBe(true);
  });

  it("don't take a change to a file that ran, or its going", async () => {
    write("0001_mills.sql", `${MILLS} -- more`);
    await expect(start()).rejects.toThrow("0001_mills.sql changed after it ran");
    rmSync(join(migrations, "0001_mills.sql"));
    await expect(start()).rejects.toThrow("0001_mills.sql ran here before and is gone");
  });

  it("are missed when their folder is, as in a server built without it", async () => {
    await expect(startGameDatabase({ url, migrations: join(migrations, "none") })).rejects.toThrow(
      "ENOENT",
    );
  });
});
