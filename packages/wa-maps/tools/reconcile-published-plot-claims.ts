import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { reconcilePublishedWorldReleasePlotClaims } from "../src/upload.ts";

async function main(): Promise<void> {
  const bundleDir = process.argv[2];
  if (!bundleDir || process.argv.length !== 3) {
    throw new Error(
      "usage: pnpm --filter @manytowns/wa-maps release:reconcile-claims -- <bundle-directory>",
    );
  }
  const result = await reconcilePublishedWorldReleasePlotClaims(bundleDir);
  console.log(
    `reconciled published world release ${result.buildId}: ` +
      `${result.plotClaims.inserted} inserted, ${result.plotClaims.released} released`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
