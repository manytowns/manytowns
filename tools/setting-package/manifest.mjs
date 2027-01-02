/** MT-01: parse declarations only. Never reads payloads, imports code or assesses a host. */
import { MANIFEST, ROLES, ASSET_SCHEMAS } from "./contract.mjs";
import { parseStrictJson } from "./strict-json.mjs";

export const MANIFEST_FILENAME = "setting-package.json";

export class ManifestError extends Error {
  constructor(code, path, message) {
    super(`${path}: ${message}`);
    this.name = "ManifestError";
    this.code = code;
    this.path = path;
  }
}
const fail = (code, path, message) => {
  throw new ManifestError(code, path, message);
};

/** Portable spelling, deliberately narrower than any operating system's path grammar. */
export function isPortablePath(value) {
  if (typeof value !== "string" || value.length > 240 || value.length === 0) return false;
  return value
    .split("/")
    .every(
      (part) =>
        part.length <= 64 &&
        /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/u.test(part) &&
        !part.endsWith(".") &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(part),
    );
}

function validate(value, rule, at) {
  const invalid = () => fail("FIELD", at, "Invalid field value.");
  switch (rule.type) {
    case "nullable":
      if (value !== null) validate(value, rule.value, at);
      break;
    case "enum":
      if (!rule.values.includes(value)) invalid();
      break;
    case "boolean":
      if (typeof value !== "boolean") invalid();
      break;
    case "integer":
      if (!Number.isSafeInteger(value) || value < rule.min || value > rule.max) invalid();
      break;
    case "string":
      if (
        typeof value !== "string" ||
        value.length < rule.min ||
        value.length > rule.max ||
        (rule.pattern && !rule.pattern.test(value))
      )
        invalid();
      break;
    case "path":
      if (!isPortablePath(value)) fail("PATH", at, "Use a portable package-relative file path.");
      break;
    case "array":
      if (!Array.isArray(value) || value.length < rule.min || value.length > rule.max) invalid();
      value.forEach((item, index) => validate(item, rule.items, `${at}[${index}]`));
      break;
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
      if (Object.keys(value).some((key) => !Object.hasOwn(rule.properties, key)))
        fail("UNKNOWN_FIELD", at, "Unknown structural field.");
      for (const [key, child] of Object.entries(rule.properties)) {
        if (!Object.hasOwn(value, key))
          fail("MISSING_FIELD", `${at}.${key}`, "Required field is absent.");
        validate(value[key], child, `${at}.${key}`);
      }
      break;
    }
    case "metadata":
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
      break;
    default:
      throw new Error("Unknown internal contract rule.");
  }
}

function unique(items, key, at) {
  const seen = new Set();
  for (const item of items) {
    const name = key(item);
    if (seen.has(name)) fail("DUPLICATE", at, "Duplicate declaration.");
    seen.add(name);
  }
}

// Metadata is not a configuration channel, even in unsupported optional extensions.
function checkMetadata(value, at = "$") {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (
      /secret|password|credential|(?:private|api|signing|session|encryption)[-_]?key|token|authorization|cookie|environment|connection[-_]?string|endpoint|issuer|database[-_]?url|^env$/iu.test(
        key,
      )
    )
      fail("SECRET_FIELD", at, "Secret or deployment configuration fields are forbidden.");
    checkMetadata(child, at);
  }
}

function checkReferences(m) {
  const apiById = new Map(m.compatibility.apis.map((api) => [api.id, api.versions]));
  unique(m.compatibility.apis, (item) => item.id, "$.compatibility.apis");
  for (const api of m.compatibility.apis)
    unique(api.versions, (version) => version, "$.compatibility.apis");
  // A commit cannot claim two release numbers, and a release cannot name two commits.
  unique(m.compatibility.engine.builds, (item) => item.version, "$.compatibility.engine.builds");
  unique(m.compatibility.engine.builds, (item) => item.revision, "$.compatibility.engine.builds");
  unique(m.entryPoints, (item) => item.id, "$.entryPoints");
  unique(
    [...m.capabilities.required, ...m.capabilities.optional],
    (item) => item.id,
    "$.capabilities",
  );
  unique(m.schemas.owned, (item) => item.id, "$.schemas.owned");
  unique(
    m.schemas.owned.flatMap((item) => item.tables),
    (item) => item,
    "$.schemas.owned",
  );
  unique(m.schemas.engineExtensions, (item) => item.table, "$.schemas.engineExtensions");
  unique(m.schemas.migrations, (item) => item.id, "$.schemas.migrations");
  unique(m.schemas.migrations, (item) => item.order, "$.schemas.migrations");
  unique(m.schemas.migrations, (item) => item.path, "$.schemas.migrations");
  unique(m.services, (item) => item.id, "$.services");
  unique(m.assets, (item) => item.id, "$.assets");
  unique(m.assets, (item) => item.path, "$.assets");
  unique(m.licenses, (item) => item.id, "$.licenses");
  unique(m.extensions, (item) => item.id, "$.extensions");
  unique(m.dependencies.bundles, (item) => item.entryPointId, "$.dependencies.bundles");

  const files = m.integrity.files;
  unique(files, (item) => item.path.toLowerCase(), "$.integrity.files");
  const inventory = new Set(files.map((file) => file.path));
  const pathSpellings = new Map();
  let totalBytes = 0;
  let last = "";
  for (const file of files) {
    if (file.path <= last)
      fail("INVENTORY_ORDER", "$.integrity.files", "Inventory must be sorted by ASCII path.");
    last = file.path;
    if (file.path.toLowerCase() === MANIFEST_FILENAME)
      fail("SELF_INVENTORY", "$.integrity.files", "The manifest is pinned separately.");
    totalBytes += file.bytes;
    if (totalBytes > 17179869184)
      fail("INVENTORY_SIZE", "$.integrity.files", "Declared payload exceeds 16 GiB.");
    const parts = file.path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const lower = prefix.toLowerCase();
      if (pathSpellings.has(lower) && pathSpellings.get(lower) !== prefix)
        fail("PATH_COLLISION", "$.integrity.files", "Case-colliding path components.");
      pathSpellings.set(lower, prefix);
      if (i < parts.length && inventory.has(prefix))
        fail("PATH_COLLISION", "$.integrity.files", "A file cannot also be a directory.");
    }
  }
  const reference = (path, at) => {
    if (!inventory.has(path))
      fail("UNINVENTORIED", at, "Referenced file is missing from the integrity inventory.");
  };
  const apiReference = (id, versions, at) => {
    const declared = apiById.get(id);
    if (!declared || !versions.every((version) => declared.includes(version)))
      fail("API_REFERENCE", at, "API versions must be declared separately.");
  };
  const requiredCapabilities = new Set(
    m.capabilities.required.map((cap) => `${cap.id}@${cap.version}`),
  );
  const allCapabilities = new Set(
    [...m.capabilities.required, ...m.capabilities.optional].map((cap) => cap.id),
  );
  const needs = (id, at) => {
    if (!requiredCapabilities.has(`${id}@1`))
      fail("CAPABILITY_REFERENCE", at, "Explicit required capability version 1 is needed.");
  };
  for (const entry of m.entryPoints) {
    const role = ROLES[entry.role];
    if (entry.kind !== role.kind || entry.api !== role.api)
      fail("ROLE", "$.entryPoints", "Entry kind and API must match its role.");
    apiReference(entry.api, [1], "$.entryPoints");
    if (
      (role.named && entry.exportName === null) ||
      (entry.kind === "data" && entry.exportName !== null)
    )
      fail("EXPORT", "$.entryPoints", "Invalid export for this role.");
    if (entry.role === "api-browser" && entry.id.startsWith("rp-"))
      fail(
        "RESERVED_ENTRY",
        "$.entryPoints",
        "The rp- browser namespace is reserved by the engine.",
      );
    reference(entry.path, "$.entryPoints");
  }
  // A setting can have many role entries, but only one Game contract. Packs stay data-only.
  if (m.entryPoints.filter((entry) => entry.role === "api-game").length > 1)
    fail("MULTIPLE_GAME", "$.entryPoints", "At most one executable Game contract per package.");
  for (const role of ["theme", "props", "characters"]) {
    if (m.entryPoints.filter((entry) => entry.role === role).length > 1)
      fail("DUPLICATE_ROLE", "$.entryPoints", "Data role is declared more than once.");
  }
  const modules = m.entryPoints.filter((entry) => entry.kind === "module");
  if (modules.length !== m.dependencies.bundles.length)
    fail(
      "DEPENDENCIES",
      "$.dependencies",
      "Every module needs exactly one reviewed bundle declaration.",
    );
  for (const bundle of m.dependencies.bundles) {
    const entry = modules.find((entry) => entry.id === bundle.entryPointId);
    if (!entry || entry.path !== bundle.path)
      fail("DEPENDENCIES", "$.dependencies", "Bundle must name its module entry and exact path.");
    reference(bundle.reviewPath, "$.dependencies.bundles");
    if (bundle.reviewPath === bundle.path)
      fail("DEPENDENCIES", "$.dependencies", "Dependency review must be a separate evidence file.");
    unique(bundle.hostImports, (item) => item.specifier, "$.dependencies.bundles.hostImports");
    for (const imported of bundle.hostImports) {
      if (imported.specifier.split("/").some((part) => part === "." || part === ".."))
        fail("DEPENDENCIES", "$.dependencies", "Ambiguous host import.");
      apiReference(imported.api, [imported.version], "$.dependencies.bundles.hostImports");
    }
  }
  const owned = new Map(m.schemas.owned.map((schema) => [schema.id, schema]));
  if (owned.has(m.package.id))
    fail("SCHEMA_OWNER", "$.schemas.owned", "Logical schema ID must differ from package ID.");
  for (const ext of m.schemas.engineExtensions) {
    unique(ext.columns, (item) => item.name, "$.schemas.engineExtensions");
    if (m.schemas.owned.some((schema) => schema.tables.includes(ext.table)))
      fail("SCHEMA_OWNER", "$.schemas", "Owned and engine tables must be separate.");
    reference(ext.reviewPath, "$.schemas.engineExtensions");
  }
  let previousOrder = 0;
  const previousVersion = new Map();
  for (const migration of m.schemas.migrations) {
    if (
      !owned.has(migration.owner) &&
      !(migration.owner === m.package.id && m.schemas.engineExtensions.length)
    )
      fail(
        "SCHEMA_OWNER",
        "$.schemas.migrations",
        "Migration owner must be a declared schema or reviewed engine extension owner.",
      );
    if (migration.order <= previousOrder || migration.toVersion !== migration.fromVersion + 1)
      fail(
        "MIGRATION_ORDER",
        "$.schemas.migrations",
        "Migrations must be ordered single-version steps.",
      );
    if (
      previousVersion.has(migration.owner) &&
      previousVersion.get(migration.owner) !== migration.fromVersion
    )
      fail("MIGRATION_ORDER", "$.schemas.migrations", "Migration chain has a gap or overlap.");
    if (owned.has(migration.owner) && migration.toVersion > owned.get(migration.owner).version)
      fail("MIGRATION_ORDER", "$.schemas.migrations", "Migration exceeds declared schema version.");
    previousOrder = migration.order;
    previousVersion.set(migration.owner, migration.toVersion);
    reference(migration.path, "$.schemas.migrations");
    reference(migration.baselinePath, "$.schemas.migrations");
    if (migration.path === migration.baselinePath)
      fail(
        "MIGRATION_BASELINE",
        "$.schemas.migrations",
        "Baseline evidence must be separate from SQL.",
      );
  }
  for (const [owner, version] of previousVersion) {
    if (owned.has(owner) && owned.get(owner).version !== version)
      fail(
        "MIGRATION_ORDER",
        "$.schemas.migrations",
        "Migration chain must end at declared schema version.",
      );
  }
  if (m.auth.mode === "package") needs("manytowns.auth.package", "$.auth");
  if (m.auth.visitorMode !== "off") needs(`manytowns.visitors.${m.auth.visitorMode}`, "$.auth");
  if (m.auth.staffPreview) needs("manytowns.staff-preview", "$.auth");
  if (
    (m.auth.mode === "package" || m.auth.visitorMode === "package" || m.auth.staffPreview) &&
    !m.entryPoints.some((entry) => entry.role === "api-game" && entry.required)
  )
    fail("AUTH_ENTRY", "$.auth", "Package authentication and previews need a required Game entry.");
  for (const service of m.services) {
    unique(service.versions, (v) => v, "$.services");
    unique(service.authority, (v) => v, "$.services");
    apiReference(service.api, service.versions, "$.services");
    for (const authority of service.authority) {
      if (
        !allCapabilities.has(authority) ||
        (service.required && !m.capabilities.required.some((cap) => cap.id === authority))
      )
        fail(
          "CAPABILITY_REFERENCE",
          "$.services",
          "Service authority must reference capabilities with matching required status.",
        );
    }
  }
  const licenses = new Map(m.licenses.map((license) => [license.id, license]));
  if (!licenses.has(m.package.licenseId))
    fail("LICENSE_REFERENCE", "$.package", "Package license is missing.");
  for (const license of m.licenses) {
    unique(license.noticePaths, (p) => p, "$.licenses");
    unique(license.evidencePaths, (p) => p, "$.licenses");
    for (const path of [...license.noticePaths, ...license.evidencePaths])
      reference(path, "$.licenses");
    // This is metadata validation, not a URL fetch. No endpoint credentials, queries or fragments.
    let url;
    try {
      url = new URL(license.source);
    } catch {
      fail("LICENSE_SOURCE", "$.licenses", "Invalid source URL.");
    }
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      license.source.includes("\\")
    )
      fail(
        "LICENSE_SOURCE",
        "$.licenses",
        "Source must be a plain HTTPS reference without credentials or parameters.",
      );
  }
  const packs = new Map();
  const layers = new Map();
  for (const asset of m.assets) {
    reference(asset.path, "$.assets");
    const license = licenses.get(asset.licenseId);
    if (!license) fail("LICENSE_REFERENCE", "$.assets", "Asset license is missing.");
    if (asset.schemaVersion !== ASSET_SCHEMAS[asset.kind])
      fail("ASSET_SCHEMA", "$.assets", "Unsupported subordinate schema version.");
    if (asset.scope === "shared-setting" && license.redistribution !== "allowed")
      fail("ASSET_LICENSE", "$.assets", "Shared setting assets must permit redistribution.");
    const prop = asset.kind.startsWith("prop-");
    if (prop !== (asset.pack !== null))
      fail(
        "PROP_PACK",
        "$.assets",
        "Prop assets require an independent pack identity; other assets cannot supply one.",
      );
    if (asset.pack) {
      const pack = asset.pack;
      if (pack.id === m.package.id)
        fail(
          "PROP_PACK",
          "$.assets",
          "Pack identity must differ from the setting package identity.",
        );
      const declaration = `${pack.source}@${pack.layer}`;
      if (packs.has(pack.id) && packs.get(pack.id) !== declaration)
        fail("PROP_PACK", "$.assets", "Conflicting prop pack source or layer.");
      if (layers.has(pack.layer) && layers.get(pack.layer) !== pack.id)
        fail("PROP_PACK", "$.assets", "Prop pack layers must be unambiguous.");
      packs.set(pack.id, declaration);
      layers.set(pack.layer, pack.id);
    }
  }
  for (const entry of m.entryPoints.filter((entry) => entry.kind === "data")) {
    const kind = entry.role === "props" ? "prop-catalog" : entry.role;
    if (!m.assets.some((asset) => asset.path === entry.path && asset.kind === kind))
      fail(
        "ASSET_REFERENCE",
        "$.entryPoints",
        "Data entry must name a licensed asset with the matching contract.",
      );
  }
}

/** Accept raw bytes or text only: already-parsed objects have lost duplicate-member evidence. */
export function parseSettingPackage(input) {
  const value = parseStrictJson(input);
  if (value?.schemaVersion !== "setting-package@1")
    fail("SCHEMA_VERSION", "$.schemaVersion", "Unsupported setting package manifest version.");
  validate(value, MANIFEST, "$");
  checkMetadata(value);
  checkReferences(value);
  return value;
}
