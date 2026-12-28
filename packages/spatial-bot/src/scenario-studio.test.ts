import assert from "node:assert/strict";
import test from "node:test";
import { parseNpcScenario } from "./scenario.js";
import {
  STUDIO_MAX_MESSAGE_LENGTH,
  STUDIO_MAX_STEPS,
  STUDIO_MAX_ZONE_SPAN,
  STUDIO_PASSERBY_TIMEOUT_SECONDS,
  STUDIO_SAY_RADII,
  buildStudioScenarioDocument,
  type StudioStepInput,
} from "./scenario-studio.js";

// THE conformance pin: the builder mirrors the runtime parser's field names
// and bounds without importing it (the api consumes the builder, and the
// parser's module drags the whole bot-execution closure). Every document the
// studio can emit must parse — a build that passes here and fails at launch
// would be a scenario the manager blessed and the supervisor refused.
test("every studio-authorable document parses with the runtime parser", () => {
  const representative: StudioStepInput[] = [
    { type: "walk", x: 0, y: 0 },
    { type: "walk", x: 500, y: 500 },
    { type: "say", message: "a", radius: "near" },
    { type: "say", message: "m".repeat(STUDIO_MAX_MESSAGE_LENGTH), radius: "far" },
    { type: "wait", seconds: 1 },
    { type: "wait", seconds: 3_600 },
    { type: "wait-for-someone", radius: "normal" },
    { type: "wait-for-passerby", x: 34, y: 49, w: 4, h: 5 },
    { type: "wait-for-passerby", x: 0, y: 0, w: 1, h: 1 },
    {
      type: "wait-for-passerby",
      x: 500,
      y: 500,
      w: STUDIO_MAX_ZONE_SPAN,
      h: STUDIO_MAX_ZONE_SPAN,
    },
  ];
  representative.push({ type: "look-after-lamps", lighting: "Dusk.", dousing: "" });
  const build = buildStudioScenarioDocument({
    name: "n".repeat(80),
    loop: true,
    steps: representative,
  });
  assert.equal(build.ok, true);
  if (!build.ok) return;
  const parsed = parseNpcScenario(build.document);
  assert.equal(parsed.steps.length, representative.length);
  assert.equal(parsed.loop, true);

  const maximal = buildStudioScenarioDocument({
    name: "Full house",
    loop: false,
    steps: Array.from({ length: STUDIO_MAX_STEPS }, () => ({
      type: "wait" as const,
      seconds: 1,
    })),
  });
  assert.equal(maximal.ok, true);
  if (maximal.ok) assert.equal(parseNpcScenario(maximal.document).steps.length, STUDIO_MAX_STEPS);
});

test("the builder refuses out-of-bounds input with a named step", () => {
  const cases: Array<[StudioStepInput, RegExp]> = [
    [{ type: "walk", x: -1, y: 0 }, /non-negative integers/u],
    [{ type: "walk", x: 1.5, y: 0 }, /non-negative integers/u],
    [{ type: "walk", x: 501, y: 0 }, /out of any room/u],
    [{ type: "say", message: "   ", radius: "near" }, /line is empty/u],
    [{ type: "say", message: "m".repeat(501), radius: "near" }, /at most 500/u],
    [{ type: "wait", seconds: 0 }, /waits run from/u],
    [{ type: "wait", seconds: 3_601 }, /waits run from/u],
    [{ type: "wait-for-passerby", x: -1, y: 0, w: 1, h: 1 }, /non-negative integers/u],
    [{ type: "wait-for-passerby", x: 501, y: 0, w: 1, h: 1 }, /out of any room/u],
    [{ type: "wait-for-passerby", x: 0, y: 0, w: 0, h: 1 }, /at least one tile/u],
    [{ type: "wait-for-passerby", x: 0, y: 0, w: 1, h: 1.5 }, /at least one tile/u],
    [
      { type: "wait-for-passerby", x: 0, y: 0, w: STUDIO_MAX_ZONE_SPAN + 1, h: 1 },
      /at most 64 tiles per side/u,
    ],
    [{ type: "look-after-lamps", lighting: "m".repeat(501), dousing: "" }, /at most 500/u],
  ];
  for (const [step, expected] of cases) {
    const build = buildStudioScenarioDocument({ name: "Bounds", loop: false, steps: [step] });
    assert.equal(build.ok, false);
    if (!build.ok) assert.match(build.error, expected);
  }
  assert.equal(buildStudioScenarioDocument({ name: "Empty", loop: false, steps: [] }).ok, false);
  assert.equal(
    buildStudioScenarioDocument({
      name: "Too many",
      loop: false,
      steps: Array.from({ length: STUDIO_MAX_STEPS + 1 }, () => ({
        type: "wait" as const,
        seconds: 1,
      })),
    }).ok,
    false,
  );
});

test("say radii are honest presets, not free text", () => {
  assert.deepEqual(Object.keys(STUDIO_SAY_RADII).sort(), ["far", "near", "normal"]);
  const build = buildStudioScenarioDocument({
    name: "Reach",
    loop: false,
    steps: [{ type: "say", message: "hello", radius: "normal" }],
  });
  assert.equal(build.ok, true);
  if (build.ok) {
    const parsed = parseNpcScenario(build.document);
    const say = parsed.steps[0];
    assert.equal(say?.type === "say" ? say.radiusPx : null, 160);
  }
});

test("a passer-by wait carries the zone and a timeout that walks on", () => {
  const build = buildStudioScenarioDocument({
    name: "Crier",
    loop: true,
    steps: [{ type: "wait-for-passerby", x: 34, y: 49, w: 4, h: 5 }],
  });
  assert.equal(build.ok, true);
  if (!build.ok) return;
  const step = parseNpcScenario(build.document).steps[0];
  assert.equal(step?.type, "wait-for-zone-entry");
  if (step?.type !== "wait-for-zone-entry") return;
  assert.deepEqual(step.zone, { x: 34, y: 49, w: 4, h: 5 });
  assert.equal(step.timeoutMs, STUDIO_PASSERBY_TIMEOUT_SECONDS * 1_000);
  // A quiet night must not kill the character at its post.
  assert.equal(step.onTimeout, "continue");
});

test("looking after the lamps is authored as the last step, with its lines optional", () => {
  const lamps: StudioStepInput = { type: "look-after-lamps", lighting: " Dusk. ", dousing: " " };
  const build = buildStudioScenarioDocument({
    name: "Lamplighter",
    loop: false,
    steps: [{ type: "walk", x: 38, y: 30 }, lamps],
  });
  assert.equal(build.ok, true);
  if (!build.ok) return;
  assert.deepEqual((build.document.steps as unknown[])[1], {
    type: "tend-lamps",
    sayLighting: "Dusk.",
  });
  const early = buildStudioScenarioDocument({
    name: "Lamplighter",
    loop: true,
    steps: [lamps, { type: "wait", seconds: 1 }],
  });
  assert.match(early.ok ? "" : early.error, /must be the last step/u);
});
