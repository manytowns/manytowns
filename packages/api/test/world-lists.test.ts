import { describe, expect, it } from "vitest";
import { createPasswordCheck, isInvite, type Gate } from "../src/crossing/gate.ts";
import { readWorlds } from "../src/crossing/finder.ts";
import { aboutWorld } from "../src/crossing/listed.ts";
import { isPublicAddress, readPublic } from "../src/crossing/read-public.ts";
import { aboutOtherWorld } from "../src/chat/rp-travel.ts";

describe("what a list may make this server ask", () => {
  it("is only the open internet", () => {
    for (const ip of ["93.184.215.14", "8.8.8.8", "2606:4700::1111"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    for (const ip of [
      ...["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1"],
      ...["0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1"],
      ...["::ffff:10.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001::1", "word"],
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("never a number, a plain http address or this computer", async () => {
    for (const address of [
      ...["https://127.0.0.1/world.json", "https://[::1]/world.json", "https://2130706433/"],
      ...["http://play.farm.example/world.json", "https://localhost/world.json"],
    ]) {
      await expect(readPublic(address), address).rejects.toThrow(/open internet/u);
    }
  });
});

describe("what a list says", () => {
  const farm = {
    ...{ address: "https://play.farm.example", name: "The farm", runBy: "Ada", lock: "open" },
    ...{ welcomesOfficial: true, people: 2, isOfficial: false, isUp: true },
  };
  it("is read as worlds, and whatever isn't one is left out", () => {
    const own = "https://play.mill.example";
    const worlds = [
      ...[farm, farm, null, "x", { ...farm, address: "http://play.farm.example" }],
      ...[
        { ...farm, address: "javascript:alert(1)" },
        { ...farm, address: `${farm.address}/x` },
      ],
      ...[
        { ...farm, address: "https://a.example", lock: "shut" },
        { ...farm, address: own },
      ],
    ];
    expect(readWorlds({ worlds }, own)).toEqual([farm, { ...farm, address: own }]);
    expect(() => readWorlds({}, own)).toThrow();
  });

  it("stays short and plain, whatever the other world wrote", () => {
    const about = aboutWorld({
      ...{ ...farm, name: "\u202eFarm\n\n of".padEnd(300, "x"), people: 1e12, runBy: 7 },
      ...{ lock: "nonsense", welcomesOfficial: "yes" },
    });
    expect(about.name).toHaveLength(80);
    expect(about.name).toMatch(/^Farm of/u);
    expect(about).toMatchObject({
      people: 9999,
      runBy: null,
      lock: "open",
      welcomesOfficial: false,
    });
    expect(aboutWorld({ ...farm, name: " " }).name).toBe("play.farm.example");
  });

  it("reads as one line in the Travel tab", () => {
    const row = { ...farm, lock: "password" as const, canWalk: true };
    expect(aboutOtherWorld(row)).toBe("Run by Ada · 2 there now · Needs a password");
    expect(aboutOtherWorld({ ...row, isUp: false, runBy: null, lock: "open" })).toBe("Closed now");
    expect(aboutOtherWorld({ ...row, people: null, lock: "open" })).toBe("Run by Ada");
  });
});

describe("the gate", () => {
  const gate = { inviteCode: "abcdefghijklmnopqrstuvwx", passwordHash: null } as Gate;
  it("knows its own invite only", () => {
    expect(isInvite(gate, gate.inviteCode!)).toBe(true);
    for (const code of [undefined, "", "abcdefghijklmnopqrstuvwy", "é".repeat(24)]) {
      expect(isInvite(gate, code), code).toBe(false);
    }
    expect(isInvite({ ...gate, inviteCode: null }, "")).toBe(false);
  });

  it("stops somebody who guesses, and only them, for an hour", async () => {
    let now = 0;
    const check = createPasswordCheck(() => now);
    const tries = await Promise.all(Array.from({ length: 12 }, () => check(gate, "bo", "x")));
    expect(tries.filter((answer) => answer === "wrong")).toHaveLength(10);
    expect(await check(gate, "bo", "x")).toBe("wait");
    expect(await check(gate, "ada", "x")).toBe("wrong");
    now = 61 * 60_000;
    expect(await check(gate, "bo", "x")).toBe("wrong");
  });
});
