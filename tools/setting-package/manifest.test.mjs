import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { MANIFEST_FILENAME, isPortablePath, parseSettingPackage } from "./manifest.mjs";

const fixtures = new URL("./fixtures/", import.meta.url);
const bytes = (path) => readFileSync(new URL(path, fixtures));
const raw = {
  theme: bytes("valid-theme/setting-package.json"),
  bundle: bytes("valid-bundle/setting-package.json"),
};
const fresh = (base = "theme") => JSON.parse(raw[base]);
const sha256 = (input) => createHash("sha256").update(input).digest("hex");
const parse = (manifest) => parseSettingPackage(JSON.stringify(manifest));
const copy = (value) => structuredClone(value);
const rejected = (value, code) =>
  assert.throws(
    () => parse(value),
    (error) => {
      assert.equal(error.code, code, error.message);
      return true;
    },
  );

function file(manifest, path, size = 0) {
  manifest.integrity.files.push({ path, bytes: size, sha256: sha256("") });
  manifest.integrity.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return path;
}

function prop(manifest, id = "chairs", layer = 0) {
  const path = file(manifest, `props/${id}.json`);
  const asset = {
    id,
    kind: "prop-catalog",
    path,
    schemaVersion: "game-prop-catalog@1",
    licenseId: "package",
    scope: "shared-setting",
    pack: { id: `example.${id}`, source: "example.furniture", layer },
  };
  manifest.assets.push(asset);
  return asset;
}

function migration(manifest) {
  const owned = { id: "example.records", version: 1, tables: ["town_notes"] };
  manifest.schemas.owned.push(owned);
  const change = {
    id: "first",
    owner: owned.id,
    order: 1,
    fromVersion: 0,
    toVersion: 1,
    path: file(manifest, "schema/0001.sql"),
    baselinePath: file(manifest, "schema/baseline.json"),
  };
  manifest.schemas.migrations.push(change);
  return change;
}

function allFiles(root, prefix = "") {
  return readdirSync(new URL(prefix, root), { withFileTypes: true })
    .flatMap((entry) => {
      const path = prefix + entry.name;
      if (entry.isDirectory()) return allFiles(root, `${path}/`);
      assert.ok(entry.isFile(), `${path} must be an ordinary fixture file`);
      return [path];
    })
    .sort();
}

for (const [name, folder] of [
  ["theme", "valid-theme"],
  ["bundle", "valid-bundle"],
]) {
  test(`valid ${name} fixture has a complete, byte-exact payload inventory`, () => {
    const manifest = parseSettingPackage(raw[name]);
    const root = new URL(`${folder}/`, fixtures);
    assert.deepEqual(
      allFiles(root).filter((path) => path !== MANIFEST_FILENAME),
      manifest.integrity.files.map((entry) => entry.path),
    );
    for (const entry of manifest.integrity.files) {
      const data = readFileSync(new URL(entry.path, root));
      assert.equal(data.byteLength, entry.bytes, entry.path);
      assert.equal(sha256(data), entry.sha256, entry.path);
    }
    assert.equal(manifest.auth.mode, "host");
    assert.equal(manifest.auth.visitorMode, "off");
    assert.equal(manifest.auth.staffPreview, false);
    assert.deepEqual(JSON.parse(JSON.stringify(manifest.compatibility.engine.builds)), [
      {
        version: "0.4.3",
        revision: "d101661dae8c2b494b63240ddf498e5b6aaae445",
      },
    ]);
    assert.equal(manifest.package.publisher.id, "example.town-makers");
    assert.notEqual(manifest.package.id, folder);
  });
}

test("parses a reviewed code declaration without importing the throwing module", () => {
  assert.match(bytes("valid-bundle/server/game.mjs").toString(), /throw new Error/u);
  const manifest = parseSettingPackage(raw.bundle);
  assert.equal(manifest.entryPoints[1].role, "api-game");
  assert.equal(manifest.dependencies.bundles[0].hostImports[0].specifier, "node:buffer");
  assert.equal(manifest.dependencies.bundles[0].reviewPath, "review/bundle.json");
});

test("retains unsupported optional capability and extension as inert data", () => {
  const manifest = fresh();
  manifest.capabilities.optional.push({ id: "example.extra-colors", version: 7 });
  manifest.extensions.push({
    id: "example.note",
    version: 3,
    required: false,
    data: { label: "Town colors", nested: { values: [1, true, null] } },
  });
  const parsed = parse(manifest);
  assert.equal(parsed.capabilities.optional[0].version, 7);
  assert.equal(parsed.extensions[0].data.nested.values[1], true);
});

test("unknown required capability remains a declaration for later host assessment", () => {
  const manifest = fresh();
  manifest.capabilities.required.push({ id: "example.needed-feature", version: 5 });
  assert.equal(parse(manifest).capabilities.required[0].id, "example.needed-feature");
});

for (const example of JSON.parse(bytes("invalid/cases.json"))) {
  test(`invalid fixture: ${example.name}`, () => {
    const manifest = fresh(example.base);
    for (const change of example.changes) {
      const parent = change.path.slice(0, -1).reduce((value, key) => value[key], manifest);
      const key = change.path.at(-1);
      if (change.op === "delete") delete parent[key];
      else {
        assert.equal(change.op, "set");
        parent[key] = copy(change.value);
      }
    }
    rejected(manifest, example.expected);
  });
}

test("rejects duplicate raw members before structural validation", () => {
  assert.throws(
    () => parseSettingPackage(bytes("invalid/duplicate-members.json")),
    (error) => error.code === "JSON_DUPLICATE",
  );
});

test("requires raw manifest bytes and keeps identities out of package declarations", () => {
  assert.throws(
    () => parseSettingPackage(fresh()),
    (error) => error.code === "JSON_TYPE",
  );
  for (const key of ["directory", "standing", "worldId", "gameDirectory", "activation"]) {
    const manifest = fresh();
    manifest[key] = "town";
    rejected(manifest, "UNKNOWN_FIELD");
  }
});

test("requires closed, explicit fields and bounded field values", () => {
  for (const modify of [
    (m) => {
      m.package.id = "town";
    },
    (m) => {
      m.package.publisher.label = "a".repeat(161);
    },
    (m) => {
      m.package.version = "01.0.0";
    },
    (m) => {
      m.package.version = "1.0.0+build";
    },
    (m) => {
      m.compatibility.engine.builds = [];
    },
    (m) => {
      m.compatibility.apis[0].versions = [0];
    },
    (m) => {
      m.entryPoints = {};
    },
  ]) {
    const manifest = fresh();
    modify(manifest);
    rejected(manifest, "FIELD");
  }
  const missing = fresh();
  delete missing.schemas.migrations;
  rejected(missing, "MISSING_FIELD");
  const missingPackFields = fresh();
  missingPackFields.assets[0].pack = {};
  rejected(missingPackFields, "MISSING_FIELD");
  const unknown = fresh();
  unknown.dependencies.installCommand = "example";
  rejected(unknown, "UNKNOWN_FIELD");
});

test("engine compatibility uses exact version/revision pairs without ambiguous aliases", () => {
  for (const pair of [
    { version: "0.4.3", revision: "a".repeat(40) },
    { version: "0.4.4", revision: "d101661dae8c2b494b63240ddf498e5b6aaae445" },
  ]) {
    const manifest = fresh();
    manifest.compatibility.engine.builds.push(pair);
    rejected(manifest, "DUPLICATE");
  }
  const manifest = fresh();
  manifest.compatibility.engine.builds.push({ version: "0.4.4", revision: "a".repeat(40) });
  assert.equal(parse(manifest).compatibility.engine.builds.length, 2);
  const independentLists = fresh();
  independentLists.compatibility.engine.versions = ["0.4.3"];
  rejected(independentLists, "UNKNOWN_FIELD");
});

test("rejects duplicate registration IDs, API versions and capability overlap", () => {
  for (const modify of [
    (m) => m.entryPoints.push(copy(m.entryPoints[0])),
    (m) => m.compatibility.apis.push(copy(m.compatibility.apis[0])),
    (m) => m.compatibility.apis[0].versions.push(1),
    (m) => m.assets.push(copy(m.assets[0])),
    (m) => m.licenses.push(copy(m.licenses[0])),
    (m) => {
      m.capabilities.required.push({ id: "example.read", version: 1 });
      m.capabilities.optional.push({ id: "example.read", version: 2 });
    },
  ]) {
    const manifest = fresh();
    modify(manifest);
    rejected(manifest, "DUPLICATE");
  }
});

test("roles, export shapes and separately versioned APIs must agree", () => {
  const mismatched = fresh();
  mismatched.entryPoints[0].api = "manytowns.game";
  rejected(mismatched, "ROLE");
  const wrongKind = fresh();
  wrongKind.entryPoints[0].kind = "module";
  rejected(wrongKind, "ROLE");
  for (const versions of [[], [2]]) {
    const manifest = fresh();
    manifest.compatibility.apis = versions.length
      ? [{ id: "manytowns.theme", versions }]
      : [{ id: "example.other", versions: [1] }];
    rejected(manifest, "API_REFERENCE");
  }
  const dataExport = fresh();
  dataExport.entryPoints[0].exportName = "theme";
  rejected(dataExport, "EXPORT");
  const gameExport = fresh("bundle");
  gameExport.entryPoints[1].exportName = null;
  rejected(gameExport, "EXPORT");
  const browser = fresh("bundle");
  Object.assign(browser.entryPoints[1], {
    id: "rp-sheet",
    role: "api-browser",
    api: "manytowns.browser-module",
  });
  browser.compatibility.apis.push({ id: "manytowns.browser-module", versions: [1] });
  rejected(browser, "RESERVED_ENTRY");
});

test("allows one executable Game contract and keeps data roles singular", () => {
  const games = fresh("bundle");
  games.entryPoints.push({ ...games.entryPoints[1], id: "other-rules" });
  rejected(games, "MULTIPLE_GAME");
  const themes = fresh();
  themes.entryPoints.push({ ...themes.entryPoints[0], id: "other-look" });
  rejected(themes, "DUPLICATE_ROLE");
});

test("all module roles need their own exact reviewed-bundle declaration", () => {
  for (const modify of [
    (m) => {
      m.dependencies.bundles[0].entryPointId = "look";
    },
    (m) => {
      m.dependencies.bundles[0].path = "theme/theme.json";
    },
    (m) => {
      m.dependencies.bundles[0].reviewPath = "server/game.mjs";
    },
  ]) {
    const manifest = fresh("bundle");
    modify(manifest);
    rejected(manifest, "DEPENDENCIES");
  }
  const missingReview = fresh("bundle");
  missingReview.dependencies.bundles[0].reviewPath = "review/missing.json";
  rejected(missingReview, "UNINVENTORIED");
  const undeclaredImport = fresh("bundle");
  undeclaredImport.dependencies.bundles[0].hostImports[0].version = 2;
  rejected(undeclaredImport, "API_REFERENCE");
  const traversal = fresh("bundle");
  traversal.dependencies.bundles[0].hostImports[0].specifier = "module/../other";
  rejected(traversal, "DEPENDENCIES");
  const duplicate = fresh("bundle");
  duplicate.dependencies.bundles[0].hostImports.push(
    copy(duplicate.dependencies.bundles[0].hostImports[0]),
  );
  rejected(duplicate, "DUPLICATE");
});

test("accepts all declared executable roles without importing them", () => {
  const manifest = fresh("bundle");
  for (const [role, api] of [
    ["api-browser", "manytowns.browser-module"],
    ["map-build", "manytowns.map-build"],
    ["play-server", "manytowns.play-server"],
    ["play-client", "manytowns.play-client"],
  ]) {
    const id = role;
    const path = file(manifest, `code/${id}.mjs`);
    manifest.compatibility.apis.push({ id: api, versions: [1] });
    manifest.entryPoints.push({
      id,
      kind: "module",
      role,
      path,
      exportName: role === "api-browser" ? null : "game",
      api,
      required: false,
    });
    manifest.dependencies.bundles.push({
      ...copy(manifest.dependencies.bundles[0]),
      entryPointId: id,
      path,
    });
  }
  assert.equal(parse(manifest).dependencies.bundles.length, 5);
});

test("portable paths reject traversal, remote, Windows and encoded ambiguities", () => {
  for (const path of [
    "",
    ".",
    "..",
    "./a",
    "a/../b",
    "a//b",
    "a/",
    "/a",
    "C:/a",
    "C:a",
    "a\\b",
    "//server/a",
    "https://example.com/a",
    "file:a",
    "a%2fb",
    "a?b",
    "a#b",
    "a:b",
    "a b",
    "a.",
    "a/..",
    "nul",
    "aux.txt",
    "COM1.txt",
    "LPT9",
    "é.json",
    "a\u0000b",
    "a".repeat(65),
    "a/".repeat(121),
  ])
    assert.equal(isPortablePath(path), false, JSON.stringify(path));
  for (const path of ["theme/theme.json", "props/CHAIRS-1.json", "_data/a-b_2.txt", "a".repeat(64)])
    assert.equal(isPortablePath(path), true, path);
  assert.equal(isPortablePath(null), false);
});

test("integrity inventory is unique, ASCII sorted and free of path collisions", () => {
  const reversed = fresh();
  reversed.integrity.files.reverse();
  rejected(reversed, "INVENTORY_ORDER");
  const duplicate = fresh();
  file(duplicate, "theme/THEME.json");
  rejected(duplicate, "DUPLICATE");
  const directories = fresh();
  file(directories, "Theme/other.json");
  rejected(directories, "PATH_COLLISION");
  const fileDirectory = fresh();
  file(fileDirectory, "theme");
  rejected(fileDirectory, "PATH_COLLISION");
  const self = fresh();
  file(self, "setting-package.json");
  rejected(self, "SELF_INVENTORY");
});

test("bounds declared payload sizes without claiming to read those bytes", () => {
  const tooLargeFile = fresh();
  tooLargeFile.integrity.files[0].bytes = 4_294_967_297;
  rejected(tooLargeFile, "FIELD");
  const atLimit = fresh();
  atLimit.integrity.files = atLimit.integrity.files.map((entry) => ({ ...entry, bytes: 0 }));
  for (let i = 0; i < 4; i++) file(atLimit, `payload/part${i}.bin`, 4_294_967_296);
  assert.equal(parse(atLimit).integrity.files.length, 6);
  file(atLimit, "payload/extra.bin", 1);
  rejected(atLimit, "INVENTORY_SIZE");
});

test("bounds declarations independently of the JSON reader's general array bound", () => {
  const manifest = fresh();
  manifest.capabilities.optional = Array.from({ length: 256 }, (_, i) => ({
    id: `example.feature-${i}`,
    version: 1,
  }));
  assert.equal(parse(manifest).capabilities.optional.length, 256);
  manifest.capabilities.optional.push({ id: "example.one-more", version: 1 });
  rejected(manifest, "FIELD");
});

test("accepts a bounded full inventory and rejects one more file declaration", () => {
  const manifest = fresh();
  for (let i = manifest.integrity.files.length; i < 4_096; i++)
    manifest.integrity.files.push({
      path: `payload/${String(i).padStart(4, "0")}.bin`,
      bytes: 0,
      sha256: sha256(""),
    });
  manifest.integrity.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  assert.equal(parse(manifest).integrity.files.length, 4_096);
  file(manifest, "payload/extra.bin");
  rejected(manifest, "JSON_LIMIT");
});

test("schema ownership is separate, unique and explicit", () => {
  const valid = fresh();
  migration(valid);
  assert.equal(parse(valid).schemas.migrations[0].owner, "example.records");
  const packageOwner = fresh();
  migration(packageOwner);
  packageOwner.schemas.owned[0].id = packageOwner.package.id;
  rejected(packageOwner, "SCHEMA_OWNER");
  const unknownOwner = fresh();
  migration(unknownOwner).owner = "example.unknown";
  rejected(unknownOwner, "SCHEMA_OWNER");
  const duplicateTable = fresh();
  migration(duplicateTable);
  duplicateTable.schemas.owned.push({ id: "example.other", version: 1, tables: ["town_notes"] });
  rejected(duplicateTable, "DUPLICATE");
  const collision = fresh();
  migration(collision);
  collision.schemas.engineExtensions.push({
    table: "town_notes",
    columns: [{ name: "extra", type: "text", operation: "add" }],
    reviewPath: file(collision, "schema/review.json"),
  });
  rejected(collision, "SCHEMA_OWNER");
});

test("migration declarations retain ordered single-step chains and separate baselines", () => {
  for (const modify of [
    (m) => {
      m.schemas.migrations[0].toVersion = 2;
    },
    (m) => {
      m.schemas.owned[0].version = 2;
    },
  ]) {
    const manifest = fresh();
    migration(manifest);
    modify(manifest);
    rejected(manifest, "MIGRATION_ORDER");
  }
  const sameEvidence = fresh();
  const first = migration(sameEvidence);
  first.baselinePath = first.path;
  rejected(sameEvidence, "MIGRATION_BASELINE");
  const gap = fresh();
  migration(gap);
  gap.schemas.owned[0].version = 3;
  gap.schemas.migrations.push({
    ...gap.schemas.migrations[0],
    id: "third",
    path: file(gap, "schema/0003.sql"),
    order: 2,
    fromVersion: 2,
    toVersion: 3,
  });
  rejected(gap, "MIGRATION_ORDER");
  const duplicateOrder = fresh();
  migration(duplicateOrder);
  duplicateOrder.schemas.migrations.push({
    ...duplicateOrder.schemas.migrations[0],
    id: "second",
    path: file(duplicateOrder, "schema/0002.sql"),
  });
  rejected(duplicateOrder, "DUPLICATE");
});

test("engine schema changes require distinct table ownership and inventoried review evidence", () => {
  const manifest = fresh();
  manifest.schemas.engineExtensions.push({
    table: "characters",
    columns: [{ name: "note", type: "text", operation: "add" }],
    reviewPath: file(manifest, "schema/extension.json"),
  });
  manifest.schemas.migrations.push({
    id: "extension",
    owner: manifest.package.id,
    order: 1,
    fromVersion: 0,
    toVersion: 1,
    path: file(manifest, "schema/extension.sql"),
    baselinePath: file(manifest, "schema/baseline.json"),
  });
  assert.equal(parse(manifest).schemas.engineExtensions[0].table, "characters");
  manifest.schemas.engineExtensions[0].columns.push(
    copy(manifest.schemas.engineExtensions[0].columns[0]),
  );
  rejected(manifest, "DUPLICATE");
});

test("authentication changes and elevated previews need explicit required capabilities", () => {
  for (const [field, value, capability] of [
    ["mode", "package", "manytowns.auth.package"],
    ["visitorMode", "package", "manytowns.visitors.package"],
    ["staffPreview", true, "manytowns.staff-preview"],
  ]) {
    const manifest = fresh("bundle");
    manifest.auth[field] = value;
    rejected(manifest, "CAPABILITY_REFERENCE");
    manifest.capabilities.optional.push({ id: capability, version: 1 });
    rejected(manifest, "CAPABILITY_REFERENCE");
    manifest.capabilities.optional = [];
    manifest.capabilities.required.push({ id: capability, version: 1 });
    assert.equal(parse(manifest).auth[field], value);
    manifest.entryPoints[1].required = false;
    rejected(manifest, "AUTH_ENTRY");
  }
  const visitors = fresh();
  visitors.auth.visitorMode = "engine";
  visitors.capabilities.required.push({ id: "manytowns.visitors.engine", version: 1 });
  assert.equal(parse(visitors).auth.mode, "host");
});

test("logical services reference separate APIs and capability authority", () => {
  const manifest = fresh();
  manifest.compatibility.apis.push({ id: "example.search", versions: [1, 2] });
  manifest.capabilities.required.push({ id: "example.search-read", version: 1 });
  manifest.services.push({
    id: "example.archive",
    api: "example.search",
    versions: [2],
    required: true,
    authority: ["example.search-read"],
  });
  assert.equal(parse(manifest).services[0].versions[0], 2);
  const unsupported = copy(manifest);
  unsupported.services[0].versions = [3];
  rejected(unsupported, "API_REFERENCE");
  const optional = copy(manifest);
  optional.capabilities.optional = optional.capabilities.required;
  optional.capabilities.required = [];
  rejected(optional, "CAPABILITY_REFERENCE");
  const endpoint = copy(manifest);
  endpoint.services[0].endpoint = "https://example.com/archive";
  rejected(endpoint, "UNKNOWN_FIELD");
});

test("licensed data entries preserve subordinate schemas and independent prop identities", () => {
  const manifest = fresh();
  const chairs = prop(manifest);
  const tables = prop(manifest, "tables", 1);
  manifest.compatibility.apis.push({ id: "manytowns.props", versions: [1] });
  manifest.entryPoints.push({
    id: "furniture",
    kind: "data",
    role: "props",
    path: chairs.path,
    exportName: null,
    api: "manytowns.props",
    required: false,
  });
  assert.equal(parse(manifest).assets[2].pack.id, tables.pack.id);
  const wrongSchema = copy(manifest);
  wrongSchema.assets[1].schemaVersion = "game-prop-catalog@2";
  rejected(wrongSchema, "ASSET_SCHEMA");
  const missingPack = copy(manifest);
  missingPack.assets[1].pack = null;
  rejected(missingPack, "PROP_PACK");
  const packagePack = copy(manifest);
  packagePack.assets[1].pack.id = packagePack.package.id;
  rejected(packagePack, "PROP_PACK");
  const layerClash = copy(manifest);
  layerClash.assets[2].pack.layer = 0;
  rejected(layerClash, "PROP_PACK");
  const sourceClash = copy(manifest);
  sourceClash.assets[2].pack.id = sourceClash.assets[1].pack.id;
  rejected(sourceClash, "PROP_PACK");
});

test("assets cannot borrow the package license to override their own restrictions", () => {
  const manifest = fresh();
  prop(manifest);
  manifest.licenses.push({
    ...copy(manifest.licenses[0]),
    id: "restricted",
    redistribution: "restricted",
  });
  manifest.assets[1].licenseId = "restricted";
  rejected(manifest, "ASSET_LICENSE");
  manifest.assets[1].scope = "world";
  assert.equal(parse(manifest).assets[1].licenseId, "restricted");
});

test("all package, asset, notice, evidence and entry references are explicit", () => {
  for (const modify of [
    (m) => {
      m.package.licenseId = "missing";
    },
    (m) => {
      m.assets[0].licenseId = "missing";
    },
  ]) {
    const manifest = fresh();
    modify(manifest);
    rejected(manifest, "LICENSE_REFERENCE");
  }
  for (const field of ["noticePaths", "evidencePaths"]) {
    const manifest = fresh();
    manifest.licenses[0][field] = ["notices/missing.txt"];
    rejected(manifest, "UNINVENTORIED");
  }
  const unlicensedData = fresh();
  unlicensedData.assets = [];
  rejected(unlicensedData, "ASSET_REFERENCE");
  const wrongKind = fresh();
  wrongKind.assets[0].kind = "data";
  rejected(wrongKind, "ASSET_REFERENCE");
});

test("license source metadata is never an endpoint credential channel", () => {
  for (const source of [
    "https://user:password@example.com/license",
    "https://example.com/license?token=example",
    "https://example.com/license#key",
    "https://example.com\\license",
  ]) {
    const manifest = fresh();
    manifest.licenses[0].source = source;
    rejected(manifest, "LICENSE_SOURCE");
  }
});

test("secret and deployment fields remain forbidden inside nested optional metadata", () => {
  for (const key of [
    "secret",
    "password",
    "credentials",
    "private_key",
    "apiKey",
    "accessToken",
    "refresh-token",
    "token",
    "sessionToken",
    "signingKey",
    "authorization",
    "cookie",
    "env",
    "endpoint",
    "issuer",
    "databaseURL",
    "environment",
    "connection_string",
  ]) {
    const manifest = fresh();
    manifest.extensions.push({
      id: "example.note",
      version: 1,
      required: false,
      data: { items: [{ [key]: "example-value" }] },
    });
    assert.throws(
      () => parse(manifest),
      (error) => {
        assert.equal(error.code, "SECRET_FIELD");
        assert.doesNotMatch(error.message, /example-value/u);
        return true;
      },
    );
  }
});

test("declaration parsing does not claim payload verification or host compatibility", () => {
  const declaration = fresh();
  declaration.integrity.files[0].sha256 = "0".repeat(64);
  declaration.compatibility.engine.builds[0] = { version: "9.8.7", revision: "a".repeat(40) };
  const parsed = parse(declaration);
  assert.equal(parsed.integrity.files[0].sha256, "0".repeat(64));
  assert.equal(parsed.compatibility.engine.builds[0].version, "9.8.7");
});
