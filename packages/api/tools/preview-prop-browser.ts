/**
 * Read-only, loopback-only preview with explicit fixture registry rows. No database,
 * player identity, server upload, synchronization or map build is performed.
 *
 * pnpm --filter ./packages/api exec tsx tools/preview-prop-browser.ts [--port 4180] [--page-size 4]
 */
import Fastify from "fastify";
import { build } from "esbuild";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { ApiConfig } from "../src/config.ts";
import {
  loadWorldPropManifest,
  type WorldPropManifest,
  type WorldPropManifestItem,
} from "../src/asset-registry/prop-manifest.ts";
import {
  projectPropAssetBrowser,
  type PropBrowserRecord,
} from "../src/asset-registry/prop-browser.ts";
import type { WorldPropRegistryPolicyRecord } from "../src/asset-registry/prop-policy.ts";
import { registerManagerScopeGuards } from "../src/routes/manager.ts";
import { registerArtIntakeRoutes } from "../src/routes/manager/art-intake-routes.ts";
import { managerLayout } from "../src/routes/manager/pages.ts";
import {
  renderPropAssetDetail,
  renderPropAssetList,
  sanitizePropAssetListContext,
} from "../src/routes/manager/prop-assets-page.ts";
import {
  normalizePropAssetListQuery,
  type PropAssetCollectionSummary,
  type PropAssetDetail,
  type PropAssetListQuery,
  type PropAssetListResult,
  type PropAssetSummary,
} from "../src/routes/manager/prop-assets.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const flag = (name: string, fallback: number) => {
  const at = process.argv.indexOf(name);
  const value = at < 0 ? fallback : Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid ${name}`);
  return value;
};
const PORT = flag("--port", 4180);
const PAGE_SIZE = flag("--page-size", 4);
if (PORT > 65535 || PAGE_SIZE > 60) throw new Error("Preview option is out of range");
const ADDRESS = `http://127.0.0.1:${PORT}`;
const config = {
  brandName: "Town",
  playUrl: ADDRESS,
  appExternalUrl: ADDRESS,
  proxyAssertionToken: "preview-fixture-token",
} as ApiConfig;
const core = loadWorldPropManifest(
  join(ROOT, "packages/wa-maps/generated/prop-asset-manifest.json"),
);
const coast = loadWorldPropManifest(join(ROOT, "themes/coast/props/manifest.json"));
const offices = loadWorldPropManifest(join(ROOT, "themes/offices/props/manifest.json"));
const coreNames = [
  "FOLDING_CHAIR_S",
  "FOLDING_CHAIR_N",
  "FOLDING_CHAIR_PATCHED_S",
  "FOLDING_CHAIR_W",
  "BARREL_DARKOAK_I",
  "BARREL_DARKOAK_U",
  "BARREL_DARKOAK_W",
  "BRAZIER_BOWL_UNLIT",
];
const themeNames = ["BLUE_DECK_CHAIR", "BEACH_BALL"];
const pick = (manifest: WorldPropManifest, names: readonly string[]) =>
  names.map((name) => {
    const item = manifest.items.find((one) => one.prefabName === name);
    if (!item) throw new Error(`Preview drawing missing: ${name}`);
    return item;
  });
const items = [...pick(core, coreNames), ...pick(coast, themeNames)];
const fixtureManifest: WorldPropManifest = { ...core, itemCount: items.length, items };
const categoryIds = [...new Set(items.map((item) => item.presentationCategory))];
const categoryWords = (id: string) =>
  id
    .replace(/^mt-/u, "")
    .replaceAll("-", " ")
    .replace(/^./u, (first) => first.toUpperCase());
const categories = categoryIds.map((id, order) => ({
  id,
  label: categoryWords(id),
  order,
  description: "Preview category",
}));
const drawings = new Map<string, WorldPropManifestItem>();

const records: PropBrowserRecord[] = items.map((item) => {
  const id = `fixture-${item.prefabName.toLowerCase()}`;
  drawings.set(id, item);
  const asset: PropAssetSummary = {
    id,
    manifestKey: item.manifestKey,
    sourceName: item.prefabName,
    displayName: item.displayName,
    presentationCategory: item.presentationCategory,
    tags: ["preview", ...item.tags],
    availabilityState: "live",
    moderationState: "live",
    tier: "public",
    source: "compiler",
    healthStatus: "healthy",
    healthReasons: [],
    imagePath: item.imagePath,
    imageUrl: `${ADDRESS}/fixture-art/${encodeURIComponent(id)}.png`,
    className: item.class,
    widthTiles: item.geometry.width,
    heightTiles: item.geometry.height,
    currentSourceSpineSha256: item.sourceDigest,
    reviewedSourceSpineSha256: item.sourceDigest,
    version: "fixture-v1",
    updatedAt: "2026-12-30T12:00:00Z",
  };
  if (item.prefabName === "FOLDING_CHAIR_W") {
    asset.displayName = "The painted folding chair";
    asset.tags.push("painted");
    asset.tier = "gm";
  }
  if (item.prefabName === "BRAZIER_BOWL_UNLIT") {
    asset.healthStatus = "pending";
    asset.reviewedSourceSpineSha256 = null;
  }
  if (item.prefabName === "BARREL_DARKOAK_I") {
    asset.healthStatus = "invalid";
    asset.healthReasons = ["Fixture: source needs review"];
  }
  if (item.prefabName === "BLUE_DECK_CHAIR") {
    asset.availabilityState = "draft";
    asset.moderationState = "draft";
  }
  if (item.prefabName === "BEACH_BALL") asset.availabilityState = "disabled";
  const policy: WorldPropRegistryPolicyRecord = {
    ...asset,
    assetType: "world_prop",
    licenseShareAlike: item.licenseShareAlike,
  };
  return {
    asset,
    policy,
    aliases: item.prefabName === "FOLDING_CHAIR_W" ? [item.displayName] : [],
  };
});
const available: PropAssetCollectionSummary[] = [
  {
    id: "theme:offices",
    label: "Offices",
    origin: { id: "theme", label: "Theme" },
    inclusion: {
      state: "available",
      included: false,
      preparation: "configure-build",
      explanation:
        "Prepared engine theme. Configure and build it before use; preparation alone does not activate it.",
    },
    recordCount: 0,
    packCount: new Set(offices.items.map((item) => item.sourceAtlas.packName)).size,
    preparedCount: offices.itemCount,
    preparedPacks: [...new Set(offices.items.map((item) => item.sourceAtlas.packName))].map(
      (id) => ({
        id,
        label: id.replace(/^props-/u, "").replaceAll("-", " "),
        preparedCount: offices.items.filter((item) => item.sourceAtlas.packName === id).length,
      }),
    ),
    preparationHref: "/manager/assets/add",
  },
];
const project = (query: PropAssetListQuery) => {
  const filter = { ...normalizePropAssetListQuery(query), pageSize: PAGE_SIZE };
  const data = projectPropAssetBrowser(records, fixtureManifest, filter, {
    availableCollections: available,
  });
  const result: PropAssetListResult = {
    ...data,
    categories: categoryIds,
    unpublishedCount: 1,
    newCount: 1,
    drift: {
      missingRegistry: [],
      orphaned: [],
      sourceSpine: [],
      servedCatalog: {
        state: "current",
        expectedItemCount: records.length,
        itemCount: records.length,
        differenceCount: 0,
        drift: [],
      },
    },
  };
  return { filter, result };
};
const NOTE = `<p class="notes prop-browser-fixture"><b>Read-only fixture preview.</b> These are invented registry records with existing, credited core and theme drawings. No live database, private source library or staff session is read. Lists use ${PAGE_SIZE} results per page to show the different pagination. Changes cannot be saved here.</p><p id="preview-message" role="status"></p>`;
const INERT = `<script>document.addEventListener("submit",event=>{if(event.target.method.toLowerCase()!=="post")return;event.preventDefault();event.stopImmediatePropagation();document.getElementById("preview-message").textContent="Preview only: nothing was saved.";},true);</script>`;
const INTAKE_NOTE = `<p role="note" style="margin:0;padding:10px 12px;border-left:3px solid #dc9a3c;flex-shrink:0"><b>Read-only intake preview.</b> No live account or database is used. Sending and review actions are disabled. Pack edits and exports stay on your computer.</p>`;

const artModule = await build({
  entryPoints: [fileURLToPath(new URL("../src/chat/rp-art.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
});
// Ask only the real intake's three presentation routes. Its data and mutation
// handlers are never exposed, and no session or database is supplied.
const intake = Fastify();
registerArtIntakeRoutes(intake, config, {} as never);
await intake.ready();

// Capture the actual scope's security headers without creating a player or a DB.
const guardProbe = Fastify();
registerManagerScopeGuards(guardProbe, config, {} as never);
guardProbe.get("/", async () => "fixture");
const gate = await guardProbe.inject({ method: "GET", url: "/" });
if (gate.statusCode !== 401)
  throw new Error("Preview gate check did not refuse an unsigned request");
const csp = String(gate.headers["content-security-policy"]);
const frameOptions = String(gate.headers["x-frame-options"]);
await guardProbe.close();

const app = Fastify();
app.addHook("onRequest", async (request, reply) => {
  if (request.method !== "GET" && request.method !== "HEAD")
    return reply
      .code(405)
      .type("text/plain")
      .send(
        "Read-only fixture preview: sending and review actions are disabled; nothing was saved.",
      );
});
app.addHook("onSend", async (_request, reply, payload) => {
  reply.header("cache-control", "no-store").header("x-frame-options", frameOptions);
  // The pack editor has a hash-bound script and connect-src 'none'. Keep that
  // stricter route policy instead of replacing it with the manager's default.
  if (!reply.getHeader("content-security-policy")) reply.header("content-security-policy", csp);
  return payload;
});
app.addHook("onClose", async () => intake.close());
app.get<{ Querystring: PropAssetListQuery }>("/manager/assets/props", async (request, reply) => {
  const { filter, result } = project(request.query);
  return reply
    .type("text/html")
    .send(
      managerLayout(
        config,
        "Props",
        NOTE + renderPropAssetList(result, filter, { categories }) + INERT,
        { current: "props" },
      ),
    );
});
app.get("/before", async (_request, reply) => {
  const { filter, result } = project({ view: "records" });
  const plain = result.items.map(
    ({ origin: _origin, inclusion: _inclusion, effectiveUse: _use, group: _group, ...asset }) =>
      asset,
  );
  return reply
    .type("text/html")
    .send(
      managerLayout(
        config,
        "Props",
        NOTE +
          renderPropAssetList(
            { ...result, items: plain, browser: undefined },
            { ...filter, view: undefined },
            { categories },
          ) +
          INERT,
        { current: "props" },
      ),
    );
});
app.get<{ Params: { id: string }; Querystring: { back?: string } }>(
  "/manager/assets/props/:id",
  async (request, reply) => {
    const all = projectPropAssetBrowser(
      records,
      fixtureManifest,
      { ...normalizePropAssetListQuery({}), pageSize: 200 },
      { availableCollections: [] },
    ).items;
    const asset = all.find((row) => row.id === request.params.id);
    const item = drawings.get(request.params.id);
    if (!asset || !item) return reply.code(404).send("No such fixture prop");
    const detail: PropAssetDetail = {
      ...asset,
      aliases: records.find((row) => row.asset.id === asset.id)!.aliases.slice(),
      packName: item.sourceAtlas.packName,
      footprintRows: item.geometry.footprintRows,
      footprint: item.geometry.footprint,
      collisionGrid: item.collisionGrid,
      sourceTags: item.tags,
      electedLicense: item.electedLicense,
      licenseShareAlike: item.licenseShareAlike,
      licenseAddl: [],
      publishedAt: asset.moderationState === "live" ? "2026-12-30T12:00:00Z" : null,
      auditHistory: [],
    };
    return reply
      .type("text/html")
      .send(
        managerLayout(
          config,
          asset.displayName,
          NOTE +
            renderPropAssetDetail(
              detail,
              {},
              { categories, back: sanitizePropAssetListContext(request.query.back) },
            ) +
            INERT,
          { current: "props" },
        ),
      );
  },
);
app.get<{ Params: { id: string } }>("/fixture-art/:id.png", async (request, reply) => {
  const item = drawings.get(request.params.id);
  if (!item) return reply.code(404).send("No such preview drawing");
  let path = join(ROOT, item.sourceAtlas.path);
  if (!existsSync(path)) {
    const folder = join(ROOT, "assets/map-sheets/tilesets");
    const name = readdirSync(folder).find(
      (file) => file.startsWith(item.sourceAtlas.packName + ".") && file.endsWith(".png"),
    );
    if (!name) return reply.code(404).send("Preview drawing unavailable");
    path = join(folder, name);
  }
  const size = item.sourceAtlas.tileSize;
  const dimensions = await sharp(path).metadata();
  const cellWidth = dimensions.width! / item.sourceAtlas.columns;
  const cellHeight = dimensions.height! / item.sourceAtlas.rows;
  const padding = (cellWidth - size) / 2;
  if (cellHeight !== cellWidth || !Number.isInteger(padding) || padding < 0)
    return reply.code(404).send("Preview drawing geometry unavailable");
  // Shipped map atlases duplicate each tile's edge. Reassemble only their tile
  // interiors in memory, so a multi-tile prop has no gutters in this preview.
  const tiles = await Promise.all(
    Array.from({ length: item.geometry.width * item.geometry.height }, async (_, index) => {
      const x = index % item.geometry.width;
      const y = Math.floor(index / item.geometry.width);
      return {
        input: await sharp(path)
          .extract({
            left: (item.geometry.x + x) * cellWidth + padding,
            top: (item.geometry.y + y) * cellHeight + padding,
            width: size,
            height: size,
          })
          .png()
          .toBuffer(),
        left: x * size,
        top: y * size,
      };
    }),
  );
  const image = await sharp({
    create: {
      width: item.geometry.width * size,
      height: item.geometry.height * size,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(tiles)
    .png()
    .toBuffer();
  return reply.type("image/png").send(image);
});
app.get<{ Params: { "*": string } }>("/assets/theme/*", async (request, reply) => {
  const themeRoot = realpathSync(join(ROOT, "packages/theme/manytowns"));
  const path = resolve(themeRoot, request.params["*"]);
  if (
    !path.startsWith(themeRoot + sep) ||
    !existsSync(path) ||
    ![".png", ".webp", ".woff2", ".woff"].includes(extname(path)) ||
    !realpathSync(path).startsWith(themeRoot + sep)
  )
    return reply.code(404).send("");
  const mime: Record<string, string> = {
    ".png": "image/png",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
  };
  return reply.type(mime[extname(path)]!).send(readFileSync(path));
});
app.get("/chat/mod/rp-art.js", async (_request, reply) =>
  reply.type("application/javascript").send(artModule.outputFiles[0]!.text),
);
app.get("/manager/assets/add/prop.json", async () => ({
  // Existing response shape, invented presentation facts; never a staff identity.
  staff: true,
  you: "A maker",
  figure: null,
  art: [],
}));
for (const path of ["/assets/add", "/assets/add/prop", "/assets/add/pack"]) {
  app.get(`/manager${path}`, async (_request, reply) => {
    const response = await intake.inject({ method: "GET", url: path });
    for (const header of ["content-type", "content-security-policy"])
      if (response.headers[header]) reply.header(header, response.headers[header]);
    const html = path.endsWith("/pack")
      ? response.body.replace(
          "<header>",
          `<header>${INTAKE_NOTE.replace('style="', 'style="flex-basis:100%;')}`,
        )
      : path.endsWith("/prop")
        ? response.body.replace('<nav id="tabs"', `${INTAKE_NOTE}<nav id="tabs"`)
        : response.body.replace("</h1>", `</h1>${INTAKE_NOTE}`);
    return reply.code(response.statusCode).send(html);
  });
}
app.get("/chat/credits", async (_request, reply) =>
  reply.type("text/plain").send(readFileSync(join(ROOT, "ART-CREDITS.md"))),
);
app.get("/", async (_request, reply) => reply.redirect("/manager/assets/props"));
app.setErrorHandler((_error, _request, reply) =>
  reply.code(500).type("text/plain").send("Preview unavailable; no data was changed."),
);
await app.listen({ host: "127.0.0.1", port: PORT });
console.log(`Read-only prop browser fixture preview: ${ADDRESS}/manager/assets/props`);
