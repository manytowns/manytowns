/**
 * Emit the registry-backed NPC map-script fragment as plain, self-contained
 * JavaScript. The game supplies the `WA` global; the generated script has
 * no imports or bundled dialogue.
 *
 * NPC dialogue is environment presentation, not player speech. The room token
 * authenticates one runtime fetch, and any missing or malformed dependency
 * leaves the room unchanged.
 */
export function emitNpcScript(endpointUrl = "/chat/npcs.json"): string {
  if (endpointUrl !== "/chat/npcs.json") {
    const parsed = new URL(endpointUrl);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/chat/npcs.json" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      throw new Error(`emitNpcScript: invalid NPC endpoint ${endpointUrl}`);
    }
  }
  return `// Registry-backed NPC areas (generated) — do not edit by hand.
/* global WA */
(function () {
  const NPCS_URL = ${JSON.stringify(endpointUrl)};
  const ROOM_TOKEN_HEADER = "X-Room-Token";

  function nonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function readNpcs(payload) {
    if (payload === null || typeof payload !== "object" || !Array.isArray(payload.npcs)) {
      return null;
    }

    const npcs = [];
    for (const candidate of payload.npcs) {
      if (
        candidate === null ||
        typeof candidate !== "object" ||
        !nonEmptyString(candidate.key) ||
        !nonEmptyString(candidate.displayName) ||
        !nonEmptyString(candidate.areaName) ||
        !Array.isArray(candidate.lines) ||
        candidate.lines.length === 0
      ) {
        return null;
      }

      const lines = [];
      for (const line of candidate.lines) {
        if (line === null || typeof line !== "object" || !nonEmptyString(line.text)) {
          return null;
        }
        lines.push({ text: line.text });
      }

      npcs.push({
        key: candidate.key,
        displayName: candidate.displayName,
        areaName: candidate.areaName,
        lines,
      });
    }
    return npcs;
  }

  // The game says "you left" for every area at the start, and the banner may be somebody
  // else's: only whoever talked last falls silent.
  let talking;
  function present(npc) {
    try {
      if (!WA.ui || !WA.ui.banner || typeof WA.ui.banner.openBanner !== "function") return;
      WA.ui.banner.openBanner({
        id: "npc-" + npc.key,
        text: npc.displayName + " — " + npc.lines.map((line) => line.text).join(" "),
        bgColor: "var(--note)",
        textColor: "var(--ink)",
        closable: true,
      });
      talking = npc;
    } catch (_) {
      // NPC presentation is optional; the room remains usable without banners.
    }
  }

  function dismiss(npc) {
    if (talking !== npc) return;
    talking = undefined;
    try {
      if (WA.ui && WA.ui.banner && typeof WA.ui.banner.closeBanner === "function") {
        WA.ui.banner.closeBanner();
      }
    } catch (_) {
      // NPC presentation is optional; leaving an area must never break the room.
    }
  }

  try {
    WA.onInit()
      .then(async () => {
        const token = WA.player && WA.player.userRoomToken;
        if (!nonEmptyString(token)) return;

        const response = await fetch(NPCS_URL, {
          headers: { [ROOM_TOKEN_HEADER]: token },
        });
        if (!response || response.ok !== true || typeof response.json !== "function") return;

        const npcs = readNpcs(await response.json());
        if (npcs === null) return;

        for (const npc of npcs) {
          WA.room.area.onEnter(npc.areaName).subscribe(() => present(npc));
          WA.room.area.onLeave(npc.areaName).subscribe(() => dismiss(npc));
        }
      })
      .catch(() => {});
  } catch (_) {
    // Initialization and registry failures intentionally degrade to no NPC UX.
  }
})();
`;
}
