export interface RuntimeTilesetReference {
  image: string;
  imagewidth: number;
  imageheight: number;
}

export interface RuntimeTmjReference {
  properties?: { name: string; value: unknown }[];
  tilesets?: RuntimeTilesetReference[];
}

function isVersionedPhysicalAsset(path: string, buildId: string): boolean {
  const url = new URL(path, "https://map.invalid/room.tmj");
  return url.search === "" && url.hash === "" && url.pathname.includes(`.${buildId}.`);
}

export function assertVersionedTilesets(
  tmj: RuntimeTmjReference,
  buildId: string,
): RuntimeTilesetReference[] {
  const tilesets = tmj.tilesets ?? [];
  if (tilesets.length === 0) throw new Error("served TMJ has no embedded tilesets");
  for (const tileset of tilesets) {
    if (!isVersionedPhysicalAsset(tileset.image, buildId)) {
      throw new Error(`tileset ${tileset.image} is not versioned for build ${buildId}`);
    }
    if (
      !Number.isSafeInteger(tileset.imagewidth) ||
      tileset.imagewidth < 1 ||
      !Number.isSafeInteger(tileset.imageheight) ||
      tileset.imageheight < 1
    ) {
      throw new Error(`tileset ${tileset.image} has invalid declared dimensions`);
    }
  }
  return tilesets;
}

export function assertVersionedScripts(tmj: RuntimeTmjReference, buildId: string): string[] {
  const scripts = (tmj.properties ?? [])
    .filter((property) => property.name === "script")
    .map((property) => property.value);
  for (const script of scripts) {
    if (typeof script !== "string") throw new Error("served TMJ script property is not a string");
    if (!isVersionedPhysicalAsset(script, buildId)) {
      throw new Error(`room script ${script} is not versioned for build ${buildId}`);
    }
  }
  return scripts as string[];
}

export function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    throw new Error("response is not a PNG header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
