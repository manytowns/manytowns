import { pathToFileURL } from "node:url";
import { createDb } from "@manytowns/db";
import { loadWorldPropManifest } from "./prop-manifest.ts";
import {
  applyWorldPropPresentationPlan,
  parseWorldPropPresentationPlanDocument,
  planWorldPropPresentationTaxonomy,
  rollbackWorldPropPresentationPlan,
  WorldPropPresentationOperationError,
} from "./prop-taxonomy-application.ts";
import { loadPropPresentationTaxonomy } from "./prop-taxonomy.ts";

const MAX_PLAN_BYTES = 16 * 1024 * 1024;

class PropTaxonomyCliInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PropTaxonomyCliInputError";
  }
}

async function readStdin(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_PLAN_BYTES) throw new PropTaxonomyCliInputError("plan-too-large");
    chunks.push(buffer);
  }
  if (bytes === 0) throw new PropTaxonomyCliInputError("plan-required");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PropTaxonomyCliInputError("invalid-json");
  }
}

function parseMutationArgs(args: string[]): { expectedPlanDigest: string } {
  if (
    args.length !== 2 ||
    args[0] !== "--expect-plan-digest" ||
    !/^[0-9a-f]{64}$/u.test(args[1] ?? "")
  ) {
    throw new PropTaxonomyCliInputError("expected-plan-digest-required");
  }
  return { expectedPlanDigest: args[1]! };
}

async function main(args = process.argv.slice(2)): Promise<void> {
  const [command, ...commandArgs] = args;
  if (!(["plan", "apply", "rollback"] as Array<string | undefined>).includes(command)) {
    throw new PropTaxonomyCliInputError("unsupported-command");
  }
  const manifest = loadWorldPropManifest();
  const taxonomy = loadPropPresentationTaxonomy(manifest);
  const { db, pool } = createDb(process.env.DATABASE_URL);
  try {
    if (command === "plan") {
      if (commandArgs.length !== 0) throw new PropTaxonomyCliInputError("unexpected-arguments");
      const plan = await planWorldPropPresentationTaxonomy(db, manifest, taxonomy);
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      return;
    }

    const { expectedPlanDigest } = parseMutationArgs(commandArgs);
    const document = await readStdin();
    const parsed = parseWorldPropPresentationPlanDocument(document, manifest, taxonomy);
    if (parsed.planDigest !== expectedPlanDigest) {
      throw new PropTaxonomyCliInputError("unexpected-plan-digest");
    }
    const result =
      command === "apply"
        ? await applyWorldPropPresentationPlan(db, manifest, taxonomy, parsed)
        : await rollbackWorldPropPresentationPlan(db, manifest, taxonomy, parsed);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await pool.end();
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error: unknown) => {
    const code =
      error instanceof WorldPropPresentationOperationError
        ? error.code
        : error instanceof PropTaxonomyCliInputError
          ? error.message
          : "unexpected-error";
    console.error(`World-prop taxonomy operation failed (${code}); no asset metadata was logged.`);
    process.exitCode = 1;
  });
}
