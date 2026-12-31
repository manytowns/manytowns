import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { SPEAKER_SCRIPT } from "../src/routes/about-voice-speakers.ts";

it("marks simultaneous speakers and clears every stale mark when a source falls silent or stops", () => {
  const marks = Object.fromEntries(
    ["hall", "reader", "friend", "volunteer-left", "volunteer-right"].map((id) => [
      `voice-speaking-${id}`,
      { hidden: true },
    ]),
  );
  const update = runInNewContext(`${SPEAKER_SCRIPT}\nsetSpeaking;`, {
    document: { getElementById: (id: string) => marks[id] },
  }) as (active: Iterable<string>) => void;

  update(["hall", "reader"]);
  expect(marks["voice-speaking-hall"]!.hidden).toBe(false);
  expect(marks["voice-speaking-reader"]!.hidden).toBe(false);
  expect(marks["voice-speaking-friend"]!.hidden).toBe(true);

  update(new Set(["friend"]));
  expect(marks["voice-speaking-hall"]!.hidden).toBe(true);
  expect(marks["voice-speaking-reader"]!.hidden).toBe(true);
  expect(marks["voice-speaking-friend"]!.hidden).toBe(false);

  update(["volunteer-left", "volunteer-right"]);
  expect(marks["voice-speaking-friend"]!.hidden).toBe(true);
  expect(marks["voice-speaking-volunteer-left"]!.hidden).toBe(false);
  expect(marks["voice-speaking-volunteer-right"]!.hidden).toBe(false);

  update([]);
  expect(Object.values(marks).every(({ hidden }) => hidden)).toBe(true);
});
