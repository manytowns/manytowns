import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { canonicalJsonString } from "../src/spec/canonical-json.ts";
import { sha256Hex } from "../src/world-release.ts";
import { addSceneMarks, sceneMarksPng } from "../src/scene-marks.ts";
import {
  assembleV5bHEvidence,
  parseV5bHEvidenceBytes,
  renderV5bHEvidence,
  verifyV5bHRuntimeInventory,
  type AssembleV5bHEvidenceOptions,
  type V5bHArtifactRef,
  type V5bHEvidenceV1,
  type V5bHMediaType,
} from "../src/v5b-h-evidence.ts";
import { runV5bHEvidenceCli } from "../tools/v5b-h-evidence.ts";

function png(marker: number, width = 64, height = 96): Buffer {
  const bytes = Buffer.alloc(25);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = marker;
  return bytes;
}

function artifact(path: string, bytes: Uint8Array, mediaType: V5bHMediaType): V5bHArtifactRef {
  return {
    path,
    mediaType,
    sha256: sha256Hex(bytes),
    byteLength: bytes.byteLength,
    pixelDimensions:
      mediaType === "image/png"
        ? {
            width: Buffer.from(bytes).readUInt32BE(16),
            height: Buffer.from(bytes).readUInt32BE(20),
          }
        : null,
  };
}

function canonicalTilesets() {
  return [
    {
      firstgid: 1,
      name: "fixture-pack",
      image: "tilesets/fixture-pack.build-1.png",
      imagewidth: 68,
      imageheight: 102,
      tilewidth: 32,
      tileheight: 32,
      columns: 2,
      tilecount: 6,
      margin: 1,
      spacing: 2,
    },
    {
      firstgid: 7,
      name: "synthetic-test",
      image: "tilesets/synthetic.build-1.png",
      imagewidth: 256,
      imageheight: 256,
      tilewidth: 32,
      tileheight: 32,
      columns: 8,
      tilecount: 64,
      margin: 0,
      spacing: 0,
    },
  ];
}

function tmj(
  tilesets: unknown = canonicalTilesets(),
  layers: unknown = [{ type: "tilelayer", data: [1, 7] }],
): Buffer {
  return Buffer.from(JSON.stringify({ infinite: false, tilesets, layers }));
}

function fixture(): {
  evidence: V5bHEvidenceV1;
  evidenceOptions: AssembleV5bHEvidenceOptions;
  lpcManifestBytes: Buffer;
  files: Map<string, Buffer>;
} {
  const source = png(1);
  const compiled = png(2, 68, 102);
  const synthetic = png(3, 256, 256);
  const woka = png(4);
  const attribution = Buffer.from("# Attribution\n");
  const credit = Buffer.from("Fixture credit\n");
  const mtCollection = Buffer.from('{"collection":[]}\n');
  const lpcManifestBytes = Buffer.from('{"textures":[]}\n');
  const supportJson = Buffer.from("{}\n");
  const wokaManifest = Buffer.from("[]\n");
  const evidenceOptions: AssembleV5bHEvidenceOptions = {
    authorizationReference: "owner-review-42",
    source: {
      gitCommitSha: "a".repeat(40),
      compilerSourceTreeSha256: "b".repeat(64),
      generatorVersion: "test-generator-v1",
    },
    toolchain: {
      platform: "linux",
      architecture: "x64",
      nodeVersion: "v24.0.0",
      zlibVersion: "1.3.1",
      pngEncoder: "pngjs-sync-write-lockfile-pinned",
    },
    sourceInputs: [
      {
        kind: "credit-source" as const,
        logicalId: "credits/fixture/CREDITS.txt",
        electedLicense: "project-owned",
        artifact: artifact("assets/fixture/CREDITS.txt", credit, "text/plain"),
      },
      {
        kind: "atlas-source" as const,
        logicalId: "assets/fixture/source.png",
        electedLicense: "project-owned",
        artifact: artifact("assets/fixture/source.png", source, "image/png"),
      },
      {
        kind: "mt-collection-source" as const,
        logicalId: "PropCollection.json",
        electedLicense: null,
        artifact: artifact(
          "assets/lpc-composed/props/PropCollection.json",
          mtCollection,
          "application/json",
        ),
      },
      {
        kind: "woka-source" as const,
        logicalId: "manifest.json",
        electedLicense: null,
        artifact: artifact(
          "packages/wa-maps/.lpc-wokas/manifest.json",
          wokaManifest,
          "application/json",
        ),
      },
      {
        kind: "woka-source" as const,
        logicalId: "survivor.png",
        electedLicense: "project-owned",
        artifact: artifact("packages/wa-maps/.lpc-wokas/survivor.png", woka, "image/png"),
      },
      {
        kind: "tracked-manifest" as const,
        logicalId: "packages/wa-maps/generated/prop-asset-manifest.json",
        electedLicense: null,
        artifact: artifact(
          "packages/wa-maps/generated/prop-asset-manifest.json",
          supportJson,
          "application/json",
        ),
      },
      {
        kind: "liberated-lut" as const,
        logicalId: "packages/wa-maps/palette/liberated-lut.json",
        electedLicense: null,
        artifact: artifact(
          "packages/wa-maps/palette/liberated-lut.json",
          supportJson,
          "application/json",
        ),
      },
      {
        kind: "palette" as const,
        logicalId: "packages/wa-maps/palette/master-palette.json",
        electedLicense: null,
        artifact: artifact(
          "packages/wa-maps/palette/master-palette.json",
          supportJson,
          "application/json",
        ),
      },
    ].sort((left, right) =>
      Buffer.compare(
        Buffer.from(`${left.artifact.path}\u0000${left.kind}\u0000${left.logicalId}`),
        Buffer.from(`${right.artifact.path}\u0000${right.kind}\u0000${right.logicalId}`),
      ),
    ),
    compiledAtlases: [
      {
        packName: "fixture-pack",
        sourcePath: "assets/fixture/source.png",
        artifact: artifact("tilesets/fixture-pack.png", compiled, "image/png"),
      },
    ],
    runtimeArtifacts: [
      {
        kind: "attribution",
        artifact: artifact("ATTRIBUTION.md", attribution, "text/markdown"),
      },
      {
        kind: "mt-collection",
        artifact: artifact(
          "collections/props/PropCollection.json",
          mtCollection,
          "application/json",
        ),
      },
      {
        kind: "credit",
        artifact: artifact("credits/fixture/CREDITS.txt", credit, "text/plain"),
      },
      {
        kind: "woka",
        artifact: artifact("wokas/lpc/survivor.png", woka, "image/png"),
      },
    ],
    syntheticAtlas: artifact("tilesets/synthetic.png", synthetic, "image/png"),
    lpcManifest: artifact("lpc-collection.json", lpcManifestBytes, "application/json"),
  };
  const evidence = assembleV5bHEvidence(evidenceOptions);
  return {
    evidence,
    evidenceOptions,
    lpcManifestBytes,
    files: new Map([
      ["ATTRIBUTION.md", attribution],
      ["BUILD_ID", Buffer.from("build-1\n")],
      ["collections/props/PropCollection.json", mtCollection],
      ["credits/fixture/CREDITS.txt", credit],
      ["room.tmj", tmj()],
      ["tilesets/fixture-pack.build-1.png", compiled],
      ["tilesets/synthetic.build-1.png", synthetic],
      ["wokas/lpc/survivor.png", woka],
    ]),
  };
}

function verifyFixture(
  evidence: V5bHEvidenceV1,
  lpcManifestBytes: Uint8Array,
  files: ReadonlyMap<string, Buffer>,
  expectedGitSha = "a".repeat(40),
): void {
  verifyV5bHRuntimeInventory({
    evidence,
    lpcManifestBytes,
    expectedGitSha,
    inventory: {
      filePaths: [...files.keys()],
      readFile(path) {
        return files.get(path)!;
      },
    },
  });
}

describe("V5b-H evidence", () => {
  describe("a room's baked shadows", () => {
    const shadow = (rgba: readonly number[], width = 68, height = 34): Buffer => {
      const picture = new PNG({ width, height });
      for (let at = 0; at < picture.data.length; at += 4) picture.data.set(rgba, at);
      return PNG.sync.write(picture);
    };
    const shadowTileset = {
      firstgid: 71,
      name: "room-light",
      image: "tilesets/room-light.build-1.png",
      imagewidth: 68,
      imageheight: 34,
      tilewidth: 32,
      tileheight: 32,
      columns: 2,
      tilecount: 2,
      margin: 1,
      spacing: 2,
    };
    const verify = (change: (files: Map<string, Buffer>) => void) => () => {
      const { evidence, lpcManifestBytes, files } = fixture();
      const changed = new Map(files);
      changed.set("room.tmj", tmj([...canonicalTilesets(), shadowTileset]));
      changed.set("tilesets/room-light.build-1.png", shadow([0, 0, 0, 140]));
      change(changed);
      verifyFixture(evidence, lpcManifestBytes, changed);
    };

    it("ship when they are nothing but shadow", () => {
      expect(verify(() => {})).not.toThrow();
    });

    it("are refused when the picture could carry art", () => {
      for (const rgba of [
        [1, 0, 0, 140],
        [0, 0, 9, 0],
        [0, 0, 0, 141],
      ]) {
        expect(
          verify((files) => files.set("tilesets/room-light.build-1.png", shadow(rgba))),
        ).toThrow(/more than shadow/u);
      }
      expect(
        verify((files) => files.set("tilesets/room-light.build-1.png", Buffer.from("no"))),
      ).toThrow(/not a readable PNG/u);
    });

    it("are refused when missing, unused, misdescribed or another room's", () => {
      expect(verify((files) => files.delete("tilesets/room-light.build-1.png"))).toThrow(
        /not bound to reviewed evidence/u,
      );
      expect(verify((files) => files.set("room.tmj", tmj()))).toThrow(
        /tileset inventory does not match/u,
      );
      expect(
        verify((files) =>
          files.set("tilesets/room-light.build-1.png", shadow([0, 0, 0, 140], 102, 34)),
        ),
      ).toThrow(/geometry is not bound/u);
      expect(
        verify((files) => files.set("tilesets/other-light.build-1.png", shadow([0, 0, 0, 140]))),
      ).toThrow(/tileset inventory does not match/u);
    });
  });

  it("lets a room use action mode's own tiles, and only as we draw them", () => {
    const marks = { layers: [{ name: "floorLayer" }], tilesets: [...canonicalTilesets()] };
    addSceneMarks(
      Object.assign(marks, { width: 1, height: 1, nextlayerid: 2 }) as never,
      "tilesets/scene-marks.build-1.png",
    );
    const verify = (picture: Buffer) => () => {
      const { evidence, lpcManifestBytes, files } = fixture();
      const changed = new Map(files);
      changed.set("room.tmj", tmj(marks.tilesets));
      changed.set("tilesets/scene-marks.build-1.png", picture);
      verifyFixture(evidence, lpcManifestBytes, changed);
    };
    expect(verify(sceneMarksPng())).not.toThrow();
    expect(verify(Buffer.from("other art"))).toThrow(/not the ones drawn here/u);
  });

  it("lets the test room use action mode's tiles beside its own, and nothing else", () => {
    const verify = (packs: readonly string[]) => () => {
      const { evidence, lpcManifestBytes, files } = fixture();
      const room = {
        width: 1,
        height: 1,
        nextlayerid: 2,
        layers: [{ name: "floorLayer" }],
        tilesets: canonicalTilesets().filter(({ name }) => packs.includes(String(name))),
      };
      addSceneMarks(room as never, "tilesets/scene-marks.build-1.png");
      const changed = new Map(files);
      changed.set("test/room.tmj", tmj(room.tilesets, [{ type: "tilelayer", data: [7] }]));
      changed.set("test/tilesets/scene-marks.build-1.png", sceneMarksPng());
      for (const pack of ["fixture-pack", "synthetic"]) {
        const picture = `tilesets/${pack}.build-1.png`;
        if (packs.some((name) => name.startsWith(pack))) {
          changed.set(`test/${picture}`, files.get(picture)!);
        }
      }
      verifyFixture(evidence, lpcManifestBytes, changed);
    };
    expect(verify(["synthetic-test"])).not.toThrow();
    expect(verify(["synthetic-test", "fixture-pack"])).toThrow(
      /test TMJ references a production compiled atlas/u,
    );
  });

  it("renders and accepts exactly canonical dystopia-cjson-v1 plus LF", () => {
    const { evidence } = fixture();
    const bytes = renderV5bHEvidence(evidence);

    expect(bytes.at(-1)).toBe(0x0a);
    expect(parseV5bHEvidenceBytes(bytes)).toEqual(evidence);
    expect(() => parseV5bHEvidenceBytes(bytes.subarray(0, -1))).toThrow(
      /canonical dystopia-cjson-v1 plus LF/u,
    );
    expect(() => parseV5bHEvidenceBytes(Buffer.concat([bytes, Buffer.from("\n")]))).toThrow(
      /canonical dystopia-cjson-v1 plus LF/u,
    );
  });

  it("rejects unexpected fields, false closure claims, credential-like references, and aliases", () => {
    const { evidence, evidenceOptions } = fixture();
    const extra = { ...evidence, unexpected: true };
    expect(() => parseV5bHEvidenceBytes(Buffer.from(`${canonicalJsonString(extra)}\n`))).toThrow(
      /unexpected fields/u,
    );

    const falseClosure = {
      ...evidence,
      closures: { ...evidence.closures, outputSha256: "0".repeat(64) },
    };
    expect(() =>
      parseV5bHEvidenceBytes(Buffer.from(`${canonicalJsonString(falseClosure)}\n`)),
    ).toThrow(/closure digests/u);

    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        authorizationReference: "release-secret-token",
      }),
    ).toThrow(/nonsecret stable reference/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        compiledAtlases: [
          {
            ...evidenceOptions.compiledAtlases[0]!,
            packName: "synthetic",
            artifact: {
              ...evidenceOptions.compiledAtlases[0]!.artifact,
              path: "tilesets/synthetic.png",
            },
          },
        ],
      }),
    ).toThrow(/packName is invalid/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.filter((input) => input.kind !== "palette"),
      }),
    ).toThrow(/every required production input kind/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "credit-source"
            ? { ...input, logicalId: "credits/fixture/other.txt" }
            : input,
        ),
      }),
    ).toThrow(/credit source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "atlas-source" ? { ...input, electedLicense: null } : input,
        ),
      }),
    ).toThrow(/electedLicense is required/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "atlas-source"
            ? { ...input, logicalId: "assets/fixture/renamed-source.png" }
            : input,
        ),
      }),
    ).toThrow(/atlas source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "credit-source"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  path: "assets/fixture/OTHER.txt",
                },
              }
            : input,
        ),
      }),
    ).toThrow(/credit source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "woka-source" && input.logicalId === "survivor.png"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  path: "packages/wa-maps/.lpc-wokas/renamed.png",
                },
              }
            : input,
        ),
      }),
    ).toThrow(/WOKA source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "woka-source" && input.logicalId === "manifest.json"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  path: "packages/wa-maps/.lpc-wokas/other-manifest.json",
                },
              }
            : input,
        ),
      }),
    ).toThrow(/WOKA source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "mt-collection-source"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  path: "assets/lpc-composed/renamed/PropCollection.json",
                },
              }
            : input,
        ),
      }),
    ).toThrow(/prop source inputs do not close/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "palette" ? { ...input, electedLicense: "project-owned" } : input,
        ),
      }),
    ).toThrow(/support input bindings/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "woka-source" && input.logicalId === "survivor.png"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  mediaType: "text/plain",
                  pixelDimensions: null,
                },
              }
            : input,
        ),
        runtimeArtifacts: evidenceOptions.runtimeArtifacts.map((input) =>
          input.kind === "woka"
            ? {
                ...input,
                artifact: {
                  ...input.artifact,
                  mediaType: "text/plain",
                  pixelDimensions: null,
                },
              }
            : input,
        ),
      }),
    ).toThrow(/PNG path and mediaType/u);
    expect(() =>
      assembleV5bHEvidence({
        ...evidenceOptions,
        sourceInputs: evidenceOptions.sourceInputs.map((input) =>
          input.kind === "atlas-source"
            ? {
                ...input,
                logicalId: "C:source.png",
                artifact: { ...input.artifact, path: "C:source.png" },
              }
            : input,
        ),
        compiledAtlases: evidenceOptions.compiledAtlases.map((atlas) => ({
          ...atlas,
          sourcePath: "C:source.png",
        })),
      }),
    ).toThrow(/canonical POSIX-relative path/u);
  });

  it("wants the sheets a folder's maps use, and every sheet in the lobby", () => {
    const { evidence, lpcManifestBytes, files } = fixture();
    const sheet = "tilesets/fixture-pack.build-1.png";
    const synthetic = "tilesets/synthetic.build-1.png";
    const plain = tmj([{ ...canonicalTilesets()[1]!, firstgid: 1 }], []);
    const withRoom = (folder: string, map: Buffer, picture?: Buffer) => () => {
      const changed = new Map(files);
      changed.set(`${folder}/room.tmj`, map);
      changed.set(`${folder}/${synthetic}`, files.get(synthetic)!);
      if (picture) changed.set(`${folder}/${sheet}`, picture);
      verifyFixture(evidence, lpcManifestBytes, changed);
    };
    const reviewed = files.get(sheet)!;
    expect(withRoom("mill", plain)).not.toThrow();
    expect(withRoom("mill", tmj())).toThrow(/runtime inventory is missing/u);
    expect(withRoom("lobby", plain)).toThrow(/runtime inventory is missing/u);
    expect(withRoom("lobby", plain, reviewed)).not.toThrow();
    // As in a release made with 0.1.15.
    expect(withRoom("mill", plain, reviewed)).not.toThrow();
    expect(withRoom("mill", plain, png(9, 68, 102))).toThrow(/bytes do not match evidence/u);
  });

  it("closes TMJ consumers, the physical runtime art inventory, and neutral LPC manifest", () => {
    const { evidence, lpcManifestBytes, files } = fixture();
    expect(() => verifyFixture(evidence, lpcManifestBytes, files)).not.toThrow();

    const tampered = new Map(files);
    tampered.set("wokas/lpc/survivor.png", png(9));
    expect(() => verifyFixture(evidence, lpcManifestBytes, tampered)).toThrow(
      /runtime artifact bytes do not match evidence/u,
    );

    const missing = new Map(files);
    missing.delete("tilesets/fixture-pack.build-1.png");
    expect(() => verifyFixture(evidence, lpcManifestBytes, missing)).toThrow(
      /runtime inventory is missing/u,
    );

    const extra = new Map(files);
    extra.set("room/unreviewed.png", png(8));
    expect(() => verifyFixture(evidence, lpcManifestBytes, extra)).toThrow(/ungoverned PNG/u);

    const uppercaseExtra = new Map(files);
    uppercaseExtra.set("room/unreviewed.PNG", png(8));
    expect(() => verifyFixture(evidence, lpcManifestBytes, uppercaseExtra)).toThrow(
      /ungoverned PNG/u,
    );

    const invalidTmjs: [string, Buffer][] = [
      ["missing tilesets", Buffer.from("{}")],
      [
        "missing synthetic",
        tmj([{ name: "fixture-pack", image: "tilesets/fixture-pack.build-1.png" }]),
      ],
      [
        "unversioned image",
        tmj([
          { name: "fixture-pack", image: "tilesets/fixture-pack.png" },
          { name: "synthetic-test", image: "tilesets/synthetic.build-1.png" },
        ]),
      ],
      [
        "unknown pack",
        tmj([
          { name: "fixture-pack", image: "tilesets/fixture-pack.build-1.png" },
          { name: "unknown-pack", image: "tilesets/unknown-pack.build-1.png" },
          { name: "synthetic-test", image: "tilesets/synthetic.build-1.png" },
        ]),
      ],
      [
        "duplicate pack",
        tmj([
          { name: "fixture-pack", image: "tilesets/fixture-pack.build-1.png" },
          { name: "fixture-pack", image: "tilesets/fixture-pack.build-1.png" },
          { name: "synthetic-test", image: "tilesets/synthetic.build-1.png" },
        ]),
      ],
      [
        "remote image",
        tmj([
          { name: "fixture-pack", image: "https://example.test/fixture.png" },
          { name: "synthetic-test", image: "tilesets/synthetic.build-1.png" },
        ]),
      ],
    ];
    for (const [label, invalidTmj] of invalidTmjs) {
      const mutated = new Map(files);
      mutated.set("room.tmj", invalidTmj);
      expect(() => verifyFixture(evidence, lpcManifestBytes, mutated), label).toThrow(
        /generated TMJ/u,
      );
    }

    const missingUsedConsumer = new Map(files);
    missingUsedConsumer.set(
      "room.tmj",
      tmj([canonicalTilesets()[1]], [{ type: "tilelayer", data: [1, 7] }]),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, missingUsedConsumer)).toThrow(
      /GID has no evidence-bound tileset/u,
    );

    const unusedConsumerRemoved = new Map(files);
    unusedConsumerRemoved.set(
      "room.tmj",
      tmj([canonicalTilesets()[1]], [{ type: "tilelayer", data: [7] }]),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, unusedConsumerRemoved)).not.toThrow();

    for (const [label, mutate] of [
      [
        "forged tilecount",
        (tilesets: ReturnType<typeof canonicalTilesets>) => {
          tilesets[0]!.tilecount += 1;
        },
      ],
      [
        "overlapping firstgid",
        (tilesets: ReturnType<typeof canonicalTilesets>) => {
          tilesets[1]!.firstgid = 6;
        },
      ],
      [
        "forged image dimensions",
        (tilesets: ReturnType<typeof canonicalTilesets>) => {
          tilesets[0]!.imagewidth += 34;
        },
      ],
    ] as const) {
      const tilesets = canonicalTilesets();
      mutate(tilesets);
      const mutated = new Map(files);
      mutated.set("room.tmj", tmj(tilesets));
      expect(() => verifyFixture(evidence, lpcManifestBytes, mutated), label).toThrow(
        /generated TMJ tileset/u,
      );
    }

    const orphanTileGid = new Map(files);
    orphanTileGid.set("room.tmj", tmj(canonicalTilesets(), [{ type: "tilelayer", data: [999] }]));
    expect(() => verifyFixture(evidence, lpcManifestBytes, orphanTileGid)).toThrow(
      /GID has no evidence-bound tileset/u,
    );

    const orphanObjectGid = new Map(files);
    orphanObjectGid.set(
      "room.tmj",
      tmj(canonicalTilesets(), [
        {
          type: "group",
          layers: [
            { type: "tilelayer", data: [0x80000001] },
            { type: "objectgroup", objects: [{ gid: 999 }] },
          ],
        },
      ]),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, orphanObjectGid)).toThrow(
      /gid has no evidence-bound tileset/u,
    );

    const encodedTileData = new Map(files);
    encodedTileData.set(
      "room.tmj",
      tmj(canonicalTilesets(), [{ type: "tilelayer", data: "AQID" }]),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, encodedTileData)).toThrow(
      /data must be an array/u,
    );

    const benignEmbeddedMetadata = new Map(files);
    const metadataTilesets = canonicalTilesets();
    Object.assign(metadataTilesets[0]!, {
      tiles: [{ id: 0, properties: [{ name: "collides", value: true }] }],
    });
    benignEmbeddedMetadata.set(
      "room.tmj",
      tmj(metadataTilesets, [
        {
          type: "group",
          layers: [
            { type: "tilelayer", data: [0x80000001] },
            { type: "objectgroup", objects: [{ gid: 7 }] },
          ],
        },
      ]),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, benignEmbeddedMetadata)).not.toThrow();

    const alternateTilesetChannels = [
      (() => {
        const tilesets = canonicalTilesets();
        Object.assign(tilesets[0]!, { source: "tilesets/external.tsj" });
        return tmj(tilesets);
      })(),
      (() => {
        const tilesets = canonicalTilesets();
        Object.assign(tilesets[0]!, {
          tiles: [{ id: 0, image: "tilesets/separate.png" }],
        });
        return tmj(tilesets);
      })(),
      (() => {
        const tilesets = canonicalTilesets();
        Object.assign(tilesets[0]!, {
          tiles: [{ id: 0, animation: [{ tileid: 999, duration: 100 }] }],
        });
        return tmj(tilesets);
      })(),
      (() => {
        const tilesets = canonicalTilesets();
        Object.assign(tilesets[0]!, {
          tiles: [{ id: 0, objectgroup: { objects: [] } }],
        });
        return tmj(tilesets);
      })(),
    ];
    for (const candidate of alternateTilesetChannels) {
      const mutated = new Map(files);
      mutated.set("room.tmj", candidate);
      expect(() => verifyFixture(evidence, lpcManifestBytes, mutated)).toThrow(
        /generated TMJ tileset/u,
      );
    }

    const infiniteMap = new Map(files);
    infiniteMap.set(
      "room.tmj",
      Buffer.from(
        JSON.stringify({
          infinite: true,
          tilesets: canonicalTilesets(),
          layers: [{ type: "tilelayer", data: [1, 7] }],
        }),
      ),
    );
    expect(() => verifyFixture(evidence, lpcManifestBytes, infiniteMap)).toThrow(
      /explicitly finite map/u,
    );

    for (const layer of [
      { type: "tilelayer", data: [1], chunks: [] },
      { type: "tilelayer", data: [1], encoding: "base64" },
      { type: "tilelayer", data: [0x80000000] },
      { type: "objectgroup", objects: [{ gid: 0x80000000 }] },
      { type: "objectgroup", objects: [{ template: "objects/external.tx" }] },
    ]) {
      const mutated = new Map(files);
      mutated.set("room.tmj", tmj(canonicalTilesets(), [layer]));
      expect(() => verifyFixture(evidence, lpcManifestBytes, mutated)).toThrow(
        /finite inline|flag-only|external template/u,
      );
    }

    const testFiles = new Map(
      [...files].map(([path, bytes]) => [path === "room.tmj" ? "test/room.tmj" : path, bytes]),
    );
    for (const [path, bytes] of [...testFiles]) {
      if (path.startsWith("tilesets/")) {
        testFiles.delete(path);
        testFiles.set(`test/${path}`, bytes);
      }
    }
    expect(() => verifyFixture(evidence, lpcManifestBytes, testFiles)).toThrow(
      /test TMJ references a production compiled atlas/u,
    );

    expect(() => verifyFixture(evidence, lpcManifestBytes, files, "c".repeat(40))).toThrow(
      /evidence Git SHA does not match/u,
    );
    expect(() => verifyFixture(evidence, Buffer.from("{}\n"), files)).toThrow(
      /neutral LPC manifest does not match/u,
    );
  });
  /**
   * CLI wiring. The classifier's own contract lives in
   * v5b-h-candidate-delta.test.ts; this proves the `diff` verb reads both
   * documents through the confined capture, reports the verdict, and signals
   * RED through the exit code so a script cannot mistake a corpus change for
   * a fast path.
   */
  it("diffs two candidates on disk and exits nonzero only for a corpus change", () => {
    const { evidence, evidenceOptions } = fixture();
    const directory = mkdtempSync(join(tmpdir(), "v5bh-diff-"));
    const write = (name: string, value: V5bHEvidenceV1): string => {
      const path = join(directory, name);
      writeFileSync(path, renderV5bHEvidence(value));
      return path;
    };

    const approvedPath = write("approved.json", evidence);
    const greenPath = write("green.json", {
      ...evidence,
      source: { ...evidence.source, gitCommitSha: "f".repeat(40) },
      authorizationReference: "later-review-session",
    });
    // Closure digests are projections of the corpus, so a RED candidate must be
    // re-assembled (as a real fresh prepare does) rather than hand-edited: swap
    // the synthetic atlas bytes and let assembly recompute every dependent digest.
    const redPath = write(
      "red.json",
      assembleV5bHEvidence({
        ...evidenceOptions,
        syntheticAtlas: artifact("tilesets/synthetic.png", png(0x5a), "image/png"),
      }),
    );

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      process.exitCode = undefined;
      runV5bHEvidenceCli(["diff", "--approved", approvedPath, "--candidate", greenPath]);
      const greenOutput = log.mock.calls.map((call) => String(call[0])).join("\n");
      expect(greenOutput).toMatch(/^GREEN — /mu);
      expect(greenOutput).toContain("source.gitCommitSha");
      expect(greenOutput).toContain("Nothing was approved, generated, or deployed.");
      expect(process.exitCode).toBeUndefined();

      log.mockClear();
      runV5bHEvidenceCli(["diff", "--approved", approvedPath, "--candidate", redPath]);
      const redOutput = log.mock.calls.map((call) => String(call[0])).join("\n");
      expect(redOutput).toMatch(/^RED — /mu);
      expect(redOutput).toContain("synthetic-atlas");
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = undefined;
      log.mockRestore();
    }

    expect(() => runV5bHEvidenceCli(["diff", "--approved", approvedPath])).toThrow(
      /usage: prepare/u,
    );
  });
});
