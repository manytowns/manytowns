import { dirname, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertGamePropsFit } from "../packs/shipped.ts";
import { setGameProps } from "../src/game-props.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { captureImmutableFiles } from "../src/spec/immutable-file-snapshot.ts";
import {
  V5bHEvidenceError,
  classifyV5bHCandidateDelta,
  parseV5bHEvidenceBytes,
  verifyV5bHCandidateForRelease,
  writeV5bHEvidenceCandidate,
  type V5bHCandidateDelta,
  type V5bHFieldDelta,
} from "../src/v5b-h-evidence.ts";

/** The folders in `games` whose props the release has. */
interface WhoseProps {
  readonly game?: string;
  readonly setting?: string;
  readonly themes?: string;
}

type Command =
  | {
      kind: "prepare";
      outputPath: string;
      authorizationReference: string;
      whose: WhoseProps;
    }
  | {
      kind: "check";
      evidencePath: string;
      whose: WhoseProps;
    }
  | {
      kind: "diff";
      approvedPath: string;
      candidatePath: string;
    };

function usage(): never {
  throw new V5bHEvidenceError(
    "usage: prepare --authorization-reference <nonsecret-id> --output <new-path> [--game <game> [--setting <setting>] [--themes <pack,pack>]] " +
      "| check --evidence <existing-path> [--game <game> [--setting <setting>] [--themes <pack,pack>]] " +
      "| diff --approved <approved-path> --candidate <fresh-path>",
  );
}

function option(args: readonly string[], name: string): string {
  const index = args.indexOf(name);
  if (index < 0 || index + 1 >= args.length || args[index + 1]!.startsWith("--")) {
    usage();
  }
  if (args.indexOf(name, index + 1) >= 0) usage();
  return args[index + 1]!;
}

/** The game and the setting that `prepare` and `check` may name, and the other options. */
function splitGame(args: readonly string[]): { own: readonly string[]; whose: WhoseProps } {
  const whose: { game?: string; setting?: string; themes?: string } = {};
  let own = args;
  for (const name of ["game", "setting", "themes"] as const) {
    const at = own.indexOf(`--${name}`);
    if (at < 0) continue;
    whose[name] = option(own, `--${name}`);
    own = own.toSpliced(at, 2);
  }
  if ((whose.setting ?? whose.themes) !== undefined && whose.game === undefined) usage();
  return { own, whose };
}

/** Puts in the props the release will have, as the game's own release script does. */
function useProps({ game, setting, themes }: WhoseProps): void {
  setGameProps(
    game === undefined
      ? undefined // Whether the game may have its setting's bought art is said, and checked, where the game starts.
      : readGameProps(game, { setting, boughtArt: true, themes: themes?.split(",") }),
  );
  assertGamePropsFit();
}

function parseCommand(args: readonly string[]): Command {
  const [verb, ...all] = args;
  const { own: rest, whose } =
    verb === "prepare" || verb === "check" ? splitGame(all) : { own: all, whose: {} };
  if (verb === "prepare") {
    if (
      rest.length !== 4 ||
      rest.some(
        (value, index) =>
          index % 2 === 0 && value !== "--authorization-reference" && value !== "--output",
      )
    ) {
      usage();
    }
    return {
      kind: "prepare",
      outputPath: option(rest, "--output"),
      authorizationReference: option(rest, "--authorization-reference"),
      whose,
    };
  }
  if (verb === "check") {
    if (rest.length !== 2 || rest[0] !== "--evidence") usage();
    return {
      kind: "check",
      evidencePath: option(rest, "--evidence"),
      whose,
    };
  }
  if (verb === "diff") {
    if (
      rest.length !== 4 ||
      rest.some(
        (value, index) => index % 2 === 0 && value !== "--approved" && value !== "--candidate",
      )
    ) {
      usage();
    }
    return {
      kind: "diff",
      approvedPath: option(rest, "--approved"),
      candidatePath: option(rest, "--candidate"),
    };
  }
  usage();
}

function captureEvidenceFile(pathValue: string): Buffer {
  const absolutePath = resolve(pathValue);
  const directory = dirname(absolutePath);
  const filename = basename(absolutePath);
  const bytes = captureImmutableFiles(directory, [filename]).get(filename);
  if (!bytes) throw new V5bHEvidenceError("evidence candidate was not captured");
  return bytes;
}

/** Every delta is printed; a fast path must never hide what it classified. */
function reportDeltaSection(label: string, deltas: readonly V5bHFieldDelta[]): void {
  if (deltas.length === 0) return;
  console.log(`\n${label} (${deltas.length}):`);
  for (const delta of deltas) {
    console.log(`  ${delta.field}`);
    console.log(`    approved:  ${delta.approved}`);
    console.log(`    candidate: ${delta.candidate}`);
  }
}

function reportDelta(delta: V5bHCandidateDelta): void {
  reportDeltaSection("IDENTITY (which commit prepared it)", delta.identity);
  reportDeltaSection("ENVIRONMENT (reproduction toolchain)", delta.environment);
  reportDeltaSection("POSTURE (scope, status, checks)", delta.posture);
  reportDeltaSection("CONTENT (the reviewed corpus)", delta.content);
  console.log("");
  if (delta.verdict === "green") {
    console.log(
      "GREEN — corpus, environment, and posture are byte-identical; only identity moved.",
    );
    console.log("A prior full packet review still describes this candidate exactly.");
    console.log("Owner action: a delta attestation may stand in for a packet review.");
    return;
  }
  if (delta.verdict === "amber") {
    console.log("AMBER — the reviewed corpus is identical, but environment or posture moved.");
    console.log("Owner action: a short delta attestation naming the moved field(s) above.");
    return;
  }
  console.log(`RED — ${delta.content.length} corpus entr(ies) differ; this is a new corpus.`);
  console.log("Owner action: full packet review, as for any first candidate.");
}

export function runV5bHEvidenceCli(args: readonly string[]): void {
  const command = parseCommand(args);
  if (command.kind === "prepare") {
    useProps(command.whose);
    const evidence = writeV5bHEvidenceCandidate({
      outputPath: command.outputPath,
      authorizationReference: command.authorizationReference,
    });
    console.log(`V5b-H candidate written: ${resolve(command.outputPath)}`);
    console.log(`source ${evidence.source.gitCommitSha}; status ${evidence.status}`);
    console.log("No generation, upload, transfer, publication, or activation ran.");
    return;
  }

  if (command.kind === "diff") {
    // Both documents are read through the same confined capture `check` uses,
    // so a symlinked or mutated candidate cannot be classified as GREEN.
    const approved = parseV5bHEvidenceBytes(captureEvidenceFile(command.approvedPath));
    const candidate = parseV5bHEvidenceBytes(captureEvidenceFile(command.candidatePath));
    const delta = classifyV5bHCandidateDelta(approved, candidate);
    console.log(`approved:  ${resolve(command.approvedPath)}`);
    console.log(`           source ${approved.source.gitCommitSha}`);
    console.log(`candidate: ${resolve(command.candidatePath)}`);
    console.log(`           source ${candidate.source.gitCommitSha}`);
    reportDelta(delta);
    console.log("");
    console.log("Read-only classification. Nothing was approved, generated, or deployed.");
    // Nonzero on RED so a script cannot mistake a corpus change for a fast path.
    if (delta.verdict === "red") process.exitCode = 1;
    return;
  }

  useProps(command.whose);
  const evidenceBytes = captureEvidenceFile(command.evidencePath);
  const { evidence } = verifyV5bHCandidateForRelease({ evidenceBytes });
  console.log(`V5b-H candidate verified: ${resolve(command.evidencePath)}`);
  console.log(`source ${evidence.source.gitCommitSha}; status ${evidence.status}`);
  console.log("No generation, upload, transfer, publication, or activation ran.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runV5bHEvidenceCli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
