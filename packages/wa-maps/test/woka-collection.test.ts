import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertProductionLpcRoster,
  buildLpcCollection,
  removeCollectionManifest,
  writeCollectionManifest,
} from "../src/woka-collection.ts";
import { REPO_ROOT } from "../src/env.ts";
import {
  ensureLpcCollectionManifestBoundary,
  LPC_COLLECTION_MANIFEST_PATH,
} from "../src/runtime-artifacts.ts";
import { LPC_ROSTER_AUTHORITY } from "../src/woka-roster-authority.ts";

/** A throwaway temp dir; the callback runs, then it's removed. */
function inTemp<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("buildLpcCollection", () => {
  function pngHeader(width = 192, height = 256): Buffer {
    const png = Buffer.alloc(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    return png;
  }

  function publicProvenance(file: string, png: Buffer) {
    const electedLicense = "OGA-BY 3.0";
    return {
      schemaVersion: 2,
      artifact: {
        file,
        sha256: createHash("sha256").update(png).digest("hex"),
      },
      licenseClass: "attribution-only",
      shareAlike: false,
      artifactLicense: "attribution-only",
      electedLicenses: [electedLicense],
      changeStatement: "test transform",
      attributions: [
        {
          authors: ["Test Artist"],
          licenses: [electedLicense],
          urls: ["https://example.test/source"],
          electedLicense,
        },
      ],
    };
  }

  it("permits a missing ignored roster only in explicit hermetic-test mode", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        expect(buildLpcCollection(dist, { mode: "hermetic-test", sourceDir: src })).toEqual([]);
      }),
    );
  });

  it("fails a production build when the hydrated roster manifest is missing", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        expect(() =>
          buildLpcCollection(dist, { mode: "production-hydrated", sourceDir: src }),
        ).toThrow(/production LPC collection requires a hydrated/);
      }),
    );
  });

  it("fails a production build when the hydrated roster is empty", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        writeFileSync(join(src, "manifest.json"), "[]");
        expect(() =>
          buildLpcCollection(dist, { mode: "production-hydrated", sourceDir: src }),
        ).toThrow(/at least one hydrated roster PNG/);
      }),
    );
  });

  it("binds production hydration to the exact reviewed 39-entry roster", () => {
    expect(() => assertProductionLpcRoster(LPC_ROSTER_AUTHORITY)).not.toThrow();
    expect(() => assertProductionLpcRoster(LPC_ROSTER_AUTHORITY.slice(0, -1))).toThrow(
      /expected 39 entries, received 38/,
    );
    expect(() =>
      assertProductionLpcRoster([
        LPC_ROSTER_AUTHORITY[1]!,
        LPC_ROSTER_AUTHORITY[0]!,
        ...LPC_ROSTER_AUTHORITY.slice(2),
      ]),
    ).toThrow(/at entry 0/);
  });

  it("rejects malformed, duplicate, and basename-ambiguous roster entries", () => {
    const entry = {
      id: "scav-male",
      name: "Scav (male)",
      file: "scav-male.png",
      provenance: "scav-male.provenance.json",
      license: "attribution-only",
    };
    const invalidManifests = [
      { entries: [entry] },
      [{ ...entry, nested: { selectedPath: "private.png" } }],
      [entry, { ...entry, name: "Duplicate" }],
      [{ ...entry, provenance: "other.provenance.json" }],
    ];
    for (const [index, manifest] of invalidManifests.entries()) {
      inTemp(`woka-dist-manifest-${index}-`, (dist) =>
        inTemp(`woka-src-manifest-${index}-`, (src) => {
          writeFileSync(join(src, "manifest.json"), JSON.stringify(manifest));
          expect(() =>
            buildLpcCollection(dist, { mode: "production-hydrated", sourceDir: src }),
          ).toThrow();
        }),
      );
    }
  });

  it("copies sheets + CREDITS and maps entries to map-storage urls", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        const png = pngHeader();
        writeFileSync(
          join(src, "manifest.json"),
          JSON.stringify([
            {
              id: "scav-male",
              name: "Scav (male)",
              file: "scav-male.png",
              provenance: "scav-male.provenance.json",
              license: "attribution-only",
            },
          ]),
        );
        writeFileSync(join(src, "CREDITS.md"), "credits");
        writeFileSync(join(src, "scav-male.png"), png);
        writeFileSync(
          join(src, "scav-male.provenance.json"),
          JSON.stringify(publicProvenance("scav-male.png", png)),
        );

        const entries = buildLpcCollection(dist, {
          mode: "hermetic-test",
          sourceDir: src,
        });
        expect(entries).toEqual([
          {
            id: "scav-male",
            name: "Scav (male)",
            url: "maps/wokas/lpc/scav-male.png?v=" + createHash("sha256").update(png).digest("hex"),
          },
        ]);
        expect(existsSync(join(dist, "wokas", "lpc", "scav-male.png"))).toBe(true);
        expect(existsSync(join(dist, "wokas", "lpc", "CREDITS.md"))).toBe(true);
        expect(existsSync(join(dist, "wokas", "lpc", "scav-male.provenance.json"))).toBe(true);
      }),
    );
  });

  it("builds from one exact captured public roster closure without live source reads", () => {
    inTemp("woka-dist-snapshot-", (dist) => {
      const png = pngHeader();
      const manifest = Buffer.from(
        JSON.stringify([
          {
            id: "scav-male",
            name: "Scav (male)",
            file: "scav-male.png",
            provenance: "scav-male.provenance.json",
            license: "attribution-only",
          },
        ]),
      );
      const provenance = Buffer.from(JSON.stringify(publicProvenance("scav-male.png", png)));
      const sourceBytes = new Map<string, Uint8Array>([
        ["manifest.json", manifest],
        ["CREDITS.md", Buffer.from("captured credits")],
        ["scav-male.png", png],
        ["scav-male.provenance.json", provenance],
      ]);

      expect(
        buildLpcCollection(dist, {
          mode: "hermetic-test",
          sourceDir: "/source/tree/must-not-be-opened",
          sourceBytes,
        }),
      ).toHaveLength(1);
      expect(readFileSync(join(dist, "wokas", "lpc", "scav-male.png"))).toEqual(png);

      expect(() =>
        buildLpcCollection(join(dist, "extra"), {
          mode: "hermetic-test",
          sourceBytes: new Map([...sourceBytes, ["private-lineage.json", Buffer.from("{}")]]),
        }),
      ).toThrow(/does not match the public roster closure/u);
    });
  });

  it("rejects a provenance-valid roster generated with stale 32px frames", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        const png = pngHeader(96, 128);
        writeFileSync(
          join(src, "manifest.json"),
          JSON.stringify([
            {
              id: "scav-male",
              name: "Scav (male)",
              file: "scav-male.png",
              provenance: "scav-male.provenance.json",
              license: "attribution-only",
            },
          ]),
        );
        writeFileSync(join(src, "CREDITS.md"), "credits");
        writeFileSync(join(src, "scav-male.png"), png);
        writeFileSync(
          join(src, "scav-male.provenance.json"),
          JSON.stringify(publicProvenance("scav-male.png", png)),
        );

        expect(() => buildLpcCollection(dist, { mode: "hermetic-test", sourceDir: src })).toThrow(
          /is 96x128; expected 192x256/,
        );
      }),
    );
  });

  it("rejects a roster PNG whose provenance digest does not match", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        writeFileSync(
          join(src, "manifest.json"),
          JSON.stringify([
            {
              id: "scav-male",
              name: "Scav (male)",
              file: "scav-male.png",
              provenance: "scav-male.provenance.json",
              license: "attribution-only",
            },
          ]),
        );
        writeFileSync(join(src, "CREDITS.md"), "credits");
        const png = Buffer.from("tampered");
        writeFileSync(join(src, "scav-male.png"), png);
        writeFileSync(
          join(src, "scav-male.provenance.json"),
          JSON.stringify({
            ...publicProvenance("scav-male.png", png),
            artifact: { file: "scav-male.png", sha256: "0".repeat(64) },
          }),
        );

        expect(() => buildLpcCollection(dist, { mode: "hermetic-test", sourceDir: src })).toThrow(
          /does not bind/,
        );
      }),
    );
  });

  it("rejects a sidecar carrying private selected-source fields", () => {
    inTemp("woka-dist-", (dist) =>
      inTemp("woka-src-", (src) => {
        const png = Buffer.from("PNGDATA");
        writeFileSync(
          join(src, "manifest.json"),
          JSON.stringify([
            {
              id: "scav-male",
              name: "Scav (male)",
              file: "scav-male.png",
              provenance: "scav-male.provenance.json",
              license: "attribution-only",
            },
          ]),
        );
        writeFileSync(join(src, "CREDITS.md"), "credits");
        writeFileSync(join(src, "scav-male.png"), png);
        writeFileSync(
          join(src, "scav-male.provenance.json"),
          JSON.stringify({
            ...publicProvenance("scav-male.png", png),
            sources: [{ selectedPath: "private/body/light.png" }],
          }),
        );

        expect(() => buildLpcCollection(dist, { mode: "hermetic-test", sourceDir: src })).toThrow(
          /public sidecar/,
        );
      }),
    );
  });

  it("rejects nested smuggling and inconsistent recursive license fields", () => {
    const mutations: ((document: Record<string, any>) => void)[] = [
      (document) => {
        document.artifact.selectedPath = "private/body/light.png";
      },
      (document) => {
        document.attributions[0].authors = [{ selectedPath: "private/body/light.png" }];
      },
      (document) => {
        document.attributions[0].urls = ["javascript:alert(1)"];
      },
      (document) => {
        document.attributions[0].licenses = ["unknown-license"];
      },
      (document) => {
        document.attributions[0].electedLicense = "CC-BY 4.0";
      },
      (document) => {
        document.shareAlike = true;
      },
      (document) => {
        document.attributions[0].notes = { selectedPath: "private/body/light.png" };
      },
    ];
    for (const [index, mutate] of mutations.entries()) {
      inTemp(`woka-dist-${index}-`, (dist) =>
        inTemp(`woka-src-${index}-`, (src) => {
          const png = Buffer.from("PNGDATA");
          writeFileSync(
            join(src, "manifest.json"),
            JSON.stringify([
              {
                id: "scav-male",
                name: "Scav (male)",
                file: "scav-male.png",
                provenance: "scav-male.provenance.json",
                license: "attribution-only",
              },
            ]),
          );
          writeFileSync(join(src, "CREDITS.md"), "credits");
          writeFileSync(join(src, "scav-male.png"), png);
          const document = publicProvenance("scav-male.png", png);
          mutate(document);
          writeFileSync(join(src, "scav-male.provenance.json"), JSON.stringify(document));

          expect(() => buildLpcCollection(dist, { mode: "hermetic-test", sourceDir: src })).toThrow(
            /public sidecar/,
          );
        }),
      );
    }
  });
});

describe("writeCollectionManifest", () => {
  it("defines the neutral runtime-data boundary outside API source", () => {
    expect(LPC_COLLECTION_MANIFEST_PATH).toBe(
      join(REPO_ROOT, "runtime-data", "world", "lpc-collection.json"),
    );
  });

  it("rejects ignored symlink parents before producer-side manifest mutation", () => {
    for (const boundary of ["runtime-data", "world"] as const) {
      inTemp(`woka-runtime-${boundary}-`, (repoRoot) =>
        inTemp(`woka-runtime-outside-${boundary}-`, (outside) => {
          const sentinel = join(outside, "lpc-collection.json");
          writeFileSync(sentinel, "outside sentinel\n");
          if (boundary === "runtime-data") {
            symlinkSync(outside, join(repoRoot, "runtime-data"), "dir");
          } else {
            const runtimeRoot = join(repoRoot, "runtime-data");
            mkdirSync(runtimeRoot);
            symlinkSync(outside, join(runtimeRoot, "world"), "dir");
          }

          expect(() => ensureLpcCollectionManifestBoundary(repoRoot)).toThrow(
            /not a real confined directory/,
          );
          expect(readFileSync(sentinel, "utf8")).toBe("outside sentinel\n");
        }),
      );
    }
  });

  it("writes the survivor collection JSON carrying the textures", () => {
    inTemp("woka-man-", (dir) => {
      const out = join(dir, "nested", "collection.json");
      mkdirSync(dirname(out));
      const textures = [{ id: "a", name: "A", url: "maps/wokas/lpc/a.png" }];
      writeCollectionManifest(textures, out);
      const bytes = readFileSync(out, "utf8");
      const obj = JSON.parse(bytes);
      expect(obj.collectionName).toBe("Ready-made");
      expect(obj.textures).toEqual(textures);
      expect(bytes).toBe(
        `${JSON.stringify(
          {
            collectionName: "Ready-made",
            attribution:
              "Adult survivors: Universal LPC Spritesheet Generator; see wokas/lpc/CREDITS.md and each PNG's digest-bound provenance sidecar for elected licenses.",
            textures,
          },
          null,
          2,
        )}\n`,
      );
    });
  });

  it("removes stale ignored runtime metadata when no roster can replace it", () => {
    inTemp("woka-man-", (dir) => {
      const out = join(dir, "collection.json");
      writeFileSync(out, '{"textures":[{"id":"stale"}]}\n');

      removeCollectionManifest(out);

      expect(existsSync(out)).toBe(false);
      expect(() => removeCollectionManifest(out)).not.toThrow();
    });
  });

  it("refuses to replace absence with an empty advertised collection", () => {
    inTemp("woka-man-", (dir) => {
      const out = join(dir, "collection.json");
      expect(() => writeCollectionManifest([], out)).toThrow(
        /refusing to write an empty survivor collection/,
      );
      expect(existsSync(out)).toBe(false);
    });
  });
});
