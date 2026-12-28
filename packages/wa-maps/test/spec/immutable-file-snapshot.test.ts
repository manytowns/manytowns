import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCanonicalSnapshotPath,
  captureImmutableFiles,
  captureImmutableTree,
  ImmutableFileSnapshotError,
} from "../../src/spec/immutable-file-snapshot.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "immutable-file-snapshot-"));
  temporaryDirectories.push(root);
  return root;
}

function write(root: string, path: string, contents: string): void {
  const destination = join(root, ...path.split("/"));
  mkdirSync(join(destination, ".."), { recursive: true });
  writeFileSync(destination, contents);
}

describe.runIf(process.platform === "linux")("immutable file snapshot", () => {
  it("captures requested files in deterministic UTF-8 byte order", () => {
    const root = temporaryRoot();
    write(root, "tree/z.txt", "z");
    write(root, "tree/a.txt", "a");
    write(root, "top.txt", "top");

    const snapshot = captureImmutableFiles(root, ["tree/z.txt", "top.txt", "tree/a.txt"]);

    expect([...snapshot.keys()]).toEqual(["top.txt", "tree/a.txt", "tree/z.txt"]);
    expect(snapshot.get("top.txt")?.toString("utf8")).toBe("top");
    expect(snapshot.get("tree/a.txt")?.toString("utf8")).toBe("a");
    expect(snapshot.get("tree/z.txt")?.toString("utf8")).toBe("z");
  });

  it("captures a recursive tree with root-relative keys and an exact expected set", () => {
    const root = temporaryRoot();
    write(root, "inputs/z.txt", "z");
    write(root, "inputs/nested/b.txt", "b");
    write(root, "inputs/nested/a.txt", "a");
    mkdirSync(join(root, "inputs/empty"));

    const snapshot = captureImmutableTree(root, "inputs", {
      expectedFiles: ["inputs/z.txt", "inputs/nested/b.txt", "inputs/nested/a.txt"],
    });

    expect([...snapshot.keys()]).toEqual([
      "inputs/nested/a.txt",
      "inputs/nested/b.txt",
      "inputs/z.txt",
    ]);
  });

  it("fails closed when the recursive file inventory differs from the expected set", () => {
    const root = temporaryRoot();
    write(root, "inputs/a.txt", "a");
    write(root, "inputs/unexpected.txt", "unexpected");

    expect(() =>
      captureImmutableTree(root, "inputs", {
        expectedFiles: ["inputs/a.txt", "inputs/missing.txt"],
      }),
    ).toThrow(/exact expected set.*missing "inputs\/missing\.txt".*unexpected/u);

    expect(() =>
      captureImmutableTree(root, "inputs", {
        expectedFiles: ["outside.txt"],
      }),
    ).toThrow(/root-relative descendants/u);
  });

  it("rejects traversal, platform, URL-like, non-NFC, and ambiguous paths", () => {
    const root = temporaryRoot();
    const unsafePaths = [
      "../outside.txt",
      "/absolute.txt",
      "C:/windows.txt",
      "tree\\windows.txt",
      "tree//empty.txt",
      "tree/./dot.txt",
      "tree/../parent.txt",
      "tree/%2e%2e/encoded.txt",
      "tree/file.txt?query",
      "tree/file.txt#fragment",
      "tree/ padded.txt",
      `tree/${"e\u0301"}.txt`,
    ];

    for (const path of unsafePaths) {
      expect(
        () => assertCanonicalSnapshotPath(path),
        `expected ${JSON.stringify(path)} to be rejected`,
      ).toThrow(ImmutableFileSnapshotError);
    }
  });

  it("rejects a symbolic-link root", () => {
    const sandbox = temporaryRoot();
    const realRoot = join(sandbox, "real");
    const linkedRoot = join(sandbox, "linked");
    mkdirSync(realRoot);
    write(realRoot, "file.txt", "bytes");
    symlinkSync(realRoot, linkedRoot, "dir");

    expect(() => captureImmutableFiles(linkedRoot, ["file.txt"])).toThrow(
      /root must not be a symbolic link/u,
    );
  });

  it("rejects intermediate, final, and recursively discovered symbolic links", () => {
    const root = temporaryRoot();
    const outside = temporaryRoot();
    write(outside, "outside.txt", "outside");
    mkdirSync(join(root, "inputs", "nested"), { recursive: true });
    write(root, "inputs/nested/inside.txt", "inside");
    symlinkSync(outside, join(root, "inputs", "external-directory"), "dir");
    symlinkSync(join(outside, "outside.txt"), join(root, "inputs", "external-file.txt"), "file");
    symlinkSync(join(root, "inputs"), join(root, "linked-inputs"), "dir");

    expect(() => captureImmutableFiles(root, ["inputs/external-directory/outside.txt"])).toThrow(
      /must not be a symbolic link/u,
    );
    expect(() => captureImmutableFiles(root, ["inputs/external-file.txt"])).toThrow(
      /must not be a symbolic link/u,
    );
    expect(() => captureImmutableTree(root, "linked-inputs")).toThrow(
      /must not be a symbolic link/u,
    );
    expect(() => captureImmutableTree(root, "inputs")).toThrow(/must not be a symbolic link/u);
  });

  it("rejects directories and FIFOs where regular files are required without blocking", () => {
    const root = temporaryRoot();
    mkdirSync(join(root, "inputs", "directory"), { recursive: true });
    execFileSync("mkfifo", [join(root, "inputs", "pipe")]);

    expect(() => captureImmutableFiles(root, ["inputs/directory"])).toThrow(
      /must be a regular file/u,
    );
    expect(() => captureImmutableFiles(root, ["inputs/pipe"])).toThrow(/must be a regular file/u);
    expect(() => captureImmutableTree(root, "inputs")).toThrow(
      /must be a regular file or directory/u,
    );
  });

  it("rejects case-fold collisions in explicit paths and recursive trees", () => {
    const explicitRoot = temporaryRoot();
    write(explicitRoot, "Folder/a.txt", "upper");
    write(explicitRoot, "folder/b.txt", "lower");
    expect(() => captureImmutableFiles(explicitRoot, ["Folder/a.txt", "folder/b.txt"])).toThrow(
      /collide after case folding/u,
    );

    const treeRoot = temporaryRoot();
    write(treeRoot, "inputs/A.txt", "upper");
    write(treeRoot, "inputs/a.txt", "lower");
    expect(() => captureImmutableTree(treeRoot, "inputs")).toThrow(/collide after case folding/u);
  });

  it("rejects non-NFC filesystem entries instead of normalizing their identity", () => {
    const root = temporaryRoot();
    const decomposedName = `e\u0301.txt`;
    write(root, `inputs/${decomposedName}`, "decomposed");

    expect(() => captureImmutableTree(root, "inputs")).toThrow(/must be NFC-normalized/u);
  });

  it("rejects non-UTF-8 directory entries without lossy name collisions", () => {
    const root = temporaryRoot();
    const inputs = join(root, "inputs");
    mkdirSync(inputs);
    write(root, "inputs/\ufffd.txt", "valid replacement character");
    writeFileSync(
      Buffer.concat([Buffer.from(`${inputs}/`, "utf8"), Buffer.from([0xff]), Buffer.from(".txt")]),
      "invalid byte",
    );

    expect(() => captureImmutableTree(root, "inputs")).toThrow(/filename that is not valid UTF-8/u);
  });

  it("retains captured bytes after source mutation, replacement, and deletion", () => {
    const root = temporaryRoot();
    write(root, "inputs/a.txt", "captured-a");
    write(root, "inputs/b.txt", "captured-b");
    const fileSnapshot = captureImmutableFiles(root, ["inputs/a.txt"]);
    const treeSnapshot = captureImmutableTree(root, "inputs");

    write(root, "inputs/a.txt", "mutated-a");
    unlinkSync(join(root, "inputs", "b.txt"));
    write(root, "inputs/b.txt", "replacement-b");

    expect(fileSnapshot.get("inputs/a.txt")?.toString("utf8")).toBe("captured-a");
    expect(treeSnapshot.get("inputs/a.txt")?.toString("utf8")).toBe("captured-a");
    expect(treeSnapshot.get("inputs/b.txt")?.toString("utf8")).toBe("captured-b");
  });
});
