import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAT_MODULES } from "../src/routes/chat.ts";
import { housingErrorMessage, parseHousingPayload, plainName } from "../src/chat/rp-housing.ts";

const HOUSING_SOURCE = readFileSync(new URL("../src/chat/rp-housing.ts", import.meta.url), "utf8");
const CHAT_SOURCE = readFileSync(new URL("../src/routes/chat.ts", import.meta.url), "utf8");

describe("player properties panel contract", () => {
  it("accepts a complete mixed-type directory and strips unrecognized fields", () => {
    expect(
      parseHousingPayload({
        schemaVersion: "player-housing@3",
        complete: true,
        claims: [
          {
            id: "5fb23f00-c531-4adb-a467-754db665836c",
            roomPath: "maps/demo/housing.wam",
            areaId: "8391077d-df28-4f84-8753-41775fe375f1",
            areaName: "plot-1",
            plotType: "shop",
            claimedAt: "2026-08-15T12:00:00.000Z",
            displayName: "must not reach the DOM",
          },
        ],
        units: [
          {
            roomPath: "maps/demo/housing.wam",
            areaId: "cc4f4b64-d69e-48e3-ab4e-b9428538635f",
            areaName: "plot-2",
            plotType: "market",
            availability: "vacant",
            ownerId: "must not reach the DOM",
          },
        ],
      }),
    ).toEqual({
      schemaVersion: "player-housing@3",
      complete: true,
      claims: [
        {
          id: "5fb23f00-c531-4adb-a467-754db665836c",
          roomPath: "maps/demo/housing.wam",
          areaId: "8391077d-df28-4f84-8753-41775fe375f1",
          areaName: "plot-1",
          plotType: "shop",
          claimedAt: "2026-08-15T12:00:00.000Z",
        },
      ],
      units: [
        {
          roomPath: "maps/demo/housing.wam",
          areaId: "cc4f4b64-d69e-48e3-ab4e-b9428538635f",
          areaName: "plot-2",
          plotType: "market",
          availability: "vacant",
        },
      ],
    });
  });

  it("rejects an incomplete envelope or one malformed record all-or-nothing", () => {
    const valid = {
      schemaVersion: "player-housing@3",
      complete: true,
      claims: [
        {
          id: "5fb23f00-c531-4adb-a467-754db665836c",
          roomPath: "maps/demo/housing.wam",
          areaId: "8391077d-df28-4f84-8753-41775fe375f1",
          areaName: "plot-1",
          plotType: "home",
          claimedAt: null,
        },
      ],
      units: [
        {
          roomPath: "maps/demo/housing.wam",
          areaId: "cc4f4b64-d69e-48e3-ab4e-b9428538635f",
          areaName: "plot-2",
          plotType: "home",
          availability: "taken",
        },
      ],
    };

    expect(parseHousingPayload(valid)).not.toBeNull();
    expect(parseHousingPayload({ ...valid, schemaVersion: "player-housing@2" })).toBeNull();
    expect(parseHousingPayload({ ...valid, complete: false })).toBeNull();
    expect(
      parseHousingPayload({
        ...valid,
        claims: [...valid.claims, { areaName: "partial claim" }],
      }),
    ).toBeNull();
    expect(
      parseHousingPayload({
        ...valid,
        units: [...valid.units, { ...valid.units[0], availability: "unknown" }],
      }),
    ).toBeNull();
    expect(
      parseHousingPayload({
        ...valid,
        claims: [{ ...valid.claims[0], plotType: "office" }],
      }),
    ).toBeNull();
    expect(
      parseHousingPayload({
        ...valid,
        units: [{ ...valid.units[0], plotType: "warehouse" }],
      }),
    ).toBeNull();
  });

  it("gives actionable messages without relaying server exception text", () => {
    expect(housingErrorMessage(401, "unauthenticated")).toContain("sign in again");
    expect(housingErrorMessage(403, "plot_claim_forbidden")).toContain("Only its owner");
    expect(housingErrorMessage(404, "plot_claim_not_found")).toContain("isn't yours any more");
    expect(housingErrorMessage(409, "plot_claim_conflict")).toContain("you still have it");
    expect(housingErrorMessage(503, "internal stack trace")).toContain("Try again");
  });

  it("says names as a player would", () => {
    expect(plainName("maps/demo/rust-market.wam")).toBe("Rust market");
    expect(plainName("shop-55")).toBe("Shop 55");
  });

  it("requires an explicit second action and explains the furniture decision", () => {
    expect(HOUSING_SOURCE).toContain('"Give up"');
    expect(HOUSING_SOURCE).toContain('"Yes, give it up"');
    expect(HOUSING_SOURCE).toContain('"Keep it"');
    expect(HOUSING_SOURCE).toContain("Your furniture stays in it.");
    expect(HOUSING_SOURCE).not.toContain("innerHTML");
    expect(HOUSING_SOURCE).toContain("node.textContent = text");
  });

  it("renders typed anonymous vacancy states and preserves incomplete refresh failures", () => {
    expect(HOUSING_SOURCE).toContain('"Free"');
    expect(HOUSING_SOURCE).toContain('"Taken"');
    expect(HOUSING_SOURCE).toContain('el("button", "rp-tab", "Properties")');
    expect(HOUSING_SOURCE).not.toContain('el("button", "rp-tab", "Housing")');
    expect(HOUSING_SOURCE).toContain('market: "Market stall"');
    expect(HOUSING_SOURCE).toContain("return PLOT_TYPE_LABELS[plotType]");
    expect(HOUSING_SOURCE).toContain("The list isn't loading. Try again in a minute.");
    expect(HOUSING_SOURCE).toMatch(
      /const refresh = await loadHousing\([\s\S]*?if \(refresh === "loaded"\) \{[\s\S]*?"success"/u,
    );
    expect(HOUSING_SOURCE).not.toContain("innerHTML");
  });

  it("loads Properties before the module that snapshots tab semantics", () => {
    const housing = CHAT_SOURCE.indexOf('src="/chat/mod/rp-housing.js"');
    const report = CHAT_SOURCE.indexOf('src="/chat/mod/rp-report.js"');
    expect(housing).toBeGreaterThan(-1);
    expect(report).toBeGreaterThan(housing);
    expect(CHAT_MODULES.has("rp-housing")).toBe(true);
  });
});
