import { describe, expect, it } from "vitest";
import type { PlotStudioAdministrationView } from "../../plot-authoring.ts";
import { renderHousingPage } from "./housing-page.ts";

const MATCHED_CLAIM_ID = "30000000-0000-4000-8000-000000000001";
const MATCHED_PLAYER_ID = "10000000-0000-4000-8000-000000000001";

function administration(): PlotStudioAdministrationView {
  return {
    rooms: [
      {
        roomPath: "maps/millbrook/tenement.wam",
        roomName: "Millbrook Tenement",
        overlayPolicy: "merge",
        plotType: "home",
        authoringAvailable: true,
        roomUrl: "https://play.example.test/~/maps/millbrook/tenement.wam",
      },
      {
        roomPath: "maps/second-street/new-home.wam",
        roomName: "Second Street",
        overlayPolicy: "merge",
        plotType: "shop",
        authoringAvailable: true,
        roomUrl: "https://play.example.test/~/maps/second-street/new-home.wam",
      },
      {
        roomPath: "maps/demo/town-square.wam",
        roomName: "Town Square",
        overlayPolicy: "merge",
        plotType: null,
        authoringAvailable: false,
        roomUrl: "https://play.example.test/~/maps/demo/town-square.wam",
      },
      {
        roomPath: "maps/legacy/home.wam",
        roomName: "Legacy Home",
        overlayPolicy: "regenerate",
        plotType: "market",
        authoringAvailable: false,
        roomUrl: "https://play.example.test/~/maps/legacy/home.wam",
      },
    ],
    housing: {
      plotRooms: [
        { path: "maps/millbrook/tenement.wam", plotType: "home" },
        { path: "maps/legacy/home.wam", plotType: "market" },
        { path: "maps/second-street/new-home.wam", plotType: "shop" },
      ],
      units: [
        {
          roomPath: "maps/millbrook/tenement.wam",
          areaId: "20000000-0000-4000-8000-000000000001",
          areaName: "Flat 1A",
          plotType: "home",
          availability: "vacant",
          x: 0,
          y: 0,
          width: 64,
          height: 64,
          owner: null,
          activeClaimId: null,
          claimedAt: null,
          projectionState: "none",
        },
        {
          roomPath: "maps/millbrook/tenement.wam",
          areaId: "20000000-0000-4000-8000-000000000002",
          areaName: "Flat 1B",
          plotType: "home",
          availability: "taken",
          x: 96,
          y: 0,
          width: 64,
          height: 64,
          owner: {
            ownerId: "wa-owner-one",
            playerId: MATCHED_PLAYER_ID,
            displayName: "Mae <Tenant>",
            email: "mae@example.test",
          },
          activeClaimId: MATCHED_CLAIM_ID,
          claimedAt: new Date("2026-08-01T12:00:00.000Z"),
          projectionState: "matched",
        },
        {
          roomPath: "maps/second-street/new-home.wam",
          areaId: "20000000-0000-4000-8000-000000000003",
          areaName: "Upper Room",
          plotType: "shop",
          availability: "taken",
          x: 0,
          y: 96,
          width: 96,
          height: 64,
          owner: {
            ownerId: "wa-owner-pending",
            playerId: null,
            displayName: null,
            email: null,
          },
          activeClaimId: null,
          claimedAt: null,
          projectionState: "pending",
        },
      ],
      history: [
        {
          claimId: MATCHED_CLAIM_ID,
          roomPath: "maps/millbrook/tenement.wam",
          areaId: "20000000-0000-4000-8000-000000000002",
          areaName: "Flat 1B",
          plotType: "home",
          owner: {
            ownerId: "wa-owner-one",
            playerId: MATCHED_PLAYER_ID,
            displayName: "Mae <Tenant>",
            email: "mae@example.test",
          },
          claimedAt: new Date("2026-08-01T12:00:00.000Z"),
          releasedAt: null,
        },
        {
          claimId: "30000000-0000-4000-8000-000000000002",
          roomPath: "maps/legacy/home.wam",
          areaId: "20000000-0000-4000-8000-000000000001",
          areaName: "Old Market Stall",
          plotType: "market",
          owner: {
            ownerId: "wa-owner-former",
            playerId: "10000000-0000-4000-8000-000000000002",
            displayName: "Former Tenant",
            email: "former@example.test",
          },
          claimedAt: new Date("2026-07-01T10:00:00.000Z"),
          releasedAt: new Date("2026-07-14T18:30:00.000Z"),
        },
      ],
    },
  };
}

describe("renderHousingPage", () => {
  it("groups typed property occupancy by room and includes active and released history", () => {
    const html = renderHousingPage(administration());

    expect(html).toContain("maps/millbrook/tenement.wam");
    expect(html).toContain("maps/second-street/new-home.wam");
    expect(html).toContain("Flat 1A");
    expect(html).toContain("Flat 1B");
    expect(html).toContain(">vacant</span>");
    expect(html).toContain(">taken</span>");
    expect(html).toContain("Mae &lt;Tenant&gt;");
    expect(html).not.toContain("Mae <Tenant>");
    expect(html).toContain("Former Tenant");
    expect(html).toContain("Who has what now");
    expect(html).toContain("Every home, shop and market stall");
    expect(html).toContain("<td>home</td>");
    expect(html).toContain("<td>shop</td>");
    expect(html).toContain("<td>market</td>");
    expect(html).toContain("projection pending");
    expect(html).toContain("2026");
    expect(html).toContain("<h2>Plots</h2>");
    expect(html).toContain("Apply live resize");
    expect(html).toContain("Delete vacant plot");
    expect(html).toContain("Affects <b>Mae &lt;Tenant&gt;</b>");
    expect(html).toContain("stable area id and claim are preserved");
    expect(html).toContain(`name="expectedClaimId" value="${MATCHED_CLAIM_ID}"`);
  });

  it("states why ordinary and non-merge property rooms cannot author plots", () => {
    const ordinaryRoom = renderHousingPage(administration(), {
      selectedRoomPath: "maps/demo/town-square.wam",
    });
    const regenerate = renderHousingPage(administration(), {
      selectedRoomPath: "maps/legacy/home.wam",
    });

    expect(ordinaryRoom).toContain('data-state="plot_authoring_not_home"');
    expect(ordinaryRoom).toContain("no compiler-designated");
    expect(ordinaryRoom).toContain("build-time change");
    expect(regenerate).toContain('data-state="plot_authoring_overlay_blocked"');
    expect(regenerate).toContain("overlayPolicy = &quot;merge&quot;");
  });

  it("offers only matched claims through the existing audited player revoke route", () => {
    const html = renderHousingPage(administration());
    const actions = html.match(/action="[^"]+\/plot-claims\/[^"]+\/revoke"/gu) ?? [];

    expect(actions).toEqual([
      `action="/manager/players/db-${MATCHED_PLAYER_ID}/plot-claims/${MATCHED_CLAIM_ID}/revoke"`,
    ]);
    expect(html).toContain('name="reason"');
    expect(html).toContain("Type REVOKE");
    expect(html).not.toContain("/manager/housing/revoke");
  });

  it("renders an explicit all-or-nothing incomplete state", () => {
    const html = renderHousingPage(null);

    expect(html).toContain('data-state="housing_unavailable"');
    expect(html).toContain("This page can't be shown just now.");
    expect(html).toContain("Some maps with homes or shops could not be read");
    expect(html).not.toContain("Every home, shop and market stall");
  });
});
