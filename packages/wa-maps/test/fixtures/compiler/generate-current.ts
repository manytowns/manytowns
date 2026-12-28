import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureCompilerFingerprint } from "../../../src/spec/compiler-fingerprint.ts";

const outputDir = join(dirname(fileURLToPath(import.meta.url)), "current");
const fingerprint = captureCompilerFingerprint({ buildMode: "development" });

mkdirSync(outputDir, { recursive: true });
writeFileSync(
  join(outputDir, "compiler-fingerprint.json"),
  `${JSON.stringify(fingerprint, null, 2)}\n`,
);
console.log(`updated ${join(outputDir, "compiler-fingerprint.json")}`);
