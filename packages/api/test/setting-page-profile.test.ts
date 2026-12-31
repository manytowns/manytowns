import { describe, expect, it } from "vitest";
import { readSettingPageProfile } from "../src/setting-page-profile.ts";
import { settingPageProfileFixture } from "./support/setting-page-profile-fixture.ts";

describe("a setting's public organizer profile", () => {
  it("accepts explicit plain content and makes its own validated copy", () => {
    const supplied = settingPageProfileFixture();
    const page = readSettingPageProfile(supplied);
    expect(page).toEqual(supplied);
    expect(page).not.toBe(supplied);
    supplied.proof[0]!.title = "Changed later";
    expect(page!.proof[0]!.title).toBe("Prepare a scene");
  });

  it("keeps network evaluation separate from chapter request choices", () => {
    const profile = settingPageProfileFixture();
    profile.network = {
      title: "Evaluate a whole network",
      text: "A separate conversation about the network's requirements.",
      button: "Discuss a network evaluation",
    };
    expect(readSettingPageProfile(profile)?.network).toEqual(profile.network);
    expect(
      readSettingPageProfile({
        ...profile,
        inquiry: { ...profile.inquiry, purposes: ["network"] },
      }),
    ).toBeNull();
    expect(
      readSettingPageProfile({
        ...profile,
        inquiry: { ...profile.inquiry, purposes: ["pilot", "pilot"] },
      }),
    ).toBeNull();
  });

  it("accepts only browser image addresses without credentials or executable schemes", () => {
    const profile = settingPageProfileFixture();
    for (const address of [
      "javascript:alert(1)",
      "data:image/svg+xml,test",
      "http://example.com/a.webp",
      "https://someone:secret@example.com/a.webp",
      "//example.com/a.webp",
      "/\\example.com/a.webp",
      "https://example.com/a.webp#part",
      "/a%0A.webp",
      "https://example.com/'onerror='bad",
      "https://example.com/a.webp\n",
    ]) {
      for (const field of ["src", "fullSrc"]) {
        expect(
          readSettingPageProfile({ ...profile, hero: { ...profile.hero, [field]: address } }),
          `${field}: ${address}`,
        ).toBeNull();
      }
    }
    expect(
      readSettingPageProfile({
        ...profile,
        hero: { ...profile.hero, src: "https://images.example.com/scene.webp?v=1&size=2" },
      })?.hero.src,
    ).toBe("https://images.example.com/scene.webp?v=1&size=2");
  });

  it("accepts a separate full image address without changing the inline image", () => {
    const profile = settingPageProfileFixture();
    profile.hero.fullSrc = "https://images.example.com/scene-full.webp?v=1&size=2";
    profile.proof[1]!.image!.fullSrc = "/theme/chapter/review-full.webp";
    const page = readSettingPageProfile(profile);
    expect(page?.hero).toEqual(profile.hero);
    expect(page?.proof[1]!.image).toEqual(profile.proof[1]!.image);
    expect(page?.hero.src).toBe("https://play.example.com/theme/chapter/scene.webp");
    for (const fullSrc of [null, false, "", `/${"a".repeat(1500)}`]) {
      expect(
        readSettingPageProfile({
          ...profile,
          proof: [profile.proof[0], { ...profile.proof[1], image: { ...profile.hero, fullSrc } }],
        }),
        String(fullSrc),
      ).toBeNull();
    }
  });

  it("rejects markup, controls, unbounded content and unsupported versions", () => {
    const profile = settingPageProfileFixture();
    for (const change of [
      { headline: "<script>bad</script>" },
      { lead: "A\u0000page" },
      { format: 2 },
      { headline: "x".repeat(141) },
      { faq: Array.from({ length: 9 }, () => profile.faq[0]) },
      { proof: [profile.proof[0]] },
      { facts: [] },
      { another: "unsupported" },
      { hero: { ...profile.hero, alt: "" } },
      { hero: { ...profile.hero, download: true } },
    ]) {
      expect(readSettingPageProfile({ ...profile, ...change })).toBeNull();
    }
    expect(
      readSettingPageProfile({
        ...profile,
        lead: "界".repeat(1600),
        proof: Array.from({ length: 6 }, () => ({ title: "A scene", text: "界".repeat(1600) })),
        facts: Array.from({ length: 6 }, () => ({ title: "A fact", text: "界".repeat(1600) })),
      }),
    ).toBeNull();
  });

  it("accepts image dimensions only as a bounded pair", () => {
    const profile = settingPageProfileFixture();
    expect(
      readSettingPageProfile({
        ...profile,
        hero: { ...profile.hero, width: 1440, height: 900 },
      })?.hero,
    ).toMatchObject({ width: 1440, height: 900 });
    for (const dimensions of [
      { width: 1440 },
      { height: 900 },
      { width: 0, height: 900 },
      { width: 10_001, height: 900 },
      { width: 1.5, height: 900 },
      { width: "1440", height: "900" },
    ]) {
      expect(
        readSettingPageProfile({
          ...profile,
          hero: { ...profile.hero, ...dimensions },
        }),
      ).toBeNull();
    }
  });

  it("uses the ordinary page for missing, malformed or incomplete profiles", () => {
    for (const value of [null, undefined, false, [], "{}", {}, { format: 1 }]) {
      expect(readSettingPageProfile(value)).toBeNull();
    }
  });
});
