/**
 * Writes the engine's own art as a library of plain sheets, or says whether a library still has it.
 *
 *   pnpm --filter @manytowns/wa-maps art-library <folder>           write it
 *   pnpm --filter @manytowns/wa-maps art-library <folder> --check   compare
 *
 * It writes only the files of the library, and leaves what else is in the folder alone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { artLibrary } from "../src/art-library.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean", default: false } },
});
const [folder] = positionals;
if (!folder || positionals.length > 1) {
  console.error("Say which folder the library is in.");
  process.exit(2);
}
const at = (path: string) => resolve(process.env.INIT_CWD ?? ".", folder, path);
const files = artLibrary();
if (values.check) {
  const other = [...files].filter(
    ([path, content]) => !existsSync(at(path)) || !content.equals(readFileSync(at(path))),
  );
  for (const [path] of other) console.error(`${path} is not as the engine has it.`);
  process.exitCode = other.length > 0 ? 1 : 0;
} else {
  for (const [path, content] of files) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
  }
  console.log(`${files.size} files are in ${resolve(at("."))}.`);
}
