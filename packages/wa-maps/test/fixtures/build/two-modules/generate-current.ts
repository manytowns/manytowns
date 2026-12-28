import { regenerateFixture } from "./fixture-lib.ts";

const started = performance.now();
const execution = await regenerateFixture();
const manifest = execution.buildManifest as {
  contentHash: string;
  runtimeArtifacts: unknown[];
  metadataArtifacts: unknown[];
};

console.log(
  JSON.stringify({
    fixture: "build/two-modules",
    contentHash: manifest.contentHash,
    runtimeArtifactCount: manifest.runtimeArtifacts.length,
    metadataArtifactCount: manifest.metadataArtifacts.length,
    elapsedMilliseconds: Math.round(performance.now() - started),
  }),
);
