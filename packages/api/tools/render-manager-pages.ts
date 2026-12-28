/**
 * Render the staff manager pages to static HTML for visual review — no DB,
 * map-storage, or auth stack required. The output is the EXACT markup+CSS the
 * server emits (the page renderers are pure functions), fed realistic fixture
 * data, assembled into one self-contained gallery with per-section width
 * toggles. Navigation and form submits are neutralized; thumbnails are
 * generated placeholders; the brand font and favicon are inlined.
 *
 *   pnpm --filter @manytowns/api preview:pages [--out <dir>]
 *
 * So that anybody can look at a branch's staff pages before it is merged.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiConfig } from "../src/config.ts";
import { theme } from "../src/theme.ts";
import {
  managerLayout,
  renderEditRoomForm,
  renderNewRoomPage,
  renderStaffToolsHome,
} from "../src/routes/manager/pages.ts";
import { renderInventory } from "../src/routes/manager/inventory-page.ts";
import { renderAvatarAssetList } from "../src/routes/manager/avatar-assets-page.ts";
import {
  renderPlayerDetail,
  renderPlayerLint,
  renderPlayerReports,
  renderPlayerRoster,
} from "../src/routes/manager/players-page.ts";
import {
  renderPropAssetDetail,
  renderPropAssetList,
} from "../src/routes/manager/prop-assets-page.ts";
import { renderReportInbox } from "../src/reports/reports-admin-page.ts";
import { renderBuildingsPage } from "../src/routes/manager/buildings-page.ts";
import { renderMaterialsPage } from "../src/routes/manager/materials-page.ts";
import { renderReleasesPage } from "../src/routes/manager/releases-page.ts";
import { setOutsideIdentity } from "../src/outside-identity.ts";
import { guildIdentity } from "../test/support/outside-identity.ts";

setOutsideIdentity(guildIdentity);

const OUT_FLAG = process.argv.indexOf("--out");
const OUT_DIR =
  OUT_FLAG >= 0 && process.argv[OUT_FLAG + 1]
    ? process.argv[OUT_FLAG + 1]!
    : join(tmpdir(), "mt-manager-preview");

const config = {
  playUrl: "http://play.example.test",
  brandName: "Manytowns",
  appExternalUrl: "https://app.example.invalid",
  authentikPublicUrl: "https://auth.example.invalid",
} as ApiConfig;

// A second config whose freeze flag points at THIS script file — a path that
// always exists — so the gallery can show the deploy-freeze banner state
// without touching the real flags directory.
const frozenConfig = {
  ...config,
  releaseFlags: {
    versionFilePath: "/nonexistent/version.json",
    freezeFlagPath: fileURLToPath(import.meta.url),
  },
} as ApiConfig;

// ── Fixtures ────────────────────────────────────────────────────────────────

const svgThumb = (hue: number): string =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="hsl(${hue},18%,14%)"/><rect x="12" y="20" width="40" height="32" fill="hsl(${hue},32%,34%)"/><rect x="18" y="10" width="28" height="14" fill="hsl(${hue},28%,26%)"/></svg>`,
  ).toString("base64")}`;

const worlds = [{ id: "w-1", slug: "manytowns", name: "Manytowns" }];
const hubs = [
  { id: "h-1", worldId: "w-1", slug: "mainstreet", name: "Mainstreet" },
  { id: "h-2", worldId: "w-1", slug: "underworks", name: "Underworks" },
];

const mkRoom = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  worldSlug: "manytowns",
  worldName: "Manytowns",
  hubSlug: "mainstreet",
  hubName: "Mainstreet",
  path: "maps/settlement/mainstreet.wam",
  name: "Mainstreet",
  visibility: "public",
  isEntry: true,
  isListed: true,
  editorVisible: true,
  sortOrder: 100,
  source: "compiler",
  retiredAt: null,
  overlayPolicy: "merge" as const,
  hubVisibility: "public" as const,
  hubRetiredAt: null,
  worldRetiredAt: null,
  worldIsDefault: true,
  ...over,
});

const invRows = [
  { room: mkRoom({}), path: "maps/settlement/mainstreet.wam", served: true, status: "ok" },
  {
    room: mkRoom({
      name: "Oldtown Market",
      path: "maps/settlement/market.wam",
      isEntry: false,
      sortOrder: 200,
    }),
    path: "maps/settlement/market.wam",
    served: true,
    status: "ok",
  },
  {
    room: mkRoom({
      name: "Collapsed Metro",
      path: "maps/interiors/metro.wam",
      hubSlug: "underworks",
      hubName: "Underworks",
      isEntry: false,
      isListed: false,
      visibility: "staff",
      source: "staff",
      sortOrder: 300,
    }),
    path: "maps/interiors/metro.wam",
    served: false,
    status: "registered-not-served",
  },
  {
    room: mkRoom({
      name: "Old Quarantine Ward",
      path: "maps/interiors/ward.wam",
      hubSlug: "underworks",
      hubName: "Underworks",
      isEntry: false,
      editorVisible: false,
      sortOrder: 400,
      retiredAt: new Date("2026-07-18T22:10:00Z"),
    }),
    path: "maps/interiors/ward.wam",
    served: true,
    status: "retired",
  },
  {
    path: "maps/scratch/builder-test.wam",
    served: true,
    servedName: "Builder sandbox",
    status: "built-not-registered",
  },
];

const editRoom = {
  id: "room-edit-1",
  worldId: "w-1",
  hubId: "h-1",
  moduleId: null,
  path: "maps/settlement/market.wam",
  name: "Oldtown Market",
  description: "Barter stalls under the collapsed overpass.",
  visibility: "public",
  isEntry: false,
  isListed: true,
  editorVisible: true,
  sortOrder: 200,
  source: "staff",
  overlayPolicy: "merge",
  retiredAt: null,
  retiredReason: null,
  createdAt: new Date("2026-07-01T12:00:00Z"),
  updatedAt: new Date("2026-07-19T18:30:00Z"),
};

const mkAvatar = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  manifestKey: "torso_coat_dust",
  displayName: "Dust Coat",
  presentationCategory: "clothes",
  tags: ["coat", "winter"],
  availabilityState: "live",
  moderationState: "approved",
  tier: "public",
  source: "compiler",
  typeName: "clothes",
  healthStatus: "healthy",
  version: "v1",
  updatedAt: new Date("2026-07-19T14:00:00Z"),
  ...over,
});

const avatarItems = [
  mkAvatar({}),
  mkAvatar({
    manifestKey: "head_gasmask_rebreather",
    displayName: "Rebreather Gasmask",
    presentationCategory: "head",
    tags: ["mask", "toxin"],
    typeName: "hat",
  }),
  mkAvatar({
    manifestKey: "torso_vest_scrapplate",
    displayName: "Scrapplate Vest",
    availabilityState: "draft",
    moderationState: "draft",
    tags: ["armor"],
  }),
  mkAvatar({
    manifestKey: "legs_wraps_tattered",
    displayName: "Tattered Wraps",
    presentationCategory: "legs",
    availabilityState: "disabled",
    tags: [],
  }),
  mkAvatar({
    manifestKey: "held_lantern_carbide",
    displayName: "Carbide Lantern",
    presentationCategory: "tools",
    healthStatus: "orphaned",
    tags: ["light"],
  }),
  mkAvatar({
    manifestKey: "torso_uniform_prewar",
    displayName: "Pre-war Uniform",
    availabilityState: "retired",
    tags: ["rare"],
  }),
];

const propCategories = [
  { id: "mt-containers", label: "Bottles, Pots & Buckets", order: 4, description: "" },
  { id: "mt-storage", label: "Crates, Barrels & Sacks", order: 3, description: "" },
  { id: "mt-fire-light", label: "Fire & Light", order: 7, description: "" },
  { id: "mt-workshop", label: "Workshop & Tools", order: 5, description: "" },
  { id: "mt-building", label: "Building Pieces", order: 1, description: "" },
];

const mkProp = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  manifestKey: "props/camp/firebarrel",
  sourceName: "firebarrel",
  displayName: "Fire Barrel",
  presentationCategory: "mt-fire-light",
  tags: ["fire", "light", "camp"],
  availabilityState: "live",
  moderationState: "approved",
  tier: "public",
  source: "compiler",
  healthStatus: "healthy",
  healthReasons: [],
  imagePath: "prefabs/firebarrel.png",
  imageUrl: svgThumb(28),
  className: "prop",
  widthTiles: 1,
  heightTiles: 2,
  currentSourceSpineSha256: "aa11",
  reviewedSourceSpineSha256: "aa11",
  version: "v1",
  updatedAt: new Date("2026-07-19T15:00:00Z"),
  ...over,
});

const propItems = [
  mkProp({}),
  mkProp({
    manifestKey: "props/camp/leanto",
    sourceName: "leanto",
    displayName: "Scrap Lean-to",
    presentationCategory: "mt-building",
    imageUrl: svgThumb(90),
    widthTiles: 3,
    heightTiles: 2,
  }),
  mkProp({
    manifestKey: "props/containers/amphora",
    sourceName: "amphora",
    displayName: "Cracked Amphora",
    presentationCategory: "mt-containers",
    availabilityState: "draft",
    moderationState: "draft",
    imageUrl: svgThumb(200),
    tags: ["vessel"],
  }),
  mkProp({
    manifestKey: "props/storage/thornbush-bale",
    sourceName: "thornbale",
    displayName: "Thornbush Bale",
    presentationCategory: "mt-storage",
    healthStatus: "quarantined",
    healthReasons: ["source spine changed"],
    imageUrl: svgThumb(0),
    tags: ["hay"],
  }),
];

const propDetail = {
  aliases: [],
  ...mkProp({}),
  packName: "mt-props-core",
  footprintRows: 1,
  footprint: { x: 0, width: 1 },
  collisionGrid: [[1]],
  sourceTags: ["camp", "engine:light"],
  licenseShareAlike: true,
  electedLicense: "CC-BY-SA-3.0",
  licenseAddl: [
    { kind: "author", value: "bluecarrot16" },
    { kind: "url", value: "https://opengameart.org/content/fire-barrel" },
  ],
  publishedAt: new Date("2026-07-12T10:00:00Z"),
  auditHistory: [
    {
      id: "a3",
      action: "metadata_update",
      actor: "staff:owner",
      field: "tags",
      oldValue: ["fire"],
      newValue: ["fire", "light", "camp"],
      reason: "taxonomy pass",
      at: new Date("2026-07-19T15:00:00Z"),
    },
    {
      id: "a2",
      action: "published",
      actor: "staff:owner",
      reason: "initial review",
      at: new Date("2026-07-12T10:00:00Z"),
    },
  ],
};

const mkReport = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  type: "bug",
  status: "new",
  title: "Placement fails inside claimed plots",
  body: "Every tile shows red inside my plot.",
  category: "map-editor",
  roomId: "maps/settlement/mainstreet.wam",
  buildId: "9f21ac44",
  fingerprint: "fp-1",
  voteCount: 4,
  occurrenceCount: 7,
  reporterSub: "authentik|abc",
  createdAt: new Date("2026-07-18T20:00:00Z"),
  updatedAt: new Date("2026-07-19T09:00:00Z"),
  linkedIssueNumber: null,
  linkedIssueCluster: null,
  ...over,
});

const previewUser = {
  pk: 17,
  username: "traveller@example.com",
  name: "Mad Maxine",
  isActive: true,
  lastLogin: "2026-07-21T19:20:21.000Z",
  dateJoined: "2026-07-20T12:00:00.000Z",
  isSuperuser: false,
  email: "Traveller@Example.COM",
  uid: "ak-user-uid-17",
  path: "users",
  type: "internal",
  uuid: "c727484f-acd5-40db-9fd1-f16dfc1912dd",
  lastUpdated: "2026-07-21T19:20:21.000Z",
};
const previewConnection = {
  pk: 31,
  userPk: 17,
  sourcePk: "source-1",
  sourceSlug: "guild-accounts",
  sourceName: "Guild accounts",
  sourceComponent: "ak-source-oauth-form",
  sourceModel: "authentik_sources_oauth.oauthsource",
  identifier: "guild:42",
  created: "2026-07-20T12:05:00.000Z",
  lastUpdated: "2026-07-21T19:20:21.000Z",
};
const previewPlatformPlayer = {
  id: "21a525e1-9a96-4847-a333-91d277b369c5",
  authentikSub: previewUser.uid,
  email: "traveller@example.com",
  displayName: "Mad Maxine",
  isStaff: false,
  isGm: false,
  outsideId: "42",
  createdAt: "2026-07-20T12:05:00.000Z",
  updatedAt: "2026-07-21T19:18:00.000Z",
};
const previewLint = {
  id: "email-not-normalized:17",
  code: "email-not-normalized",
  severity: "warning",
  title: "Email is not canonical lowercase",
  detail: "Mad Maxine has a case variant that can split source matching.",
  playerKeys: ["ak-17"],
  repairKey: "ak-17",
};
const previewRosterItem = {
  key: "ak-17",
  authentik: previewUser,
  platform: previewPlatformPlayer,
  displayName: "Mad Maxine",
  email: "Traveller@Example.COM",
  loginProvenance: "game",
  sourceConnections: [previewConnection],
  characterCount: 2,
  presence: {
    state: "recent",
    roomUrl: "https://play.example.invalid/_/global/maps/settlement/mainstreet.wam",
    observedAt: "2026-07-22T12:00:00.000Z",
    source: "room-access",
  },
  createdAt: previewUser.dateJoined,
  lint: [previewLint],
  protectedIdentity: false,
  activeBanCount: 1,
};

// ── Render ──────────────────────────────────────────────────────────────────

interface Section {
  file: string;
  title: string;
  kicker: string;
  note: string;
  html: string;
}

// Buildings: two placements in the selected room (a banded storefront + a mansard),
// with the enabled-family set the add-form draws its options from.
const buildingRooms = [
  { id: "room-mainst", worldId: "w-testdev", path: "settlement/mainstreet", name: "Main Street" },
  { id: "room-shelter", worldId: "w-testdev", path: "settlement/shelter", name: "Shelter" },
];
const storedBuildings = [
  {
    id: "b-clinic",
    roomId: "room-mainst",
    kind: "banded",
    x: 6,
    y: 9,
    width: 5,
    depth: 3,
    roofRecipe: "pyramid-hip",
    roofFamily: "slate-mauve",
    floors: [{ family: "brick-red" }, { family: "brick-rose" }],
    storefront: "storefront-cream",
  },
  {
    id: "b-depot",
    roomId: "room-mainst",
    kind: "mansard",
    x: 13,
    y: 9,
    width: 4,
    depth: 3,
    roofFamily: "shingle-rust",
    floors: [{ family: "brick-maroon" }],
    storefront: null,
  },
];
const buildingEnabled = new Set<string>([
  "roof:slate-mauve",
  "roof:red-tile",
  "roof:shingle-rust",
  "wall:brick-red",
  "wall:brick-rose",
  "wall:brick-maroon",
  "storefront:storefront-cream",
  "storefront:storefront-tan",
]);

// Materials: the per-world SET toggle catalog across roof / wall / storefront kinds,
// with a mix of enabled + disabled so both row states + the statline render.
const materialWorlds = [
  { id: "w-testdev", slug: "test-dev", name: "Test / Dev" },
  { id: "w-canon", slug: "canon", name: "Canon" },
];
const materialFamilies = [
  { id: "roof:slate-mauve", name: "Slate (Grey-Mauve)", kind: "roof", enabled: true },
  { id: "roof:cobalt", name: "Cobalt Tile", kind: "roof", enabled: true },
  { id: "roof:red-tile", name: "Red Tile", kind: "roof", enabled: false },
  { id: "roof:shingle-rust", name: "Shingle (Rust)", kind: "roof", enabled: true },
  { id: "wall:brick-red", name: "Brick (Red)", kind: "wall", enabled: true },
  { id: "wall:brick-maroon", name: "Brick (Maroon)", kind: "wall", enabled: false },
  {
    id: "storefront:storefront-cream",
    name: "Storefront (Cream)",
    kind: "storefront",
    enabled: true,
  },
  {
    id: "storefront:storefront-mahogany",
    name: "Storefront (Mahogany)",
    kind: "storefront",
    enabled: false,
  },
];

const releaseNotes = [
  // Version-descending, matching listAllReleaseNotes(): the newest release is
  // the one staff most often need, and drafts sort in by version, not by date.
  {
    id: "note-0-1-3",
    releaseVersion: "0.1.3",
    title: "Shelter interiors",
    body: "Draft \u2014 not yet visible to players.",
    publishedAt: null,
    authoredByPlayerId: "player-staff",
    createdAt: new Date("2026-08-05T09:10:00Z"),
    updatedAt: new Date("2026-08-05T09:10:00Z"),
  },
  {
    id: "note-0-1-2",
    releaseVersion: "0.1.2",
    title: "Travel remembers where you were",
    body: "The Travel tab now opens on the settlement you were last in.\nSigning out no longer bounces you back to Main Street.",
    publishedAt: new Date("2026-08-04T18:00:00Z"),
    authoredByPlayerId: "player-staff",
    createdAt: new Date("2026-08-04T17:40:00Z"),
    updatedAt: new Date("2026-08-04T18:00:00Z"),
  },
];

const sections: Section[] = [
  {
    file: "01-home.html",
    title: "Staff home",
    kicker: "Manage landing",
    note: "Tiles are the section navigation (the strip is suppressed here only).",
    html: managerLayout(config, "Manage", renderStaffToolsHome(), { sectionNav: false }),
  },
  {
    file: "01b-home-frozen.html",
    title: "Staff home — deploy freeze active",
    kicker: "Freeze banner",
    note: "The banner renders in the shared chrome on every manager page while the deploy-freeze flag file exists; writes 423 during this window.",
    html: managerLayout(frozenConfig, "Manage", renderStaffToolsHome(), { sectionNav: false }),
  },
  {
    file: "02-rooms.html",
    title: "Rooms inventory",
    kicker: "Filters + drift chips + lifecycle",
    note: "Toolbar search/filters, clickable statline counts, sticky headers, retired-row treatment; retire lives on the edit page.",
    html: managerLayout(
      config,
      "Rooms",
      renderInventory(
        invRows as never,
        { maps: { version: "9f21ac44b7e0", maps: {} } } as never,
        { retired: "1" },
        {
          filter: { q: "", status: undefined, world: undefined },
          worldOptions: ["manytowns"],
        } as never,
      ),
      { current: "rooms" },
    ),
  },
  {
    file: "03-room-edit.html",
    title: "Room edit",
    kicker: "Lifecycle panel + concurrency",
    note: "World-grouped hub select; hidden updatedAt token 409s stale saves; rust-railed reason-required Retire panel.",
    html: managerLayout(
      config,
      "Edit room",
      renderEditRoomForm(editRoom as never, worlds as never, hubs as never, {}),
      { current: "rooms" },
    ),
  },
  {
    file: "04-room-new-error.html",
    title: "New room — validation failure",
    kicker: "Re-render contract",
    note: "A duplicate-path 400 re-renders with every typed value preserved and an inline alert.",
    html: managerLayout(
      config,
      "New room",
      renderNewRoomPage(
        worlds as never,
        hubs as never,
        {
          prefill: {
            worldId: "w-1",
            hubId: "h-2",
            path: "maps/settlement/market.wam",
            name: "Oldtown Market II",
            description: "A second market room registered by mistake.",
            visibility: "public",
            isEntry: false,
            isListed: true,
            editorVisible: true,
            sortOrder: 500,
            overlayPolicy: "regenerate",
          },
          error: "That path is already registered.",
        } as never,
      ),
      { current: "rooms" },
    ),
  },
  {
    file: "05-player-roster.html",
    title: "Player roster",
    kicker: "Identity + Guild + presence + GM create",
    note: "Source connections, not Authentik user type, determine login provenance; lint rails, degraded presence, and the password-free GM create surface stay explicit.",
    html: managerLayout(
      config,
      "Players",
      renderPlayerRoster(
        {
          items: [
            previewRosterItem,
            {
              ...previewRosterItem,
              key: "ak-18",
              authentik: {
                ...previewUser,
                pk: 18,
                uid: "ak-user-uid-18",
                name: "Dust Walker",
                email: "dust@example.com",
              },
              platform: null,
              displayName: "Dust Walker",
              email: "dust@example.com",
              loginProvenance: "local",
              sourceConnections: [],
              characterCount: 0,
              presence: { state: "unknown", roomUrl: null, observedAt: null, source: null },
              lint: [],
              activeBanCount: 0,
            },
          ],
          total: 2,
          page: 1,
          pageSize: 50,
          lintCount: 1,
          identityAvailability: "available",
          identityError: null,
        } as never,
        {},
        {
          isGm: true,
          createOpen: true,
          createPrefill: {
            username: "new.guide",
            email: "new.guide@example.invalid",
            displayName: "New Guide",
            reason: "Approved local recovery identity",
          },
        },
      ),
      { current: "players" },
    ),
  },
  {
    file: "05-player-detail.html",
    title: "Player detail",
    kicker: "Guarded cross-store + live actions",
    note: "GM identity and permission actions, a live game kick, contextual Matrix mute, platform bans, and append-only audit share one detail grid.",
    html: managerLayout(
      config,
      "Manage Mad Maxine",
      renderPlayerDetail(
        {
          ...previewRosterItem,
          presence: {
            state: "online",
            roomUrl: "https://play.example.invalid/_/global/maps/settlement/mainstreet.wam",
            observedAt: "2026-07-22T12:02:00.000Z",
            source: "game-live",
          },
          sessions: [
            {
              uuid: "b93f4e7c-01e9-4f1b-a6a2-2e521c20dba5",
              current: false,
              userPk: 17,
              lastIp: "192.0.2.10",
              lastUserAgent: "Mozilla/5.0",
              lastUsed: "2026-07-22T11:55:00.000Z",
              expires: "2026-07-23T11:55:00.000Z",
            },
          ],
          sessionsAvailability: "available",
          sessionsError: null,
          characters: [
            { id: "char-1", name: "Maxine", status: "active", outsideId: "101", selected: true },
            { id: "char-2", name: "Ash", status: "inactive", outsideId: "102", selected: false },
          ],
          bans: [
            {
              id: "ban-1",
              scope: "world",
              roomUrl: null,
              reason: "Playtest boundary",
              issuedAt: "2026-07-22T10:00:00.000Z",
              expiresAt: "2026-07-22T14:00:00.000Z",
              liftedAt: null,
              liftedReason: null,
              active: true,
            },
          ],
          audit: [
            {
              id: "1",
              correlationId: "audit-correlation",
              actorPlayerId: "4d7509c2-7a9d-43e6-ad62-4706cb0066e1",
              actorDisplayName: "Owner GM",
              action: "player.ban",
              outcome: "succeeded",
              reason: "Playtest boundary",
              beforeSummary: ["Display name: Mad Maxine", "GM: no"],
              afterSummary: [
                "Scope: world",
                "Ban: 866f4563-bf4d-4876-925d-7164039a30a4",
                "Expires: 2026-07-22T14:00:00.000Z",
              ],
              createdAt: "2026-07-22T10:00:00.000Z",
            },
          ],
          matrixIdentity: {
            mxid: "@mad-maxine:chat.example.invalid",
            providerKey: "oidc-authentik",
            externalId: previewUser.uid,
            verifiedAt: "2026-07-22T11:58:00.000Z",
          },
          matrixModerationAvailable: true,
          matrixMuteActive: false,
          matrixMuteRestorable: false,
          environmentPinnedAdmin: false,
          canDeleteIdentity: false,
        } as never,
        {
          actor: { id: "gm-player", isGm: true },
          authentikPublicUrl: config.authentikPublicUrl,
        },
      ),
      { current: "players" },
    ),
  },
  {
    file: "05-player-lint.html",
    title: "Identity lint",
    kicker: "Cross-store invariant queue",
    note: "Collision and missing-row classes deep-link into the guarded repair surface.",
    html: managerLayout(
      config,
      "Identity lint",
      renderPlayerLint({
        findings: [
          previewLint,
          {
            id: "email-collision:ak-17:ak-18",
            code: "email-collision",
            severity: "danger",
            title: "Two Authentik identities share one canonical email",
            detail: "Select the data-bearing survivor and remove only the zero-data duplicate.",
            playerKeys: ["ak-17", "ak-18"],
            repairKey: "ak-17",
          },
        ],
        identityAvailability: "available",
        identityError: null,
      } as never),
      { current: "players" },
    ),
  },
  {
    file: "05-player-reports.html",
    title: "In-game player reports",
    kicker: "Moderation intake + deleted-target fallback",
    note: "The append-only queue keeps reporter, target, room, reason, timestamp, and correlation visible even when the target identity no longer exists.",
    html: managerLayout(
      config,
      "In-game reports",
      renderPlayerReports({
        items: [
          {
            id: "71",
            correlationId: "3f89e79c-acde-402e-b60c-d1c7dfec2e27",
            reporterPlayerId: "145d5db3-c62d-43fe-8928-a8d9d30a8101",
            reporterDisplayName: "Rook",
            targetPlayerId: previewPlatformPlayer.id,
            targetAuthentikSub: previewUser.uid,
            targetDisplayName: previewRosterItem.displayName,
            targetKey: previewRosterItem.key,
            roomUrl: "https://play.example.invalid/_/global/maps/settlement/mainstreet.wam",
            reason: "Repeated unwanted contact after a clear request to stop.",
            createdAt: "2026-07-22T12:04:00.000Z",
          },
          {
            id: "70",
            correlationId: "8f0fb1f1-c6ab-477f-8768-6b3af2021a94",
            reporterPlayerId: "145d5db3-c62d-43fe-8928-a8d9d30a8101",
            reporterDisplayName: "Rook",
            targetPlayerId: null,
            targetAuthentikSub: "deleted-duplicate-sub",
            targetDisplayName: null,
            targetKey: null,
            roomUrl: "https://play.example.invalid/_/global/maps/interiors/metro.wam",
            reason: "Identity disappeared during staff reconciliation; retain this report.",
            createdAt: "2026-07-22T11:48:00.000Z",
          },
        ],
        truncated: false,
      }),
      { current: "players" },
    ),
  },
  {
    file: "05-avatar-list.html",
    title: "Avatar assets",
    kicker: "Chip diet + corner actions",
    note: "Healthy rows carry no health chip; draft is slate; ✎ manage + state glyph corner overlays; drift disclosure below the rows.",
    html: managerLayout(
      config,
      "Avatar assets",
      renderAvatarAssetList(
        {
          items: avatarItems,
          total: 213,
          page: 2,
          pageSize: 60,
          drift: {
            missingRegistry: [{ manifestKey: "torso_poncho_new", detail: "no policy row" }],
            orphaned: [],
            immutableSpine: [],
          },
        } as never,
        { q: "", page: 2, pageSize: 60 } as never,
        {},
      ),
      { current: "avatars" },
    ),
  },
  {
    file: "06-prop-list.html",
    title: "Prop assets — bulk operations",
    kicker: "Checkbox column + bulk bar",
    note: "Leading checkbox column feeds the bulk bar (publish/enable/disable/set category/add tag/set tier); note the outcome notice and the quarantined row.",
    html: managerLayout(
      config,
      "Prop assets",
      renderPropAssetList(
        {
          items: propItems,
          categories: propCategories.map((category) => category.id),
          total: 1355,
          page: 1,
          pageSize: 60,
          drift: {
            missingRegistry: [],
            orphaned: [],
            sourceSpine: [
              { manifestKey: "props/storage/thornbush-bale", detail: "geometry sha changed" },
            ],
            servedCatalog: {
              state: "current",
              expectedItemCount: 1355,
              itemCount: 1355,
              differenceCount: 0,
              drift: [],
            },
          },
        } as never,
        { q: "", page: 1, pageSize: 60 } as never,
        {
          categories: propCategories as never,
          bulk: { updated: 12, skipped: 3, reason: "already published" },
        },
      ),
      { current: "props" },
    ),
  },
  {
    file: "07-prop-detail.html",
    title: "Prop detail",
    kicker: "Detail grid + shared license partial",
    note: "Explicit detail-grid placement; the shared license partial; compact timestamps; unified Picker category naming.",
    html: managerLayout(
      config,
      "Fire Barrel",
      renderPropAssetDetail(propDetail as never, {}, { categories: propCategories as never }),
      { current: "props" },
    ),
  },
  {
    file: "08-reports-inbox.html",
    title: "Reports inbox",
    kicker: "Single toolbar + sort",
    note: "Status/type tabs + votes/occurrences sort + per-page in one toolbar; row links carry the list context.",
    html: managerLayout(
      config,
      "Reports",
      renderReportInbox(
        {
          items: [
            mkReport({}),
            mkReport({
              type: "feature",
              status: "triaged",
              title: "Add a travel bookmark for my shelter",
              voteCount: 11,
              occurrenceCount: 1,
            }),
            mkReport({
              type: "asset_request",
              status: "linked",
              title: "Victorian shopfront facades",
              voteCount: 9,
              occurrenceCount: 2,
              linkedIssueNumber: 214,
              linkedIssueCluster: {
                issueNumber: 214,
                issueTitle: "Victorian facades wangset",
                issueState: "open",
                reportCount: 3,
                occurrenceCount: 5,
              },
            }),
            mkReport({
              status: "declined",
              title: "Let me delete other players' props",
              voteCount: 0,
              occurrenceCount: 1,
            }),
          ],
          total: 37,
          limit: 25,
          offset: 0,
        } as never,
        { status: "active", type: null, sort: "votes", limit: 25, offset: 0 } as never,
        {},
      ),
      { current: "reports" },
    ),
  },
  {
    file: "09-buildings.html",
    title: "Buildings",
    kicker: "Placements per room + guarded remove",
    note: "Room selector, per-room placement table (a banded storefront + a mansard), and the confirm-guarded remove (data-confirm, P3); the add-building form draws families from the world's enabled set.",
    html: managerLayout(
      config,
      "Buildings",
      renderBuildingsPage(
        buildingRooms as never,
        buildingRooms[0] as never,
        storedBuildings as never,
        buildingEnabled,
        {},
      ),
      { current: "buildings" },
    ),
  },
  {
    file: "10-materials.html",
    title: "Building materials",
    kicker: "Per-world SET toggles + swatches",
    note: "Kind-grouped family catalog (roof / wall / storefront) with swatch previews, enable/disable row-swap toggles, and the bulk select-to-toggle bar.",
    html: managerLayout(
      config,
      "Materials",
      renderMaterialsPage(materialWorlds as never, "w-testdev", materialFamilies as never, {}),
      { current: "materials" },
    ),
  },
  {
    file: "11-releases.html",
    title: "Releases",
    kicker: "Live version + notes authoring",
    note: "Live-version readout from the public /version.json projection, the published/draft note list, and the authoring form pre-filled with the live version.",
    html: managerLayout(
      config,
      "Releases",
      renderReleasesPage(releaseNotes as never, {
        live: { releaseVersion: "0.1.2", buildId: "b3f2c1a9d4e7" },
      }),
      { current: "releases" },
    ),
  },
  {
    file: "12-releases-error.html",
    title: "Releases — validation failure",
    kicker: "Re-render contract + unknown live version",
    note: "A rejected save keeps the submitted draft in the form; the live readout degrades to a named explanation when the release service cannot be reached.",
    html: managerLayout(
      config,
      "Releases",
      renderReleasesPage(releaseNotes as never, {
        live: null,
        error: "Version must be exactly x.y.z, for example 0.1.2.",
        draft: {
          releaseVersion: "0.1",
          title: "Travel is faster now",
          body: "The Travel tab remembers where you were.",
          published: true,
        },
      }),
      { current: "releases" },
    ),
  },
];

// ── Post-process + assemble ─────────────────────────────────────────────────

const here = fileURLToPath(new URL(".", import.meta.url));
const inline = (name: string): string => {
  const { path, type } = theme.file(name)!;
  return `data:${type};base64,${readFileSync(path).toString("base64")}`;
};
const NEUTRALIZE =
  '<script>document.addEventListener("click",function(e){if(e.target.closest("a")){e.preventDefault();}},true);document.addEventListener("submit",function(e){e.preventDefault();e.stopImmediatePropagation();},true);</script>';

let avatarHue = 20;
function inlineAssets(html: string): string {
  return html
    .replace(/\/assets\/theme\/([\w./-]+)/g, (_url, name: string) => inline(name))
    .replace(/src="\/manager\/assets\/avatars\/preview\/[^"]*"/g, () => {
      avatarHue = (avatarHue + 47) % 360;
      return `src="${svgThumb(avatarHue)}"`;
    })
    .replace(/<script>\s*document\.addEventListener\("submit"[\s\S]*?<\/script>\n?/g, "")
    .replace("</body>", `${NEUTRALIZE}</body>`);
}

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

mkdirSync(OUT_DIR, { recursive: true });
const processed = sections.map((section) => ({ ...section, html: inlineAssets(section.html) }));
for (const section of processed) writeFileSync(join(OUT_DIR, section.file), section.html);

const toc = processed.map((s, i) => `<a href="#s${i}">${escapeHtml(s.title)}</a>`).join("");
const body = processed
  .map(
    (s, i) => `
<section id="s${i}">
  <div class="cap">
    <span class="eyebrow">${escapeHtml(s.kicker)}</span>
    <h2>${escapeHtml(s.title)}</h2>
    <p>${escapeHtml(s.note)}</p>
    <div class="widths" data-target="f${i}"><button data-w="1160">desktop 1160</button><button data-w="900">narrow 900</button><button data-w="760">split 760</button></div>
  </div>
  <div class="frame-wrap"><iframe id="f${i}" title="${escapeHtml(s.title)}" srcdoc="${escapeHtml(s.html)}"></iframe></div>
</section>`,
  )
  .join("");

writeFileSync(
  join(OUT_DIR, "index.html"),
  `<title>Manager pages — live-markup preview</title>
<style>
  :root { --bg:#141210; --panel:#1d1a17; --line:#33291f; --ink:#d8cfc0; --dim:#978c7a; --amber:#d99a3d; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--ink); font:15px/1.5 ui-monospace,"Cascadia Mono",Consolas,monospace; padding:1.2rem 1rem 4rem; max-width:1280px; margin:0 auto; }
  header { border-bottom:1px solid var(--line); padding-bottom:.7rem; margin-bottom:1rem; }
  header h1 { color:var(--amber); font-weight:400; font-size:1.25rem; text-transform:uppercase; }
  header p { color:var(--dim); font-size:.8rem; max-width:64ch; }
  nav { position:sticky; top:0; z-index:5; display:flex; flex-wrap:wrap; gap:.3rem .8rem; background:var(--bg); padding:.5rem 0; border-bottom:1px solid var(--line); margin-bottom:1rem; font-size:.75rem; }
  nav a { color:var(--amber); text-decoration:none; } nav a:hover { text-decoration:underline; }
  section { margin:0 0 2rem; }
  .cap { border:1px solid var(--line); border-left:3px solid var(--amber); background:var(--panel); border-radius:5px 5px 0 0; padding:.6rem .8rem; }
  .cap .eyebrow { color:var(--dim); text-transform:uppercase; letter-spacing:.1em; font-size:.66rem; }
  .cap h2 { color:var(--ink); font-weight:400; font-size:1rem; margin:.1rem 0 .2rem; }
  .cap p { color:var(--dim); font-size:.78rem; max-width:90ch; }
  .widths { margin-top:.45rem; display:flex; gap:.35rem; }
  .widths button { background:var(--panel); color:var(--amber); border:1px solid var(--line); border-radius:4px; font:inherit; font-size:.68rem; padding:.2rem .5rem; cursor:pointer; }
  .widths button:hover, .widths button.on { border-color:var(--amber); }
  .frame-wrap { border:1px solid var(--line); border-top:0; border-radius:0 0 5px 5px; background:#0d0b09; padding:.6rem; overflow-x:auto; }
  iframe { display:block; width:1160px; max-width:none; height:740px; border:0; background:var(--bg); margin:0 auto; }
</style>
<header>
  <h1>Manager pages — live-markup preview</h1>
  <p>Exact server markup+CSS from this checkout, rendered with fixture data. Hover, focus, disclosures, and sticky headers are live; navigation and submits are disabled; thumbnails are placeholders.</p>
</header>
<nav>${toc}</nav>
${body}
<script>
  for (const box of document.querySelectorAll(".widths")) {
    const frame = document.getElementById(box.dataset.target);
    const buttons = box.querySelectorAll("button");
    buttons[0].classList.add("on");
    box.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      frame.style.width = button.dataset.w + "px";
      for (const other of buttons) other.classList.toggle("on", other === button);
    });
  }
</script>
`,
);

console.log(`rendered ${processed.length} pages + index -> ${OUT_DIR}`);
