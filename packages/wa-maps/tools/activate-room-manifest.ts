/**
 * Ordinary room-manifest activation (R100 follow-through): after uploading
 * maps whose ROOM SET changed, post the room list to the api's registry
 * activation endpoint so chat-registry rooms reconcile. Run it where the api
 * is reachable on the compose network:
 *
 *   docker compose <full -f set> exec api \
 *     pnpm --filter @manytowns/wa-maps exec tsx \
 *     tools/activate-room-manifest.ts maps/demo/mainstreet.wam [more .wam …]
 *
 * NOTE: that idiom does NOT work on a deployed host, and deliberately so. This
 * file is not in the api image: `.dockerignore` admits exactly one tool from
 * this directory — reconcile-plot-claims.ts, which the api itself imports — and
 * treats the rest as release tooling rather than an image input. Do not "fix"
 * that by admitting this file; on a host, activate with an equivalent
 * room-manifest@1 POST issued from inside the api container, which already
 * holds REGISTRY_ACTIVATION_TOKEN.
 *
 * Reads REGISTRY_ACTIVATION_TOKEN (and optional REGISTRY_ACTIVATION_URL,
 * default http://127.0.0.1:3000/internal/registry/activate — correct when
 * exec'd inside the api container).
 */

const paths = process.argv.slice(2);
if (!paths.length || !paths.every((p) => /^maps\/[A-Za-z0-9_\-./]+\.wam$/u.test(p))) {
  console.error(
    "usage: tsx tools/activate-room-manifest.ts <maps/...wam> [more]\n" +
      "every argument must be a maps/**.wam room path",
  );
  process.exit(2);
}

const token = process.env.REGISTRY_ACTIVATION_TOKEN;
if (!token || token.length < 32) {
  console.error("REGISTRY_ACTIVATION_TOKEN is required (32+ chars)");
  process.exit(2);
}
const url =
  process.env.REGISTRY_ACTIVATION_URL ?? "http://127.0.0.1:3000/internal/registry/activate";

const response = await fetch(url, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({
    schemaVersion: "room-manifest@1",
    rooms: paths.map((path) => ({ path })),
  }),
  redirect: "error",
});
const body = (await response.json().catch(() => null)) as {
  schemaVersion?: string;
  manifestCount?: number;
  matchedCount?: number;
  createdCount?: number;
  orphanedCount?: number;
  error?: string;
} | null;
if (!response.ok || !body || body.schemaVersion !== "room-manifest-activation@1" || body.error) {
  console.error(`activation failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  process.exit(1);
}
console.log(
  `activated ${body.manifestCount} room(s): ${body.matchedCount} matched, ` +
    `${body.createdCount} created as drafts, ${body.orphanedCount} orphaned flagged for review`,
);
