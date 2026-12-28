import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureCompilerFingerprint,
  captureCompilerSourceState,
  COMPILER_SOURCE_CLOSURE_V1,
  CompilerFingerprintError,
  validateCompilerFingerprint,
} from "../../src/spec/compiler-fingerprint.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function git(repositoryRoot: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repositoryRoot, encoding: "utf8" }).trim();
}

function write(repositoryRoot: string, path: string, contents: string): void {
  const destination = join(repositoryRoot, ...path.split("/"));
  mkdirSync(join(destination, ".."), { recursive: true });
  writeFileSync(destination, contents);
}

function createRepository(): string {
  const repositoryRoot = mkdtempSync(join(tmpdir(), "compiler-fingerprint-"));
  temporaryDirectories.push(repositoryRoot);
  git(repositoryRoot, "init", "--quiet");
  git(repositoryRoot, "config", "user.email", "mapgen-test@example.invalid");
  git(repositoryRoot, "config", "user.name", "Mapgen Test");
  write(repositoryRoot, "package.json", '{"name":"fixture","version":"0.0.1"}\n');
  write(repositoryRoot, "src/z.ts", "export const z = 1;\n");
  write(repositoryRoot, "src/a.ts", "export const a = 1;\n");
  write(repositoryRoot, "outside/not-compiler.txt", "outside\n");
  git(repositoryRoot, "add", ".");
  git(repositoryRoot, "commit", "--quiet", "-m", "fixture");
  return repositoryRoot;
}

function options(repositoryRoot: string) {
  return {
    repositoryRoot,
    sourceClosure: ["src", "package.json"],
    packageJsonPath: "package.json",
  } as const;
}

describe("compiler source fingerprint", () => {
  it("captures a clean, deterministic source manifest and package version", () => {
    const repositoryRoot = createRepository();
    const state = captureCompilerSourceState(options(repositoryRoot));
    const first = captureCompilerFingerprint(options(repositoryRoot));
    const second = captureCompilerFingerprint(options(repositoryRoot));

    expect(state.gitState).toBe("clean");
    expect(state.dirtyPaths).toEqual([]);
    expect(state.manifest.map((entry) => entry.path)).toEqual([
      "package.json",
      "src/a.ts",
      "src/z.ts",
    ]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      packageVersion: "0.0.1",
      gitCommitSha: git(repositoryRoot, "rev-parse", "HEAD"),
      gitState: "clean",
      dirtySourceManifestSha256: null,
      mapSchemaVersion: "map-ir@1",
      cellMaskVersion: "row-spans-v1",
      workAdventureVersion: "1.32.5",
      authorTilePx: 32,
      worldTilePx: 32,
    });
    expect(first.sourceTreeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(first.generatorVersion).toBe(`0.0.1+git.${first.gitCommitSha.slice(0, 12)}`);
  });

  it("ignores changes outside the reviewed closure", () => {
    const repositoryRoot = createRepository();
    write(repositoryRoot, "outside/not-compiler.txt", "changed outside\n");
    write(repositoryRoot, "outside/untracked.txt", "also outside\n");

    expect(captureCompilerSourceState(options(repositoryRoot))).toMatchObject({
      gitState: "clean",
      dirtyPaths: [],
    });
  });

  it("records byte changes and closure-local untracked files", () => {
    const repositoryRoot = createRepository();
    const clean = captureCompilerFingerprint(options(repositoryRoot));
    write(repositoryRoot, "src/a.ts", "export const a = 2;\n");
    write(repositoryRoot, "src/new.ts", "export const added = true;\n");

    const state = captureCompilerSourceState(options(repositoryRoot));
    const fingerprint = captureCompilerFingerprint(options(repositoryRoot));
    expect(state.gitState).toBe("dirty");
    expect(state.dirtyPaths).toEqual(["src/a.ts", "src/new.ts"]);
    expect(state.manifest).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "src/new.ts", executable: false })]),
    );
    expect(fingerprint.sourceTreeSha256).not.toBe(clean.sourceTreeSha256);
    expect(fingerprint.dirtySourceManifestSha256).toBe(fingerprint.sourceTreeSha256);
    expect(fingerprint.generatorVersion).toBe(
      `0.0.1+git.${fingerprint.gitCommitSha.slice(0, 12)}.dirty.${fingerprint.sourceTreeSha256.slice(0, 12)}`,
    );
  });

  it("includes runtime palette inputs in the default compiler closure", () => {
    const repositoryRoot = createRepository();
    write(repositoryRoot, "packages/wa-maps/palette/liberated-lut.json", "{}\n");
    write(repositoryRoot, "packages/wa-maps/palette/master-palette.json", "{}\n");
    git(repositoryRoot, "add", "packages/wa-maps/palette");
    git(repositoryRoot, "commit", "--quiet", "-m", "palette inputs");

    const compilerOptions = {
      repositoryRoot,
      sourceClosure: COMPILER_SOURCE_CLOSURE_V1,
      packageJsonPath: "package.json",
    } as const;
    const clean = captureCompilerFingerprint(compilerOptions);
    write(repositoryRoot, "packages/wa-maps/palette/master-palette.json", '{"changed":true}\n');

    const state = captureCompilerSourceState(compilerOptions);
    const dirty = captureCompilerFingerprint(compilerOptions);
    expect(state.dirtyPaths).toEqual(["packages/wa-maps/palette/master-palette.json"]);
    expect(state.manifest.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        "packages/wa-maps/palette/liberated-lut.json",
        "packages/wa-maps/palette/master-palette.json",
      ]),
    );
    expect(dirty.sourceTreeSha256).not.toBe(clean.sourceTreeSha256);
  });

  it("keeps a deletion record for a tracked closure file", () => {
    const repositoryRoot = createRepository();
    unlinkSync(join(repositoryRoot, "src/a.ts"));

    const state = captureCompilerSourceState(options(repositoryRoot));
    expect(state.dirtyPaths).toEqual(["src/a.ts"]);
    expect(state.manifest).toContainEqual({ path: "src/a.ts", deleted: true });
  });

  it.runIf(process.platform !== "win32")("detects executable-bit changes", () => {
    const repositoryRoot = createRepository();
    chmodSync(join(repositoryRoot, "src/a.ts"), 0o755);

    const state = captureCompilerSourceState(options(repositoryRoot));
    expect(state.dirtyPaths).toEqual(["src/a.ts"]);
    expect(state.manifest).toContainEqual(
      expect.objectContaining({ path: "src/a.ts", executable: true }),
    );
  });

  it.runIf(process.platform !== "win32")(
    "rejects a symbolic-link segment above a nested closure root",
    () => {
      const repositoryRoot = createRepository();
      write(repositoryRoot, "nested/src/a.ts", "export const nested = true;\n");
      git(repositoryRoot, "add", "nested/src/a.ts");
      git(repositoryRoot, "commit", "--quiet", "-m", "nested closure");

      const outside = mkdtempSync(join(tmpdir(), "compiler-fingerprint-outside-"));
      temporaryDirectories.push(outside);
      writeFileSync(join(outside, "a.ts"), "export const nested = true;\n");
      rmSync(join(repositoryRoot, "nested", "src"), { recursive: true, force: true });
      symlinkSync(outside, join(repositoryRoot, "nested", "src"), "dir");

      expect(() =>
        captureCompilerSourceState({
          ...options(repositoryRoot),
          sourceClosure: ["nested/src", "package.json"],
        }),
      ).toThrow(/symbolic-link segment.*nested\/src/);
    },
  );

  it("rejects dirty production capture with actionable closure paths", () => {
    const repositoryRoot = createRepository();
    write(repositoryRoot, "src/new.ts", "export {};\n");

    expect(() =>
      captureCompilerFingerprint({ ...options(repositoryRoot), buildMode: "production" }),
    ).toThrow(/production requires a clean compiler source closure.*src\/new\.ts/);
    expect(() =>
      captureCompilerFingerprint({ ...options(repositoryRoot), buildMode: "production" }),
    ).toThrow(CompilerFingerprintError);
  });

  it("accepts a clean production capture", () => {
    const repositoryRoot = createRepository();
    expect(
      captureCompilerFingerprint({ ...options(repositoryRoot), buildMode: "production" }).gitState,
    ).toBe("clean");
  });

  it("rejects spoofed dirty-manifest and generator cross-fields", () => {
    const repositoryRoot = createRepository();
    const clean = captureCompilerFingerprint(options(repositoryRoot));
    expect(() => validateCompilerFingerprint(clean)).not.toThrow();
    expect(() =>
      validateCompilerFingerprint({ ...clean, generatorVersion: "0.0.1+git.spoofed" }),
    ).toThrow(/generatorVersion/);
    expect(() => validateCompilerFingerprint({ ...clean, gitState: "bogus" } as never)).toThrow(
      /gitState/,
    );
    expect(() => validateCompilerFingerprint({ ...clean, worldTilePx: 16 } as never)).toThrow(
      /worldTilePx/,
    );

    write(repositoryRoot, "src/new.ts", "export {};\n");
    const dirty = captureCompilerFingerprint(options(repositoryRoot));
    expect(() => validateCompilerFingerprint(dirty)).not.toThrow();
    expect(() =>
      validateCompilerFingerprint({ ...dirty, dirtySourceManifestSha256: "0".repeat(64) }),
    ).toThrow(/must equal sourceTreeSha256/);
  });
});
