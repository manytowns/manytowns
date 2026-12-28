/**
 * Reviewed static roster expected from tools/lpc2woka.py.
 *
 * This is intentionally independent of the ignored generated manifest. A
 * hydrated publication build must match every identity, label, file, sidecar,
 * license, and position here; a truncated or stale generator output is not a
 * publishable collection.
 */

export interface LpcRosterAuthorityEntry {
  id: string;
  name: string;
  file: string;
  provenance: string;
  license: string;
}

export const LPC_ROSTER_AUTHORITY_VERSION = "lpc-roster-authority@1" as const;

const skins = ["light", "amber", "brown", "black"] as const;
const outfitNames = {
  scav: "Scav",
  worker: "Worker",
  runner: "Runner",
  medic: "Medic",
  formal: "Formal",
} as const;
const outfitsByBody = {
  // The upstream sleeveless runner torso has no male sheet. Python generation
  // independently requires exactly these four skips before writing a manifest.
  male: ["scav", "worker", "medic", "formal"],
  female: ["scav", "worker", "runner", "medic", "formal"],
} as const;

function survivorEntry(
  body: keyof typeof outfitsByBody,
  skin: (typeof skins)[number],
  outfit: keyof typeof outfitNames,
): LpcRosterAuthorityEntry {
  const slug = `survivor-${body}-${skin}-${outfit}`;
  return {
    id: `lpc-${slug}`,
    name: `${outfitNames[outfit]} (${body}, ${skin})`,
    file: `${slug}.png`,
    provenance: `${slug}.provenance.json`,
    license: "attribution-only",
  };
}

const survivors: LpcRosterAuthorityEntry[] = [];
for (const body of ["male", "female"] as const) {
  for (const skin of skins) {
    for (const outfit of outfitsByBody[body]) {
      survivors.push(survivorEntry(body, skin, outfit));
    }
  }
}

export const LPC_ROSTER_AUTHORITY: readonly LpcRosterAuthorityEntry[] = Object.freeze([
  ...survivors,
  {
    id: "lpc-strain-rot-pallid",
    name: "Pallid (clean)",
    file: "strain-rot-pallid.png",
    provenance: "strain-rot-pallid.provenance.json",
    license: "attribution-only",
  },
  {
    id: "lpc-strain-undead-full",
    name: "Undead (full, CC-BY-SA)",
    file: "strain-undead-full.png",
    provenance: "strain-undead-full.provenance.json",
    license: "CC-BY-SA 3.0",
  },
  {
    id: "lpc-strain-scarred-ribs",
    name: "Scarred (ribs, CC-BY-SA)",
    file: "strain-scarred-ribs.png",
    provenance: "strain-scarred-ribs.provenance.json",
    license: "CC-BY-SA 3.0",
  },
]);

if (LPC_ROSTER_AUTHORITY.length !== 39) {
  throw new Error(`${LPC_ROSTER_AUTHORITY_VERSION} must materialize exactly 39 reviewed entries`);
}
