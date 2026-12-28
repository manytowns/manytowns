import { describe, expect, it, vi } from "vitest";
import { avatarManifestFromCatalog, seedAvatarRegistryRecord } from "../../asset-registry/index.ts";
import { getCatalog } from "../../lpc-catalog.ts";
import { AppearanceInputError, materializeGeneratedAppearance } from "./creator-input.ts";

const catalog = getCatalog();
const baselineRegistry = avatarManifestFromCatalog(catalog).map((entry) =>
  seedAvatarRegistryRecord(entry, "baseline"),
);

describe("generated appearance materialization", () => {
  it("refuses a guide whose skin is nowhere in the catalog", () => {
    expect(() =>
      materializeGeneratedAppearance({
        seed: "invalid-palette",
        policy: "starter",
        bodyType: "male",
        lookGuide: {
          bodyBase: "human",
          defaultTint: "not-a-catalog-tint",
          allowedTints: ["not-a-catalog-tint"],
        },
        registryRows: baselineRegistry,
        authority: "public",
      }),
    ).toThrow(AppearanceInputError);
  });

  it("uses only a configured allowed tint even when its default is outside the set", () => {
    const appearance = materializeGeneratedAppearance({
      seed: "valid-palette",
      policy: "starter",
      bodyType: "male",
      lookGuide: {
        bodyBase: "human",
        defaultTint: "amber",
        allowedTints: ["olive"],
      },
      registryRows: baselineRegistry,
      authority: "public",
    });

    expect(appearance.skinTint).toBe("olive");
  });

  it("reports each slot omitted by the validated effective projection", () => {
    const onOmittedSlot = vi.fn();
    const registryWithoutClothes = baselineRegistry.filter((row) => row.typeName !== "clothes");

    const appearance = materializeGeneratedAppearance({
      seed: "omitted-clothes",
      policy: "npc",
      bodyType: "male",
      registryRows: registryWithoutClothes,
      authority: "public",
      onOmittedSlot,
    });

    expect(appearance.layers).not.toHaveProperty("clothes");
    expect(onOmittedSlot).toHaveBeenCalledTimes(1);
    expect(onOmittedSlot).toHaveBeenCalledWith("clothes");
  });
});
