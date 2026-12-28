import { describe, expect, it } from "vitest";
import type {
  SpatialAudioPropertyTemplateV1,
  WamAreaPropertyTemplateV1,
} from "../../src/spec/schema-types.ts";
import { validateWamAreaPropertyTemplate } from "../../src/spec/validate-inputs.ts";
import { lowerSpatialAudioProperty } from "../../src/spec/wam-properties.ts";

const POINT_PROPERTY_ID = "11111111-1111-5111-8111-111111111111";
const ZONE_PROPERTY_ID = "22222222-2222-5222-8222-222222222222";

describe("closed WAM property templates", () => {
  it("accepts every property variant retained by Rev 2.1", () => {
    const templates: WamAreaPropertyTemplateV1[] = [
      { kind: "external-exit" },
      { kind: "start", isDefault: null },
      { kind: "silent" },
      { kind: "focusable", zoomMarginMilli: 250 },
      {
        kind: "jitsi",
        roomName: "shelter-briefing",
        widthPercent: 80,
        closable: null,
        trigger: "onaction",
        triggerMessage: "Join briefing",
        noPrefix: false,
        jitsiRoomConfig: {
          startWithAudioMuted: true,
          startWithVideoMuted: false,
          jitsiRoomAdminTag: "moderator",
        },
      },
      {
        kind: "open-website",
        url: "https://example.test/archive",
        trigger: "onicon",
        triggerMessage: null,
        widthPercent: null,
        closable: true,
        allowAPI: false,
        policy: "fullscreen 'none'",
        newTab: null,
        forceNewTab: false,
      },
      { kind: "speaker-megaphone", name: "assembly", chatEnabled: false },
      {
        kind: "listener-megaphone",
        speakerZoneName: "assembly",
        chatEnabled: true,
      },
      {
        kind: "spatial-audio-point",
        audioUrl: "./audio/radio.ogg",
        volumeMilli: 500,
        loop: false,
        nearRadiusPx: 32,
        farRadiusPx: 128,
        minGainMilli: 0,
        sourcePointWorldPx: { x: 440, y: 104 },
      },
      {
        kind: "spatial-audio-zone",
        audioUrl: "./audio/wind.ogg",
        volumeMilli: null,
        loop: null,
        nearRadiusPx: null,
        farRadiusPx: null,
        minGainMilli: null,
        sourcePointWorldPx: null,
      },
      { kind: "extension", subtype: "manytowns.custom", data: { enabled: true } },
    ];

    for (const [index, template] of templates.entries()) {
      expect(() => validateWamAreaPropertyTemplate(template, `templates[${index}]`)).not.toThrow();
    }
  });

  it("rejects unknown fields, incomplete preserved shapes, and out-of-range milli values", () => {
    expect(() => validateWamAreaPropertyTemplate({ kind: "silent", extra: true })).toThrow(
      /extra.*unknown field/,
    );
    expect(() =>
      validateWamAreaPropertyTemplate({
        kind: "jitsi",
        roomName: "briefing",
        widthPercent: null,
        closable: null,
        trigger: null,
        triggerMessage: null,
        noPrefix: null,
        jitsiRoomConfig: { unreviewedOption: true },
      }),
    ).toThrow(/unreviewedOption.*unknown field/);
    expect(() =>
      validateWamAreaPropertyTemplate({
        kind: "open-website",
        url: "https://example.test",
        trigger: null,
        triggerMessage: null,
        widthPercent: null,
        closable: true,
        allowAPI: null,
        policy: null,
        newTab: null,
      }),
    ).toThrow(/forceNewTab.*required/);
    expect(() =>
      validateWamAreaPropertyTemplate({ kind: "focusable", zoomMarginMilli: 1001 }),
    ).toThrow(/0\.\.1000/);
  });
});

describe("exact spatial-audio lowering", () => {
  it("lowers the east-radio point with exact property/data key order and world pixels", () => {
    const template: SpatialAudioPropertyTemplateV1 = {
      kind: "spatial-audio-point",
      audioUrl: "./audio/radio.ogg",
      volumeMilli: 500,
      loop: false,
      nearRadiusPx: 32,
      farRadiusPx: 128,
      minGainMilli: 0,
      sourcePointWorldPx: { x: 440, y: 104 },
    };
    const lowered = lowerSpatialAudioProperty(POINT_PROPERTY_ID, template);

    expect(Object.keys(lowered)).toEqual(["id", "type", "subtype", "data"]);
    expect(Object.keys(lowered.data)).toEqual([
      "kind",
      "mode",
      "audioLink",
      "volume",
      "loop",
      "nearRadius",
      "farRadius",
      "minGain",
      "x",
      "y",
    ]);
    expect(lowered).toEqual({
      id: POINT_PROPERTY_ID,
      type: "extensionModule",
      subtype: "manytownsSpatialAudio",
      data: {
        kind: "spatialAudio",
        mode: "point",
        audioLink: "./audio/radio.ogg",
        volume: 0.5,
        loop: false,
        nearRadius: 32,
        farRadius: 128,
        minGain: 0,
        x: 440,
        y: 104,
      },
    });
    expect(JSON.stringify(lowered)).toBe(
      `{"id":"${POINT_PROPERTY_ID}","type":"extensionModule","subtype":"manytownsSpatialAudio","data":{"kind":"spatialAudio","mode":"point","audioLink":"./audio/radio.ogg","volume":0.5,"loop":false,"nearRadius":32,"farRadius":128,"minGain":0,"x":440,"y":104}}`,
    );
  });

  it("retains zero and false in a zone without ever emitting point coordinates", () => {
    const lowered = lowerSpatialAudioProperty(ZONE_PROPERTY_ID, {
      kind: "spatial-audio-zone",
      audioUrl: "./audio/machine-room.ogg",
      volumeMilli: 0,
      loop: false,
      nearRadiusPx: 0,
      farRadiusPx: 0,
      minGainMilli: 0,
      sourcePointWorldPx: null,
    });

    expect(Object.keys(lowered.data)).toEqual([
      "kind",
      "mode",
      "audioLink",
      "volume",
      "loop",
      "nearRadius",
      "farRadius",
      "minGain",
    ]);
    expect(lowered.data).toEqual({
      kind: "spatialAudio",
      mode: "zone",
      audioLink: "./audio/machine-room.ogg",
      volume: 0,
      loop: false,
      nearRadius: 0,
      farRadius: 0,
      minGain: 0,
    });
    expect(lowered.data).not.toHaveProperty("x");
    expect(lowered.data).not.toHaveProperty("y");
  });

  it("omits every null field and preserves point area-center behavior", () => {
    const lowered = lowerSpatialAudioProperty(POINT_PROPERTY_ID, {
      kind: "spatial-audio-point",
      audioUrl: "./audio/quiet.ogg",
      volumeMilli: null,
      loop: null,
      nearRadiusPx: null,
      farRadiusPx: null,
      minGainMilli: null,
      sourcePointWorldPx: null,
    });

    expect(Object.keys(lowered.data)).toEqual(["kind", "mode", "audioLink"]);
    expect(lowered.data).toEqual({
      kind: "spatialAudio",
      mode: "point",
      audioLink: "./audio/quiet.ogg",
    });
  });

  it("rejects zone coordinates and malformed property IDs before lowering", () => {
    expect(() =>
      lowerSpatialAudioProperty(ZONE_PROPERTY_ID, {
        kind: "spatial-audio-zone",
        audioUrl: "./audio/wind.ogg",
        volumeMilli: null,
        loop: null,
        nearRadiusPx: null,
        farRadiusPx: null,
        minGainMilli: null,
        sourcePointWorldPx: { x: 1, y: 2 },
      }),
    ).toThrow(/must be null for a zone/);
    expect(() =>
      lowerSpatialAudioProperty("not-a-uuid", {
        kind: "spatial-audio-point",
        audioUrl: "./audio/radio.ogg",
        volumeMilli: null,
        loop: null,
        nearRadiusPx: null,
        farRadiusPx: null,
        minGainMilli: null,
        sourcePointWorldPx: null,
      }),
    ).toThrow(/canonical lowercase UUID/);
  });

  it("rejects unsafe or noncanonical spatial-audio URLs before lowering", () => {
    const template = (audioUrl: string): SpatialAudioPropertyTemplateV1 => ({
      kind: "spatial-audio-point",
      audioUrl,
      volumeMilli: null,
      loop: null,
      nearRadiusPx: null,
      farRadiusPx: null,
      minGainMilli: null,
      sourcePointWorldPx: null,
    });
    for (const audioUrl of [
      "javascript:alert(1)",
      "./audio/../secret.ogg",
      ".\\audio\\radio.ogg",
      "https://user:secret@example.test/radio.ogg",
      " https://EXAMPLE.test:443/radio.ogg ",
      "./audio/%2e%2e/secret.ogg",
    ]) {
      expect(() => lowerSpatialAudioProperty(POINT_PROPERTY_ID, template(audioUrl))).toThrow(
        /audioUrl/,
      );
    }
    expect(() =>
      lowerSpatialAudioProperty(
        POINT_PROPERTY_ID,
        template("https://media.example.test/radio.ogg"),
      ),
    ).not.toThrow();
  });
});
