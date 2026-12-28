import { publishPreparedWorldRelease } from "./upload.ts";
import { verifyServedEntityCollections } from "../tools/verify-served-entity-collections.ts";
import {
  assertVersionedScripts,
  assertVersionedTilesets,
  pngDimensions,
} from "./deploy-contract.ts";

/**
 * VERIFIED deploy — the only sanctioned way to put maps in front of the
 * owner (`npm run deploy`). A review of a stale deployment is wasted, so
 * this pipeline refuses to trust any step:
 *
 * Preparation is a separate, non-publishing command so an owner can review and
 * approve the frozen world-release@2 bundle. This low-level compatibility
 * command then:
 *
 * 1. publish    — upload only that explicitly selected, already-hashed ZIP
 * 2. VERIFY     — fetch every archived room's tmj through the PUBLIC url and
 *                 assert its buildId matches dist/BUILD_ID; exit 1 on
 *                 any mismatch. Trust nothing, prove everything.
 *
 * This command intentionally does not run host Docker actions and is not an
 * independent approval stage. Ordinary preview publication is orchestrated by
 * the versioned host release coordinator under one exact signed approval.
 * API/avatar activation and the fail-closed `back` restart remain host-owned;
 * do not improvise manual host mutations.
 *
 * Browser caveat the pipeline cannot fix: an already-open game tab keeps
 * its loaded map — reviewers must CLOSE and REOPEN the room, not alt-tab
 * back to it. The final banner says so every time.
 */

function step(title: string) {
  console.log(`\n── ${title} ──`);
}

const bundleDir = process.argv[2];
if (!bundleDir || process.argv.length !== 3) {
  throw new Error("usage: pnpm --filter @manytowns/wa-maps deploy -- <bundle-directory>");
}

step("1/2 publish exact prepared archive");
const published = await publishPreparedWorldRelease(bundleDir);
const buildId = published.record.buildId;
const target = published.target;

step("2/2 verify served buildId");
const entries = published.archiveEntries;
const tmjs = entries.filter((path) => path.endsWith(".tmj"));
if (tmjs.length === 0) throw new Error("prepared archive has no TMJ rooms");

let failures = 0;
for (const rel of tmjs) {
  const url = `${target.mapStorageUrl}/${target.directory}/${rel}?v=${buildId}`;
  let served = "(fetch failed)";
  try {
    const res = await fetch(url, {
      headers: { "Cache-Control": "no-cache" },
      redirect: "error",
    });
    if (res.redirected || (res.url !== "" && res.url !== url)) {
      throw new Error(`room TMJ redirected while fetching ${url}`);
    }
    if (res.ok) {
      const tmj = (await res.json()) as {
        properties?: { name: string; value: string }[];
        tilesets?: {
          image: string;
          imagewidth: number;
          imageheight: number;
        }[];
      };
      served = tmj.properties?.find((p) => p.name === "buildId")?.value ?? "(unstamped)";
      if (served === buildId) {
        const scripts = assertVersionedScripts(tmj, buildId);
        for (const script of scripts) {
          const scriptUrl = new URL(script, url).toString();
          const scriptResponse = await fetch(scriptUrl, {
            headers: { "Cache-Control": "no-cache" },
            redirect: "error",
          });
          if (
            scriptResponse.redirected ||
            (scriptResponse.url !== "" && scriptResponse.url !== scriptUrl)
          ) {
            throw new Error(`room script redirected while fetching ${scriptUrl}`);
          }
          if (!scriptResponse.ok) {
            throw new Error(`room script ${script} returned HTTP ${scriptResponse.status}`);
          }
        }
        const tilesets = assertVersionedTilesets(tmj, buildId);
        const representative = tilesets.reduce((smallest, candidate) =>
          candidate.imagewidth * candidate.imageheight < smallest.imagewidth * smallest.imageheight
            ? candidate
            : smallest,
        );
        const imageUrl = new URL(representative.image, url);
        const imageResponse = await fetch(imageUrl, {
          headers: {
            "Cache-Control": "no-cache",
            Range: "bytes=0-23",
          },
          redirect: "error",
        });
        if (
          imageResponse.redirected ||
          (imageResponse.url !== "" && imageResponse.url !== imageUrl.toString())
        ) {
          throw new Error(`representative tileset redirected while fetching ${imageUrl}`);
        }
        if (!imageResponse.ok) {
          throw new Error(`representative tileset returned HTTP ${imageResponse.status}`);
        }
        const dimensions = pngDimensions(new Uint8Array(await imageResponse.arrayBuffer()));
        if (
          dimensions.width !== representative.imagewidth ||
          dimensions.height !== representative.imageheight
        ) {
          throw new Error(
            `representative tileset served ${dimensions.width}x${dimensions.height}, ` +
              `TMJ declares ${representative.imagewidth}x${representative.imageheight}`,
          );
        }
      }
    } else {
      served = `(HTTP ${res.status})`;
    }
  } catch (err) {
    served = `(${(err as Error).message})`;
  }
  const ok = served === buildId;
  if (!ok) failures++;
  console.log(`  ${ok ? "OK  " : "STALE"} ${rel}  served=${served}`);
}

if (failures > 0) {
  console.error(
    `\nDEPLOY VERIFICATION FAILED: ${failures}/${tmjs.length} rooms serve ` +
      `a different build than ${buildId}. DO NOT review these maps.`,
  );
  process.exit(1);
}

step("2b/2 verify every room's entity collections are served");
// The .tmj loop above proves only maps. Every WAM has the canonical triple and may
// carry room-specific staff collections, so inspect all WAMs. Cache by descriptor
// URL within this verification run to avoid refetching shared packs and images.
const wamEntries = entries.filter((path) => path.endsWith(".wam"));
if (wamEntries.length === 0) throw new Error("prepared archive has no WAM rooms");
const collectionCache = new Map<
  string,
  { url: string; entityCount: number; imagesChecked: number }
>();
for (const wamRel of wamEntries) {
  await verifyServedEntityCollections({
    wamUrl: `${target.mapStorageUrl}/${target.directory}/${wamRel}`,
    playBaseUrl: target.playBase,
    mapsBaseUrl: target.mapStorageUrl,
    collectionCache,
  });
}
const mtUrl = `${target.mapStorageUrl}/maps/collections/props/PropCollection.json`;
const props = collectionCache.get(mtUrl);
if (!props) throw new Error(`served collection verification omitted ${mtUrl}`);
console.log(
  `  ${wamEntries.length} WAM collection sets verified; ` +
    `${collectionCache.size} unique packs; ${props.entityCount} props/${props.imagesChecked} images`,
);

console.log(
  `\nDEPLOY VERIFIED: ${tmjs.length} rooms serve build ${buildId}.` +
    `\nRooms: ${target.playBase}/~/${target.directory}/` +
    `\nCOORDINATED RELEASE IS INCOMPLETE: Wave 0E-B host activation is not yet ` +
    `implemented. Do not transfer artifacts or mutate host services manually.` +
    `\nREVIEWERS: close and reopen the game tab — an open session keeps ` +
    `the old map in memory.`,
);
