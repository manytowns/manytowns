/**
 * Unit tests for the roleplay chat engine (packages/api/src/chat). Pure logic:
 * the verb grammar, the graduated radius ladder, and the untrusted wire guard.
 * What it keeps to: hard IC/OOC,
 * graduated radius, no dice, one persona/session.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MAX_BODY, parseInput, VERB_META, type Verb } from "../src/chat/rp-grammar.ts";
import {
  DEFAULT_BASE_SAY_RADIUS_PX,
  distance,
  hears,
  reachRadiusPx,
} from "../src/chat/rp-radius.ts";
import {
  parseControl,
  parseWire,
  RP_EMIT_PROOF_TTL_MS,
  RP_EVENT,
  toWire,
} from "../src/chat/rp-events.ts";
import { renderMessage } from "../src/chat/rp-render.ts";
import {
  inboundRequiresBarrier,
  applyInbound,
  applyInboundEvent,
  classifyInput,
  conductReportResult,
  decodeRoomTokenRoomId,
  EmitProofVerifier,
  IcMessageIdentitySet,
  IcTranscriptStore,
  icMessageIds,
  inboundIcIds,
  InboundDeliveryOrder,
  nextChatUnreadCount,
  oocCooldownSeconds,
  sayYellCooldownRemainingMs,
  SAY_YELL_COMPOSE_COOLDOWN_MS,
  startLiveIcAfterHistory,
  transcriptRoomContext,
  transcriptStorageKey,
  TRANSCRIPT_MAX_ENTRIES,
  valueAfterSuccessfulSubmit,
  composeLine,
  fileReport,
  type Mode,
} from "../src/chat/rp-panel-client.ts";
import { createEmitSigningAuthority } from "../src/routes/chat.ts";
import { signRoomToken } from "../src/room-token.ts";

function ok(raw: string) {
  const r = parseInput(raw);
  if (!r.ok) throw new Error(`expected ok for ${JSON.stringify(raw)}: ${r.error}`);
  return r.msg;
}

describe("rp-grammar — verb classification (hard IC/OOC)", () => {
  it("treats a plain line as in-character speech", () => {
    const m = ok("Hello, neighbor.");
    expect(m.verb).toBe("say");
    expect(m.ic).toBe(true);
    expect(m.reach).toBe("say");
    expect(m.body).toBe("Hello, neighbor.");
  });

  it("parses colon and slash-me as pose, semicolon as semipose", () => {
    expect(ok(":draws her blade").verb).toBe("pose");
    expect(ok("/me draws her blade").body).toBe("draws her blade");
    expect(ok(";'s eyes narrow").verb).toBe("semipose");
    for (const v of ["pose", "semipose"] as Verb[]) {
      expect(VERB_META[v].ic).toBe(true);
    }
  });

  it("only marks OOC when explicitly flagged — never inferred", () => {
    expect(ok("((brb, door))").verb).toBe("ooc");
    expect(ok("((brb, door))").ic).toBe(false);
    expect(ok("/ooc brb").verb).toBe("ooc");
    // a parenthetical that is NOT a full wrap stays in-character speech
    const partial = ok("I think (maybe) we go left");
    expect(partial.verb).toBe("say");
    expect(partial.ic).toBe(true);
  });

  it("extracts whisper target (bareword and quoted)", () => {
    const a = ok("/w Bob meet me outside");
    expect(a.verb).toBe("whisper");
    expect(a.target).toBe("Bob");
    expect(a.body).toBe("meet me outside");
    const b = ok('/whisper "Big Ross" the cache is empty');
    expect(b.target).toBe("Big Ross");
    expect(b.body).toBe("the cache is empty");
  });

  it("parses yell, emit, think with correct reach", () => {
    expect(ok("/yell HOLD THE GATE").reach).toBe("yell");
    expect(ok("@emit The door bangs open.").verb).toBe("emit");
    expect(ok("@emit The door bangs open.").reach).toBe("scene");
    expect(ok("/think this smells wrong").reach).toBe("self");
  });

  it("parses parameterless safety/control verbs", () => {
    for (const [raw, verb] of [
      ["/hold", "hold"],
      ["/layon", "layon"],
      ["/game", "layon"],
      ["/cut", "cut"],
      ["/x", "cut"],
    ] as const) {
      const m = ok(raw);
      expect(m.verb).toBe(verb);
      expect(m.control).toBe(true);
      expect(m.body).toBe("");
    }
  });

  it("returns helpful errors, never throws, on empty/partial input", () => {
    expect(parseInput("   ").ok).toBe(false);
    expect(parseInput(":").ok).toBe(false);
    expect(parseInput("/w Bob").ok).toBe(false); // target but no message
    expect(parseInput("/bogus hi").ok).toBe(false);
  });

  it("clamps an over-long body to MAX_BODY", () => {
    const long = "x".repeat(MAX_BODY + 50);
    expect(ok(long).body.length).toBe(MAX_BODY);
  });

  it("has NO dice/roll verb (owner decision Q3)", () => {
    expect(parseInput("/roll 2d6").ok).toBe(false);
    expect((VERB_META as Record<string, unknown>).roll).toBeUndefined();
  });
});

describe("rp-radius — graduated ladder", () => {
  const base = DEFAULT_BASE_SAY_RADIUS_PX;
  it("orders whisper < say < yell < scene", () => {
    expect(reachRadiusPx("whisper", base)).toBeLessThan(reachRadiusPx("say", base));
    expect(reachRadiusPx("say", base)).toBeLessThan(reachRadiusPx("yell", base));
    expect(reachRadiusPx("scene", base)).toBe(Infinity);
    expect(reachRadiusPx("self", base)).toBe(0);
  });

  it("gates hearing by distance per reach", () => {
    // just inside vs just outside the say ring
    expect(hears(base - 1, "say", base)).toBe(true);
    expect(hears(base + 1, "say", base)).toBe(false);
    // a yell carries where a say would not
    expect(hears(base * 3, "say", base)).toBe(false);
    expect(hears(base * 3, "yell", base)).toBe(true);
  });

  it("scene always hears; self is never heard by others", () => {
    expect(hears(999999, "scene", base)).toBe(true);
    expect(hears(0, "self", base)).toBe(false);
  });

  it("computes euclidean distance", () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});

describe("rp-events — untrusted wire guard", () => {
  const persona = { name: "Marrow" };
  const good = toWire("say", "hello", persona, { x: 10, y: 20 }, 1700000000000);

  it("round-trips a valid message", () => {
    expect(RP_EVENT).toBe("dystopia:rp:msg:v1");
    const parsed = parseWire(JSON.parse(JSON.stringify(good)));
    expect(parsed).not.toBeNull();
    expect(parsed!.persona.name).toBe("Marrow");
    expect(parsed!.reach).toBe("say");
  });

  it("rejects unknown verbs, control verbs, and reach/verb mismatch", () => {
    expect(parseWire({ ...good, verb: "roll" })).toBeNull();
    expect(parseWire({ ...good, verb: "hold" })).toBeNull(); // control isn't a chat msg
    expect(parseWire({ ...good, reach: "scene" })).toBeNull(); // say must carry reach "say"
  });

  it("rejects malformed persona, over-long body, bad coords, wrong version", () => {
    expect(parseWire({ ...good, persona: { name: "" } })).toBeNull();
    expect(parseWire({ ...good, persona: 42 })).toBeNull();
    expect(parseWire({ ...good, body: "x".repeat(MAX_BODY + 1) })).toBeNull();
    expect(parseWire({ ...good, x: Number.NaN })).toBeNull();
    expect(parseWire({ ...good, v: 2 })).toBeNull();
    expect(parseWire(null)).toBeNull();
    expect(parseWire("nope")).toBeNull();
  });
});

describe("rp-render — IC/OOC + a11y display contract", () => {
  const persona = { name: "Marrow" };
  const bodyText = (r: ReturnType<typeof renderMessage>) =>
    r.segments
      .filter((s) => s.t === "body")
      .map((s) => (s as { text: string }).text)
      .join("");

  it("marks IC vs OOC in the class AND the aria label (never colour-only)", () => {
    const say = renderMessage({ verb: "say", body: "hello", persona }, true);
    expect(say.cssClass).toContain("rp-ic");
    expect(say.cssClass).toContain("rp-say");
    expect(say.ariaLabel).toBe("Marrow says: hello");

    const ooc = renderMessage({ verb: "ooc", body: "brb", persona }, false);
    expect(ooc.cssClass).toContain("rp-ooc");
    expect(ooc.ariaLabel).toBe("Out of character, Marrow: brb");
    // the visible line carries the literal [OOC] label, not just a colour
    expect(ooc.segments.some((s) => s.t === "meta" && s.text.includes("[OOC]"))).toBe(true);
  });

  it("prefixes the persona name for pose and joins tightly for semipose", () => {
    expect(renderMessage({ verb: "pose", body: "draws her blade", persona }, true).ariaLabel).toBe(
      "Marrow draws her blade",
    );
    expect(bodyText(renderMessage({ verb: "pose", body: "draws her blade", persona }, true))).toBe(
      " draws her blade",
    );
    expect(
      bodyText(renderMessage({ verb: "semipose", body: "'s eyes narrow", persona }, true)),
    ).toBe("'s eyes narrow");
  });

  it("splits whisper into a private content line and a bystander notice", () => {
    const full = renderMessage(
      { verb: "whisper", body: "the cache is empty", persona, target: "Bob" },
      true,
    );
    expect(full.ariaLabel).toBe("Marrow whispers to you: the cache is empty");
    const notice = renderMessage(
      { verb: "whisper", body: "", persona, target: "Bob", asNotice: true },
      true,
    );
    expect(notice.ariaLabel).toBe("Marrow whispers to Bob");
    expect(bodyText(notice)).toBe(""); // the notice never leaks the whispered content
  });

  it("renders emit as explicitly GM-attributed narration without a persona name", () => {
    const body = '<img src=x onerror="alert(1)">';
    const r = renderMessage({ verb: "emit", body, persona }, true);
    expect(r.segments.some((s) => s.t === "name")).toBe(false);
    expect(r.segments).toContainEqual({ t: "meta", text: "Narration (GM): " });
    expect(r.segments).toContainEqual({ t: "body", text: body, style: "italic" });
    expect(r.ariaLabel).toBe(`Narration (GM): ${body}`);
  });
});

describe("rp-panel-client — pure routing + inbound gate", () => {
  const persona = { name: "Marrow" };
  const pos = { x: 0, y: 0 };

  it("routes a plain line to a broadcast with a self-echo record", () => {
    const a = classifyInput("hold the line", persona, pos, 1000);
    expect(a.kind).toBe("broadcast");
    expect(a.wire?.verb).toBe("say");
    expect(a.record?.ariaLabel).toBe("Marrow says: hold the line");
  });

  it("routes control, self-reach, whisper, and errors distinctly", () => {
    expect(classifyInput("/hold", persona, pos, 1).kind).toBe("control");
    expect(classifyInput("/think hmm", persona, pos, 1).kind).toBe("local");
    const w = classifyInput("/w Bob psst", persona, pos, 1);
    expect(w.kind).toBe("whisper");
    expect(w.target).toBe("Bob");
    expect(classifyInput("/nope", persona, pos, 1).kind).toBe("error");
  });

  it("applies the courtesy compose cooldown to say/yell only", () => {
    expect(sayYellCooldownRemainingMs("say", 1000, 1000)).toBe(SAY_YELL_COMPOSE_COOLDOWN_MS);
    expect(sayYellCooldownRemainingMs("yell", 1000, 1500)).toBe(250);
    expect(sayYellCooldownRemainingMs("say", 1000, 1750)).toBe(0);
    expect(sayYellCooldownRemainingMs("say", 1000, 999)).toBe(0);
    expect(sayYellCooldownRemainingMs("pose", 1000, 1000)).toBe(0);
    expect(sayYellCooldownRemainingMs("ooc", 1000, 1000)).toBe(0);
  });

  it("prefers the structured OOC retry interval and safely falls back", () => {
    expect(oocCooldownSeconds({ retryAfterSeconds: 3 }, "9")).toBe(3);
    expect(oocCooldownSeconds({}, "2")).toBe(2);
    expect(oocCooldownSeconds(null, null)).toBe(1);
  });

  it("wires cooldown helpers into speech notices and say/yell broadcast suppression", () => {
    const source = readFileSync(new URL("../src/chat/rp-panel-client.ts", import.meta.url), "utf8");
    expect(source).toContain("if (res.status === 429)");
    expect(source).toContain('res.headers.get("retry-after")');
    expect(source).toContain("Slow down a little. Try again in");
    expect(source).toContain(
      "sayYellCooldownRemainingMs(action.wire?.verb, lastSayOrYellAt, composedAt) > 0",
    );
    expect(source).toContain("lastSayOrYellAt = composedAt");
  });

  it("allows staff and GMs to compose emit while rejecting an ordinary persona", () => {
    const ordinary = classifyInput("@emit The gate opens.", persona, pos, 1);
    expect(ordinary).toEqual({
      kind: "error",
      message: "Only staff can narrate.",
    });

    for (const authority of ["staff", "GM"]) {
      const action = classifyInput("@emit The gate opens.", persona, pos, 1, { canEmit: true });
      expect(action.kind).toBe("broadcast");
      // Authority is a local courtesy gate, not public game persona metadata.
      expect(action.wire?.persona).toEqual(persona);
      expect(action.record?.ariaLabel, authority).toBe("Narration (GM): The gate opens.");
    }
  });

  it("routes every attestable verb to the verifier barrier, ordinary verbs to the bare gate", () => {
    // The production-only seam: the subscription dispatch decides bare-gate vs
    // verifier by this predicate. emit-only here (the PR-IC-1 defect) silently
    // dropped attested say/yell, since applyInbound rejects them.
    // whisper joined the attested set in PR-IC-3 (relayed + escrowed).
    for (const verb of ["emit", "say", "yell", "whisper"] as const) {
      expect(inboundRequiresBarrier(toWire(verb, "x", persona, pos, 1))).toBe(true);
    }
    for (const verb of ["pose", "think"] as const) {
      expect(inboundRequiresBarrier(toWire(verb, "x", persona, pos, 1))).toBe(false);
    }
    expect(inboundRequiresBarrier({ junk: true })).toBe(false);
  });

  it("inbound: drops bare say/yell (unsigned = forged) and garbage", () => {
    // Post-relay: only the attested path renders IC speech; a raw wire is a
    // forgery. The radius/garbage coverage moves to the attested tests below.
    expect(applyInbound(toWire("say", "close", persona, { x: 10, y: 0 }, 1), pos, 256)).toBeNull();
    expect(applyInbound(toWire("yell", "x", persona, { x: 10, y: 0 }, 1), pos, 256)).toBeNull();
    expect(applyInbound({ junk: true }, pos, 256)).toBeNull();
  });

  it("attested inbound: in-range renders, out-of-range and yell-vs-say radius hold", async () => {
    const near = signer.attest(
      toWire("say", "close", gmPersona, { x: 10, y: 0 }, proofNow),
      proofRoom,
      proofNow,
      "00000000-0000-4000-8000-0000000000b1",
    );
    expect(await applyInboundEvent({ data: near }, pos, 256, undefined, verifier())).not.toBeNull();
    const p = { x: 700, y: 0 };
    const farSay = signer.attest(
      toWire("say", "x", gmPersona, p, proofNow),
      proofRoom,
      proofNow,
      "00000000-0000-4000-8000-0000000000b2",
    );
    const farYell = signer.attest(
      toWire("yell", "x", gmPersona, p, proofNow),
      proofRoom,
      proofNow,
      "00000000-0000-4000-8000-0000000000b3",
    );
    expect(await applyInboundEvent({ data: farSay }, pos, 256, undefined, verifier())).toBeNull();
    expect(
      await applyInboundEvent({ data: farYell }, pos, 256, undefined, verifier()),
    ).not.toBeNull();
  });

  it("inbound: rejects direct game OOC so only the moderated Matrix history path can deliver it", () => {
    const faraway = { x: 99999, y: 0 };
    // a say from the far edge is distance-gated out …
    expect(applyInbound(toWire("say", "x", persona, faraway, 1), pos, 256)).toBeNull();
    expect(applyInbound(toWire("ooc", "brb, door", persona, faraway, 1), pos, 256)).toBeNull();
  });

  it("inbound: a whisper notice renders the act but never the body", () => {
    const rec = applyInbound(
      {
        v: 1,
        verb: "whisper",
        reach: "whisper",
        body: "",
        persona,
        x: 0,
        y: 0,
        ts: 1,
        notice: true,
        target: "Bob",
      },
      pos,
      256,
    );
    expect(rec?.ariaLabel).toBe("Marrow whispers to Bob");
  });

  it("inbound: rejects an unsigned emit even when its forgeable persona claims authority", () => {
    const forgedWire = {
      ...toWire("emit", "The gate opens.", { name: "Marrow" }, pos, 1),
      persona: { name: "Marrow", isStaff: true, isGm: false },
    };
    expect(applyInbound(forgedWire, pos, 256)).toBeNull();
  });

  const proofNow = 1_700_000_000_000;
  const proofRoom = "maps/demo/mainstreet.wam";
  const signer = createEmitSigningAuthority("emit-test-room-token-secret-a");
  const gmPersona = { name: "Marrow" };
  const signedEmit = (body = "The gate opens.", proofId = "00000000-0000-4000-8000-000000000001") =>
    signer.attest(toWire("emit", body, gmPersona, pos, proofNow), proofRoom, proofNow, proofId);
  const verifier = (options: { roomId?: string; now?: number } = {}) =>
    new EmitProofVerifier(signer.verificationKey, options.roomId ?? proofRoom, {
      now: () => options.now ?? proofNow + 1,
    });

  it("receiver: verifies a distant signed emit without senderId", async () => {
    const rec = await applyInboundEvent({ data: signedEmit() }, pos, 256, undefined, verifier());
    expect(rec?.ariaLabel).toBe("Narration (GM): The gate opens.");
  });

  const signedSay = (body = "Hello there.", proofId = "00000000-0000-4000-8000-0000000000a1") =>
    signer.attest(toWire("say", body, gmPersona, pos, proofNow), proofRoom, proofNow, proofId);

  it("receiver: verifies a server-attested say and rejects a bare (forged) one", async () => {
    // A signed say renders through the same verifier as narration.
    const rec = await applyInboundEvent({ data: signedSay() }, pos, 256, undefined, verifier());
    expect(rec).not.toBeNull();
    expect(rec?.segments.some((s) => s.t === "name")).toBe(true);
    // An UNSIGNED say wire — the pre-relay forgery — never renders now.
    const bare = toWire("say", "Hello there.", gmPersona, pos, proofNow);
    expect(await applyInboundEvent({ data: bare }, pos, 256, undefined, verifier())).toBeNull();
  });

  it("receiver: a say proof cannot be replayed as an emit (verb is in the signed tuple)", async () => {
    const say = signedSay();
    // Swap the verb but keep the signature: the canonical tuple no longer matches.
    const crossVerb = { ...say, verb: "emit", reach: "scene" };
    expect(
      await applyInboundEvent({ data: crossVerb }, pos, 256, undefined, verifier()),
    ).toBeNull();
  });

  it("say/yell respect the graduated radius even when attested", async () => {
    // Distant signed say (500px) is out of the 256 say-radius → dropped.
    const distant = signer.attest(
      toWire("say", "far", gmPersona, { x: 500, y: 0 }, proofNow),
      proofRoom,
      proofNow,
      "00000000-0000-4000-8000-0000000000a2",
    );
    expect(await applyInboundEvent({ data: distant }, pos, 256, undefined, verifier())).toBeNull();
  });

  it("receiver: rejects content tampering, room mismatch, expiry, and a wrong key", async () => {
    const message = signedEmit();
    expect(await verifier().verify({ ...message, body: "Forged replacement" })).toBeNull();
    expect(await verifier({ roomId: "maps/demo/elsewhere.wam" }).verify(message)).toBeNull();
    expect(await verifier({ now: proofNow + RP_EMIT_PROOF_TTL_MS }).verify(message)).toBeNull();

    const wrongSigner = createEmitSigningAuthority("emit-test-room-token-secret-b");
    const wrongKey = new EmitProofVerifier(
      {
        ...signer.verificationKey,
        publicKeyJwk: wrongSigner.verificationKey.publicKeyJwk,
      },
      proofRoom,
      {
        now: () => proofNow + 1,
      },
    );
    expect(await wrongKey.verify(message)).toBeNull();
  });

  it("receiver: suppresses identical replay and proof-id reuse for different signed content", async () => {
    const gate = verifier();
    const first = signedEmit();
    const concurrent = await Promise.all([gate.verify(first), gate.verify(first)]);
    expect(concurrent.filter((result) => result !== null)).toHaveLength(1);
    expect(await gate.verify(first)).toBeNull();

    const reusedId = first.proof.proofId;
    const replacement = signedEmit("A different signed narration.", reusedId);
    expect(await gate.verify(replacement)).toBeNull();
  });

  it("receiver: an invalid in-flight collision cannot reserve a legitimate proof id", async () => {
    const resolutions: Array<(valid: boolean) => void> = [];
    const subtle = {
      importKey: vi.fn().mockResolvedValue({}),
      verify: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolutions.push(resolve);
          }),
      ),
    } as unknown as SubtleCrypto;
    const gate = new EmitProofVerifier(signer.verificationKey, proofRoom, {
      now: () => proofNow + 1,
      maxSeenProofs: 1,
      subtle,
    });
    const legitimate = signedEmit();
    const invalid = gate.verify({ ...legitimate, body: "Tampered narration." });
    await vi.waitFor(() => expect(subtle.verify).toHaveBeenCalledTimes(1));

    const accepted = gate.verify(legitimate);
    await vi.waitFor(() => expect(subtle.verify).toHaveBeenCalledTimes(2));
    resolutions[0]!(false);
    resolutions[1]!(true);

    await expect(invalid).resolves.toBeNull();
    await expect(accepted).resolves.toEqual(legitimate);
  });

  it("receiver: fails closed instead of evicting a live proof when replay memory is full", async () => {
    const gate = new EmitProofVerifier(signer.verificationKey, proofRoom, {
      now: () => proofNow + 1,
      maxSeenProofs: 1,
    });
    expect(await gate.verify(signedEmit())).not.toBeNull();
    expect(
      await gate.verify(signedEmit("A second narration.", "00000000-0000-4000-8000-000000000002")),
    ).toBeNull();
  });

  it("receiver: direct forged emit and ordinary verbs perform no authority fetch", async () => {
    const forgedWire = {
      ...toWire("emit", "The gate opens.", { name: "Marrow" }, pos, 1),
      persona: { name: "Marrow", isStaff: true, isGm: false },
    };
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      expect(
        await applyInboundEvent({ data: forgedWire }, pos, 256, undefined, verifier()),
      ).toBeNull();
      // An ordinary (non-attested) verb still renders locally with no fetch;
      // say/yell now take the attested path, so use pose as the ordinary case.
      const pose = toWire("pose", "waves", persona, pos, 1);
      expect(
        await applyInboundEvent({ data: pose }, pos, 256, undefined, verifier()),
      ).not.toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("derives one deterministic public key and reads only the local room-token room", () => {
    expect(createEmitSigningAuthority("same-secret").verificationKey).toEqual(
      createEmitSigningAuthority("same-secret").verificationKey,
    );
    expect(createEmitSigningAuthority("other-secret").verificationKey).not.toEqual(
      createEmitSigningAuthority("same-secret").verificationKey,
    );

    const token = signRoomToken("player-sub", "room-token-secret", proofNow, undefined, {
      roomId: proofRoom,
    });
    expect(decodeRoomTokenRoomId(token)).toBe(proofRoom);
    expect(
      decodeRoomTokenRoomId(signRoomToken("player-sub", "room-token-secret", proofNow)),
    ).toBeNull();
  });

  it("clears the submitted line but preserves edits typed while attestation is pending", () => {
    expect(valueAfterSuccessfulSubmit("@emit Original", "@emit Original")).toBe("");
    expect(valueAfterSuccessfulSubmit("@emit Revised", "@emit Original")).toBe("@emit Revised");
  });

  it("keeps ordinary delivery synchronous until emit verification creates an order barrier", async () => {
    const delivery = new InboundDeliveryOrder();
    const painted: string[] = [];
    let releaseEmit!: () => void;
    const emitVerified = new Promise<void>((resolve) => {
      releaseEmit = resolve;
    });

    delivery.dispatch(() => {
      painted.push("ordinary-first");
    }, false);
    expect(painted).toEqual(["ordinary-first"]);

    delivery.dispatch(async () => {
      await emitVerified;
      painted.push("emit-a");
    }, true);
    delivery.dispatch(() => {
      painted.push("say-after-emit");
    }, false);
    delivery.dispatch(async () => {
      painted.push("emit-b");
    }, true);
    expect(painted).toEqual(["ordinary-first"]);

    releaseEmit();
    await vi.waitFor(() =>
      expect(painted).toEqual(["ordinary-first", "emit-a", "say-after-emit", "emit-b"]),
    );

    const afterFailedBarrier: string[] = [];
    const failedDelivery = new InboundDeliveryOrder();
    expect(() =>
      failedDelivery.dispatch(() => {
        throw new Error("invalid inbound emit");
      }, true),
    ).not.toThrow();
    failedDelivery.dispatch(() => {
      afterFailedBarrier.push("ordinary-after-failure");
    }, false);
    await vi.waitFor(() => expect(afterFailedBarrier).toEqual(["ordinary-after-failure"]));
  });
});

describe("rp-panel-client — transcript identity, travel restore, and unread", () => {
  const context = { roomId: "maps/millbrook.wam", actorKey: '["player@example.test",3]' };
  const record = renderMessage(
    { verb: "say", body: "Hold the line.", persona: { name: "Marrow" }, self: true },
    true,
  );

  function memoryStorage(initial?: string) {
    const values = new Map<string, string>();
    if (initial !== undefined) values.set(transcriptStorageKey(context.roomId), initial);
    return {
      values,
      getItem(key: string) {
        return values.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        values.set(key, value);
      },
    };
  }

  it("buffers live during pending history, then paints history first and flushes live once", async () => {
    const identities = new IcMessageIdentitySet();
    const painted: string[] = [];
    let releaseHistory!: () => void;
    const historyPending = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    let deliverLive!: (delivery: () => void) => void;
    const duringFetch = icMessageIds({ proofId: "proof-during-fetch" });
    const firstLive = icMessageIds({ proofId: "proof-first-live" });
    const secondLive = icMessageIds({ proofId: "proof-second-live" });
    const reentrantLive = icMessageIds({ proofId: "proof-reentrant-live" });
    const paintIfNew = (label: string, ids: string[]) => {
      if (identities.claim(ids)) painted.push(label);
    };

    const activation = startLiveIcAfterHistory(
      async () => {
        await historyPending;
        for (const [label, ids] of [
          ["older", icMessageIds({ txn: "proof-older", eventId: "$older" })],
          ["during-fetch", icMessageIds({ txn: "proof-during-fetch", eventId: "$during" })],
        ] as const) {
          paintIfNew(label, ids);
        }
      },
      (deliver) => {
        deliverLive = deliver;
      },
    );

    // These are actual subscription deliveries while the history promise is
    // pending. None may paint until the history pass has settled.
    deliverLive(() => paintIfNew("duplicate-live", duringFetch));
    deliverLive(() => {
      paintIfNew("first-live", firstLive);
      // A reentrant arrival during drain remains behind events already queued.
      deliverLive(() => paintIfNew("reentrant-live", reentrantLive));
    });
    deliverLive(() => paintIfNew("second-live", secondLive));
    deliverLive(() => paintIfNew("duplicate-first-live", firstLive));
    expect(painted).toEqual([]);

    releaseHistory();
    await activation;
    expect(painted).toEqual([
      "older",
      "during-fetch",
      "first-live",
      "second-live",
      "reentrant-live",
    ]);
  });

  it("claims Matrix event and txn/proof aliases as one IC message", () => {
    const identities = new IcMessageIdentitySet();
    expect(identities.claim(icMessageIds({ proofId: "proof-1" }))).toBe(true);
    expect(identities.claim(icMessageIds({ txn: "proof-1", eventId: "$event-1" }))).toBe(false);
    // The duplicate claim still records the newly learned Matrix alias.
    expect(identities.claim(icMessageIds({ eventId: "$event-1" }))).toBe(false);
    // Equal words remain distinct because body text is never an identity input.
    expect(identities.claim(icMessageIds({ proofId: "proof-2" }))).toBe(true);
  });

  it("binds ordinary sender-controlled message ids to the game sender", () => {
    const ordinary = {
      ...toWire("pose", "checks the gate", { name: "Marrow" }, { x: 5, y: 0 }, 1),
      _mid: "same-mid",
    };
    const firstSender = inboundIcIds({ data: ordinary, senderId: 41 });
    const secondSender = inboundIcIds({ data: ordinary, senderId: 42 });
    expect(firstSender).toEqual(["wire:41:same-mid"]);
    expect(secondSender).toEqual(["wire:42:same-mid"]);

    const identities = new IcMessageIdentitySet();
    expect(identities.claim(firstSender)).toBe(true);
    expect(identities.claim(secondSender)).toBe(true);
    expect(identities.claim(["wire:same-mid"])).toBe(false);
    expect(identities.claim([`wire:${Number.MAX_SAFE_INTEGER}0:same-mid`])).toBe(false);
    expect(identities.claim(["local:contains spaces"])).toBe(false);

    const firstLocal = inboundIcIds({ data: ordinary });
    const secondLocal = inboundIcIds({ data: ordinary, senderId: Number.NaN });
    expect(firstLocal[0]).toMatch(/^local:/u);
    expect(secondLocal[0]).toMatch(/^local:/u);
    expect(firstLocal).not.toEqual(secondLocal);
  });

  it("keeps verified attested proof identity independent of game sender metadata", () => {
    const proofId = "00000000-0000-4000-8000-000000000099";
    const authority = createEmitSigningAuthority("transcript-proof-identity-secret");
    const signed = authority.attest(
      toWire("say", "Hold.", { name: "Marrow" }, { x: 5, y: 0 }, 1_700_000_000_000),
      "maps/millbrook.wam",
      1_700_000_000_000,
      proofId,
    );
    expect(inboundIcIds({ data: signed, senderId: 41 })).toEqual([`ic:${proofId}`]);
    expect(inboundIcIds({ data: signed, senderId: 42 })).toEqual([`ic:${proofId}`]);
  });

  it("restores the exact rendered IC record and dedups a concurrent backfill", () => {
    const storage = memoryStorage();
    const firstPanel = new IcTranscriptStore(storage, context);
    firstPanel.append({ ids: icMessageIds({ proofId: "proof-restored" }), record });

    const reopened = new IcTranscriptStore(storage, context);
    const restored = reopened.restore();
    expect(restored).toEqual([{ ids: ["ic:proof-restored"], record }]);
    expect(restored[0]?.record.cssClass).toContain("rp-self");

    const identities = new IcMessageIdentitySet();
    expect(identities.claim(restored[0]!.ids)).toBe(true);
    expect(
      identities.claim(icMessageIds({ txn: "proof-restored", eventId: "$restored-event" })),
    ).toBe(false);
  });

  it("stores only already-rendered IC, caps the newest records, and ignores OOC", () => {
    const storage = memoryStorage();
    const store = new IcTranscriptStore(storage, context);
    const ooc = renderMessage(
      { verb: "ooc", body: "same words", persona: { name: "Marrow" } },
      false,
    );
    store.append({ ids: ["local:ooc"], record: ooc });
    for (let index = 0; index < TRANSCRIPT_MAX_ENTRIES + 2; index += 1) {
      const next = renderMessage(
        { verb: "pose", body: `entry ${index}`, persona: { name: "Marrow" } },
        true,
      );
      store.append({ ids: [`local:${index}`], record: next });
    }
    const restored = new IcTranscriptStore(storage, context).restore();
    expect(restored).toHaveLength(TRANSCRIPT_MAX_ENTRIES);
    expect(restored[0]?.ids).toEqual(["local:2"]);
    expect(restored.at(-1)?.ids).toEqual([`local:${TRANSCRIPT_MAX_ENTRIES + 1}`]);
    expect(restored.some((entry) => entry.record.cssClass.includes("rp-ooc"))).toBe(false);
  });

  it("storage denial and corrupt restore degrade silently without blocking compose", () => {
    const denied = {
      getItem(): string | null {
        throw new Error("storage denied");
      },
      setItem(): void {
        throw new Error("quota exceeded");
      },
    };
    const store = new IcTranscriptStore(denied, context);
    expect(store.restore()).toEqual([]);
    expect(() => store.append({ ids: ["local:safe"], record })).not.toThrow();
    expect(classifyInput("composer still works", { name: "Marrow" }, { x: 0, y: 0 }, 1).kind).toBe(
      "broadcast",
    );

    const corrupt = memoryStorage("{not json");
    expect(new IcTranscriptStore(corrupt, context).restore()).toEqual([]);

    const invalidId = memoryStorage(
      JSON.stringify({
        v: 1,
        roomId: context.roomId,
        actorKey: context.actorKey,
        entries: [{ ids: ["wire:unbound-mid"], record }],
      }),
    );
    expect(new IcTranscriptStore(invalidId, context).restore()).toEqual([]);
  });

  it("namespaces a room transcript by account session and never crosses actors", () => {
    const now = 1_700_000_000_000;
    const first = transcriptRoomContext(
      signRoomToken("first@example.test", "secret", now, undefined, {
        roomId: context.roomId,
        sessionVersion: 1,
      }),
    );
    const second = transcriptRoomContext(
      signRoomToken("second@example.test", "secret", now, undefined, {
        roomId: context.roomId,
        sessionVersion: 1,
      }),
    );
    expect(first?.roomId).toBe(context.roomId);
    expect(first?.actorKey).not.toBe(second?.actorKey);
    const storage = memoryStorage();
    new IcTranscriptStore(storage, first!).append({ ids: ["local:first"], record });
    expect(new IcTranscriptStore(storage, second!).restore()).toEqual([]);
  });

  it("increments unread only for new live lines painted while Chat is hidden", () => {
    const accepted = applyInbound(
      toWire("pose", "checks the gate", { name: "Marrow" }, { x: 5, y: 0 }, 1),
      { x: 0, y: 0 },
      256,
    );
    expect(accepted).not.toBeNull();
    let unread = 0;
    unread = nextChatUnreadCount(unread, {
      kind: "paint",
      source: "live",
      chatHidden: true,
    });
    unread = nextChatUnreadCount(unread, {
      kind: "paint",
      source: "live",
      chatHidden: false,
    });
    unread = nextChatUnreadCount(unread, {
      kind: "paint",
      source: "history",
      chatHidden: true,
    });
    unread = nextChatUnreadCount(unread, {
      kind: "paint",
      source: "restore",
      chatHidden: true,
    });
    expect(unread).toBe(1);
    unread = nextChatUnreadCount(unread, {
      kind: "paint",
      source: "live",
      chatHidden: true,
    });
    expect(unread).toBe(2);
    expect(nextChatUnreadCount(unread, { kind: "activate" })).toBe(0);
  });
});

describe("rp-panel-client — over-avatar bubble mapping (Track C)", () => {
  const persona = { name: "Marrow" };
  const pos = { x: 0, y: 0 };
  const bubbleOf = (raw: string) => classifyInput(raw, persona, pos, 1).bubble;

  it("say and yell pop a speech bubble", () => {
    for (const raw of ["hello there", "/yell HEY"]) {
      const b = bubbleOf(raw);
      expect(b, raw).toBeDefined();
      expect(b?.kind, raw).toBe("speech");
    }
  });

  it("a speech bubble carries the body text and a bounded auto-clear duration", () => {
    const b = bubbleOf("hold the line");
    expect(b?.text).toBe("hold the line");
    expect(b?.durationMs).toBeGreaterThanOrEqual(4000);
    expect(b?.durationMs).toBeLessThanOrEqual(12000);
  });

  it("/think pops a thinking cloud with NO duration (clears on movement)", () => {
    const b = bubbleOf("/think is this a trap?");
    expect(b?.kind).toBe("thinking");
    expect(b?.text).toBe("is this a trap?");
    expect(b?.durationMs).toBeUndefined();
  });

  it("poses, emit, ooc, whisper, and control verbs pop NO bubble (owner policy)", () => {
    expect(bubbleOf(":waves")).toBeUndefined();
    expect(bubbleOf(";grins")).toBeUndefined();
    expect(bubbleOf("/me draws her knife")).toBeUndefined();
    expect(bubbleOf("@emit The wind howls")).toBeUndefined();
    expect(bubbleOf("((brb, someone's at the door))")).toBeUndefined();
    expect(bubbleOf("/w Bob keep it down")).toBeUndefined();
    expect(bubbleOf("/hold")).toBeUndefined();
  });

  it("clamps a long line to the game's bubble cap with an ellipsis (transcript keeps the full body)", () => {
    const long = "a".repeat(300);
    const b = bubbleOf(long);
    expect(b?.text.length).toBeLessThanOrEqual(100);
    expect(b?.text.endsWith("…")).toBe(true);
    // duration is derived from the CLAMPED text, so a truncated line can't linger
    // longer than the max readable window.
    expect(b?.durationMs).toBeLessThanOrEqual(12000);
  });

  it("the bubble kind agrees with the grammar's VERB_META table", () => {
    expect(VERB_META.say.bubble).toBe("speech");
    expect(VERB_META.yell.bubble).toBe("speech");
    expect(VERB_META.think.bubble).toBe("think");
    expect(VERB_META.pose.bubble).toBeNull();
    expect(VERB_META.semipose.bubble).toBeNull();
    expect(VERB_META.emit.bubble).toBeNull();
    expect(VERB_META.whisper.bubble).toBeNull();
    expect(VERB_META.ooc.bubble).toBeNull();
  });
});

describe("rp — moderation, OOC zones, and remote safety calls (Increment 3)", () => {
  const me = { name: "Marrow" };
  const pos = { x: 0, y: 0 };

  it("parses /block, /ignore, /unblock, /report as moderation (not messages)", () => {
    const b = classifyInput("/block Griefer", me, pos, 1);
    expect(b.kind).toBe("moderation");
    expect(b.verb).toBe("block");
    expect(b.target).toBe("Griefer");
    expect(classifyInput("/ignore X", me, pos, 1).verb).toBe("block");
    expect(classifyInput("/unblock Griefer", me, pos, 1).verb).toBe("unblock");
    const r = classifyInput('/report "Griefer" slurs in local', me, pos, 1);
    expect(r.kind).toBe("moderation");
    expect(r.verb).toBe("report");
    expect(r.target).toBe("Griefer");
    expect(r.message).toBe("slurs in local");
    expect(classifyInput("/report Griefer slurs in local", me, pos, 1)).toEqual({
      kind: "error",
      message: 'Put the full name in quotes. Try /report "Name" reason.',
    });
    expect(classifyInput('/report "Griefer"', me, pos, 1)).toEqual({
      kind: "error",
      message: 'Tell staff what happened. Try /report "Name" reason.',
    });
    expect(classifyInput("/block", me, pos, 1).kind).toBe("error");
  });

  it("requires the API acknowledgement before treating a report as recorded", async () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    await expect(
      conductReportResult(json({ ok: true, id: "00000000-0000-4000-8000-000000000001" })),
    ).resolves.toBe("recorded");
    await expect(conductReportResult(json({ ok: false }, 500))).resolves.toBe("failed");
    await expect(
      conductReportResult(new Response("<html>Log in</html>", { status: 200 })),
    ).resolves.toBe("failed");
    const redirectedAck = json({
      ok: true,
      id: "00000000-0000-4000-8000-000000000002",
    });
    Object.defineProperty(redirectedAck, "redirected", { value: true });
    await expect(conductReportResult(redirectedAck)).resolves.toBe("failed");
    await expect(conductReportResult(json({ error: "unknown_target" }, 404))).resolves.toBe(
      "unknown_target",
    );
    await expect(conductReportResult(json({ error: "ambiguous_target" }, 404))).resolves.toBe(
      "ambiguous_target",
    );
    await expect(
      conductReportResult(json({ error: "system_actor_not_reportable" }, 422)),
    ).resolves.toBe("system_actor");
    await expect(conductReportResult(json({}, 429))).resolves.toBe("rate_limited");
  });

  it("requires an explicit name boundary for multi-word report targets", () => {
    const action = classifyInput('/report "Ash Meridian" kept following me', me, pos, 1);
    expect(action).toMatchObject({
      kind: "moderation",
      verb: "report",
      target: "Ash Meridian",
      message: "kept following me",
    });
    expect(classifyInput("/report Ash Meridian kept following me", me, pos, 1).kind).toBe("error");
    expect(
      classifyInput('/report "Ash \\"Red\\" Meridian" kept following me', me, pos, 1),
    ).toMatchObject({
      kind: "moderation",
      target: 'Ash "Red" Meridian',
      message: "kept following me",
    });
    expect(classifyInput('/report "Ash \\ Meridian" reason', me, pos, 1).kind).toBe("error");
  });

  it("says a report went only when the server says it kept one", async () => {
    const answers = (status: number, body: unknown) =>
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));
    try {
      answers(201, { ok: true, id: "r1" });
      expect(await fileReport("Big Bob", "why")).toEqual({
        ok: true,
        message: "Staff have your report about Big Bob.",
      });
      answers(200, {});
      expect(await fileReport("Big Bob", "why")).toMatchObject({ ok: false });
      answers(404, { error: "unknown_target" });
      expect((await fileReport("Big Bob", "why")).message).toMatch(/^Nobody in this room/u);
      vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
      expect((await fileReport("Big Bob", "why")).ok).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("takes the whole name in /block and /unblock, with or without quotes", () => {
    for (const line of ["/block Big Bob", '/block "Big Bob"', "/unblock Big Bob "]) {
      expect(classifyInput(line, me, pos, 1).target).toBe("Big Bob");
    }
  });

  it("puts a button and what was typed together, and lets a typed command win", () => {
    const said = (typed: string, how: Mode, to?: string) => {
      const parsed = parseInput(composeLine(typed, how, to));
      if (!parsed.ok) return parsed.error;
      const { verb, body, target } = parsed.msg;
      return [verb, body, ...(target === undefined ? [] : [target])];
    };
    expect(said("hello", "say")).toEqual(["say", "hello"]);
    expect(said("waves", "emote")).toEqual(["pose", "waves"]);
    expect(said("help!", "yell")).toEqual(["yell", "help!"]);
    expect(said("The gate opens.", "narrate")).toEqual(["emit", "The gate opens."]);
    expect(said("psst", "whisper", 'Jo "Red" \\ Vale')).toEqual([
      "whisper",
      "psst",
      'Jo "Red" \\ Vale',
    ]);
    expect(said("/yell run", "whisper", "Bo")).toEqual(["yell", "run"]);
    expect(said("((brb))", "yell")).toEqual(["ooc", "brb"]);
    // Nobody picked: it must never be said aloud instead.
    expect(parseInput(composeLine("a secret", "whisper"))).toMatchObject({ ok: false });
    expect(composeLine("   ", "whisper", "Bo")).toBe("");
  });

  it("mutes inbound messages from a blocked persona", async () => {
    const from = { name: "Griefer" };
    // Attested say from a blocked persona is still muted (the render reads the
    // server-stamped persona name); a raw say never renders at all now.
    const now = 1_700_000_000_000;
    const room = "maps/demo/mainstreet.wam";
    const localSigner = createEmitSigningAuthority("block-test-secret");
    const localVerifier = () =>
      new EmitProofVerifier(localSigner.verificationKey, room, { now: () => now + 1 });
    const signed = localSigner.attest(
      toWire("say", "noise", from, { x: 5, y: 0 }, now),
      room,
      now,
      "00000000-0000-4000-8000-0000000000c1",
    );
    expect(
      await applyInboundEvent({ data: signed }, pos, 256, undefined, localVerifier()),
    ).not.toBeNull();
    const signed2 = localSigner.attest(
      toWire("say", "noise", from, { x: 5, y: 0 }, now),
      room,
      now,
      "00000000-0000-4000-8000-0000000000c2",
    );
    expect(
      await applyInboundEvent({ data: signed2 }, pos, 256, new Set(["Griefer"]), localVerifier()),
    ).toBeNull();
    const notice = {
      v: 1,
      verb: "whisper",
      reach: "whisper",
      body: "",
      persona: from,
      x: 5,
      y: 0,
      ts: 1,
      notice: true,
      target: "Marrow",
    };
    expect(applyInbound(notice, pos, 256, new Set(["Griefer"]))).toBeNull();
  });

  it("mutes IC speech inside an OOC zone but allows OOC", () => {
    expect(classifyInput("hello there", me, pos, 1, { inOocZone: true }).kind).toBe("error");
    expect(classifyInput(":waves", me, pos, 1, { inOocZone: true }).kind).toBe("error");
    expect(classifyInput("((brb))", me, pos, 1, { inOocZone: true }).kind).toBe("broadcast");
    expect(classifyInput("hello there", me, pos, 1, { inOocZone: false }).kind).toBe("broadcast");
  });

  it("validates remote safety-control payloads", () => {
    expect(parseControl({ verb: "hold", by: "GM Rex" })).toEqual({ verb: "hold", by: "GM Rex" });
    expect(parseControl({ verb: "cut", by: "Ana" })?.verb).toBe("cut");
    expect(parseControl({ verb: "explode", by: "x" })).toBeNull();
    expect(parseControl({ verb: "hold", by: "" })).toBeNull();
    expect(parseControl(null)).toBeNull();
  });
});
