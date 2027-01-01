import assert from "node:assert/strict";
import { test } from "node:test";

test("the browser choice wins, follows a new world's default when reset, and survives blocked storage", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const saved = new Map<string, string>([["manytownsInteractionLayout", "wrong"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    },
  });
  try {
    const interaction = await import("../src/client/interaction.ts");
    let changed = 0;
    const stop = interaction.onInteractionLayoutChange(() => changed++);
    assert.equal(interaction.interactionPreference(), "world");
    assert.equal(interaction.interactionLayout(), "bottom");
    interaction.setWorldInteractionLayout("thumb");
    assert.equal(interaction.interactionLayout(), "thumb");
    interaction.setInteractionPreference("bottom");
    assert.equal(interaction.interactionLayout(), "bottom");
    assert.equal(saved.get(interaction.INTERACTION_PREFERENCE_KEY), "bottom");
    interaction.setWorldInteractionLayout("bottom");
    interaction.setWorldInteractionLayout("thumb");
    assert.equal(interaction.interactionLayout(), "bottom");
    interaction.setInteractionPreference("world");
    assert.equal(interaction.interactionLayout(), "thumb");
    assert.equal(saved.has(interaction.INTERACTION_PREFERENCE_KEY), false);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("Storage is blocked");
      },
    });
    assert.doesNotThrow(() => interaction.setInteractionPreference("bottom"));
    assert.equal(interaction.interactionLayout(), "bottom");
    assert.ok(changed >= 5);
    stop();
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
