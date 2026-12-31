/** A walkable recorded example using the engine's distance, doorway and listening model. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type { VoiceDemoConfig, VoiceId } from "./about-voice-audio.ts";
import { SPEAKER_MARKUP, SPEAKER_STYLE } from "./about-voice-speakers.ts";

const folder = new URL("../../../theme/manytowns/voice-demo/", import.meta.url);
const speech = JSON.parse(readFileSync(new URL("speech-timing.json", folder), "utf8")) as {
  duration: number;
  clips: { id: VoiceId; file: string; enabled?: boolean }[];
  lines: VoiceDemoConfig["lines"];
};
const ambience = JSON.parse(readFileSync(new URL("ambience.json", folder), "utf8")) as {
  clips: {
    id: "fire" | "wind";
    file: string;
    volume: number;
    loopStart?: number;
    loopEnd?: number;
  }[];
};
const points: Record<VoiceId, { x: number; y: number }> = {
  hall: { x: 160, y: 137 },
  reader: { x: 480, y: 188 },
  friend: { x: 528, y: 222 },
  "volunteer-left": { x: 96, y: 207 },
  "volunteer-right": { x: 224, y: 207 },
};
const enabledClips = speech.clips.filter(({ enabled }) => enabled !== false);
const enabledSpeakers = new Set(enabledClips.map(({ id }) => id));
const config: VoiceDemoConfig = {
  duration: speech.duration,
  voices: enabledClips.map(({ id, file }) => ({
    id,
    url: `/theme/voice-demo/${file}`,
    at: points[id],
  })),
  lines: speech.lines.filter(({ speaker }) => enabledSpeakers.has(speaker)),
  doors: { open: "/theme/voice-demo/door-open.mp3", close: "/theme/voice-demo/door-close.mp3" },
  ambience: ambience.clips.map(({ file, ...clip }) => ({
    ...clip,
    url: `/theme/voice-demo/${file}`,
  })),
};
export const VOICE_FILES: readonly string[] = config.voices.map(({ url }) => url);
export const DEMO_AUDIO_FILES = [
  ...VOICE_FILES,
  ...Object.values(config.doors),
  ...config.ambience.map(({ url }) => url),
];

// Bundle the browser module once at startup. CSP hashes the exact emitted bytes.
const SCRIPT = buildSync({
  stdin: {
    contents: `import { startVoiceDemo } from "./about-voice-client.ts"; startVoiceDemo(${JSON.stringify(config)});`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    sourcefile: "voice-demo-entry.ts",
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
}).outputFiles[0]!.text;
export const VOICE_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

export const VOICE_STYLE = `
  .voice-scene{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,6fr);gap:clamp(1.5rem,4vw,3rem);align-items:start}
  .voice-demo{min-width:0;padding:.8rem;background:var(--do-panel);border:2px solid var(--do-line-2)}
  .voice-demo [hidden]{display:none}
  .voice-plan{position:relative;margin:0 0 .6rem;background:var(--do-black);overflow:hidden;cursor:crosshair;touch-action:pan-y}
  .voice-plan:focus-visible{outline:3px solid var(--do-amber);outline-offset:3px}
  .voice-plan .voice-art{display:block;width:100%;height:auto;aspect-ratio:5/3;image-rendering:pixelated;pointer-events:none;user-select:none}
  .voice-door-picture{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated}
  .voice-door-hit{position:absolute;z-index:4;left:51.25%;top:72.92%;transform:translate(-50%,-50%);width:5%;height:24%;min-width:44px;min-height:44px;padding:0;border:2px solid transparent;border-radius:3px;background:transparent;box-shadow:none;cursor:pointer}
  .voice-door-hit:hover{border-color:var(--do-amber);background:#1c172b22}
  .voice-door-hit:focus-visible{outline:3px solid var(--do-amber);outline-offset:2px;border-color:var(--do-black)}
  .voice-listener{position:absolute;z-index:2;left:var(--listener-x,20%);top:var(--listener-y,75%);width:10%;transform:translate(-50%,-100%);pointer-events:none}
  .voice-listener::before{content:"";position:absolute;left:10%;bottom:0;width:80%;height:12%;border:2px solid var(--do-amber);border-radius:50%;background:#1c172bcc}
  .voice-listener .voice-person{position:relative;display:block;width:100%;aspect-ratio:1;background:url('/theme/voice-demo/listener-walk.png') 0% 66.666667%/900% 400% no-repeat;image-rendering:pixelated}
  .voice-you{position:absolute;top:100%;left:50%;transform:translateX(-50%);padding:.05rem .3rem;background:var(--do-action);color:var(--do-on-action);font-size:.7rem;line-height:1.3;font-weight:700;white-space:nowrap}
  .voice-ear{position:absolute;bottom:90%;left:50%;transform:translateX(-50%);padding:.1rem .3rem;background:var(--do-black);color:var(--do-ink);border:1px solid var(--do-ink);font-size:.7rem;white-space:nowrap}
  .voice-destination{position:absolute;z-index:1;width:3.5%;aspect-ratio:2;transform:translate(-50%,-50%);border:2px solid var(--do-amber);border-radius:50%;box-shadow:0 0 0 2px var(--do-black);pointer-events:none}
  .voice-controls{display:flex;align-items:center;flex-wrap:wrap;gap:.6rem;margin:.45rem 0 .55rem}
  .voice-demo .btn{min-height:44px;flex:none}
  .voice-demo .btn:focus-visible{outline:3px solid var(--do-amber);outline-offset:2px}
  .voice-demo .voice-play{display:inline-flex;align-items:center;gap:.5em}
  .voice-play-icon svg{display:block;width:1em;height:1em;fill:currentColor}
  .voice-note,.voice-hint{font-size:.77rem;line-height:1.35;color:var(--do-dim-panel)}
  .voice-ambience{display:inline-flex;align-items:center;gap:.4rem;min-height:44px;font-size:.82rem;cursor:pointer}
  .voice-ambience input{width:1.1rem;height:1.1rem;accent-color:var(--do-action)}
  .voice-position{display:block;min-height:1.4em;margin:.3rem 0;font-size:.85rem;font-weight:700;color:var(--do-ink)}
  .voice-captions{display:grid;grid-template-columns:1fr 1fr;gap:.45rem}
  .voice-caption{min-width:0;padding:.55rem;background:var(--do-black)}
  .voice-caption header{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 .4rem;margin:0;padding:0;border:0;font-size:.77rem;line-height:1.3}
  .voice-caption b{color:var(--do-amber)}
  .voice-caption span{color:var(--do-dim-panel)}
  .voice-caption p{min-height:5.6em;font-size:.82rem;line-height:1.4;margin-top:.35rem}
  .voice-scene details{margin-top:.6rem}
  .voice-scene details p{font-size:.9rem}
  .voice-scene details b{color:var(--do-amber)}
  @media(max-width:960px){.voice-scene{grid-template-columns:minmax(0,1fr);gap:1rem}.voice-demo{width:100%;max-width:40rem;justify-self:center}}
  @media(max-width:360px){.voice-demo{padding:.55rem}.voice-caption{padding:.45rem}.voice-caption header{font-size:.72rem}}
  ${SPEAKER_STYLE}
`;

/** The explanation and transcript stay readable without JavaScript or sound. */
export const voiceDemo = `<section id="several-scenes" class="voice-scene" aria-labelledby="voice-heading">
  <div>
    <p class="eyebrow">Room for everyone to play</p>
    <h2 id="voice-heading">A town can hold more than one conversation.</h2>
    <p>A meeting fills the hall. Outside, two friends compare a letter. Step closer to join a scene,
      or move away for a side conversation. Pause beside the closed door to listen through it.</p>
  </div>
  <div class="voice-demo" id="voice-demo">
    <div class="voice-plan" id="voice-stage" tabindex="-1" role="group" aria-label="Walk around the hall and courtyard" aria-describedby="voice-controls-help voice-position">
      <img class="voice-art" src="/theme/voice-demo/scene.webp?v=walk" alt="A furnished hall with a fire on the left and two friends in the courtyard on the right, with a wooden door between them" width="640" height="384" loading="lazy" draggable="false">
      <img class="voice-door-picture" id="voice-door-picture" src="/theme/voice-demo/door-closed.png" alt="" width="640" height="384" loading="lazy" draggable="false">
      <span class="voice-destination" id="voice-destination" aria-hidden="true" hidden></span>
      <button class="voice-door-hit" type="button" id="voice-door-hotspot" aria-label="Open door" title="Open door" aria-controls="voice-door-picture" aria-describedby="voice-door-help" hidden></button>
      ${SPEAKER_MARKUP}
      <span class="voice-listener" aria-hidden="true"><span class="voice-person" id="voice-listener-person"></span><span class="voice-you">You</span><span class="voice-ear" id="voice-listening" hidden>Listening</span></span>
    </div>
    <div id="voice-player" hidden>
      <p class="voice-hint" id="voice-controls-help">Click or tap a place to walk there. With the scene focused, use arrow keys or WASD. Tap the door to open or close it.</p>
      <output class="voice-position" id="voice-position">In the hall</output>
      <div class="voice-controls">
        <button class="btn voice-play" type="button" id="voice-play" aria-pressed="false"><span class="voice-play-icon" id="voice-play-icon" aria-hidden="true"><svg viewBox="0 0 16 16" focusable="false"><path d="M4 2 14 8 4 14Z"/></svg></span><span class="voice-play-icon" id="voice-stop-icon" aria-hidden="true" hidden><svg viewBox="0 0 16 16" focusable="false"><path d="M3 3H13V13H3Z"/></svg></span><span id="voice-play-label">Play sound</span></button>
        <label class="voice-ambience"><input type="checkbox" id="voice-ambience" checked>Fire &amp; wind</label>
        <p class="voice-note">Recorded example with generated voices.</p>
      </div>
      <p class="voice-hint" id="voice-door-help">Open the pictured door to cross. Pause beside it to listen through it.</p>
      <p class="voice-hint" id="voice-status" role="status">Play sound, then walk around. It loops until you stop.</p>
      <div class="voice-captions" aria-label="Scene captions">
        <div class="voice-caption"><header><b>Hall</b><span id="voice-level-hall">Near</span></header><p id="voice-caption-hall">A meeting about bridge repairs.</p></div>
        <div class="voice-caption"><header><b>Courtyard</b><span id="voice-level-courtyard">Faint</span></header><p id="voice-caption-courtyard">Two friends compare a letter.</p></div>
      </div>
    </div>
    <details><summary>Read the scene</summary>
      <p>The two conversations happen at the same time. Walk nearer to a speaker to hear them more clearly.
        A closed door muffles the other side. Stand still beside either side of it for a moment to listen more closely.
        Click or tap the pictured door to open or close it. A speaking mark shows who is talking, even when their voice is faint.
        The fire stays in the hall, while light wind fills the courtyard.</p>
      ${config.lines.map(({ who, text }) => `<p><b>${who}:</b> ${text}</p>`).join("\n")}
    </details>
  </div>
</section><script>${SCRIPT}</script>`;
