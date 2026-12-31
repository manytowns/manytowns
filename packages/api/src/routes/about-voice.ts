/** A recorded example using the engine's distance, doorway and listening model. */
import { createHash } from "node:crypto";
import { hear, listenedAt, WOODEN_DOOR } from "../../../../rpgjs/src/shared/spatial-audio.ts";
import { SPEAKER_MARKUP, SPEAKER_SCRIPT, SPEAKER_STYLE } from "./about-voice-speakers.ts";

export const VOICE_FILES: readonly string[] = ["hall", "reader", "friend"].map(
  (file) => `/theme/voice-demo/${file}.mp3`,
);
const SPEAKERS = [
  { id: "hall", at: { x: 160, y: 137 }, outside: false },
  { id: "reader", at: { x: 480, y: 188 }, outside: true },
  { id: "friend", at: { x: 528, y: 222 }, outside: true },
];
const doorway = { x: 328, y: 288 };
const range = { baseVolume: 0.7, nearRadius: 96, farRadius: 512 };

/** A shut door never admits the clear path; listening changes only its muffler. */
const samplesFor = (closed: boolean, listening = false) =>
  Array.from({ length: 101 }, (_, position) => {
    const at = { x: 128 + (416 * position) / 100, y: 288 };
    return SPEAKERS.map((speaker) => {
      const sameSide = at.x >= doorway.x === speaker.outside;
      const clear = hear(
        at,
        speaker.at,
        { direct: true, distance: 0, from: speaker.at, doors: [] },
        range,
      );
      const corner = hear(
        at,
        speaker.at,
        {
          direct: sameSide,
          distance:
            Math.hypot(at.x - doorway.x, at.y - doorway.y) +
            Math.hypot(speaker.at.x - doorway.x, speaker.at.y - doorway.y),
          from: doorway,
          doors: closed && !sameSide ? [listening ? listenedAt(WOODEN_DOOR) : WOODEN_DOOR] : [],
        },
        range,
      );
      if (closed || sameSide) return corner;
      // The open passage admits a clearer path as the listener reaches its edge.
      const crossing = Math.max(0, 1 - Math.abs(at.x - doorway.x) / 32);
      const direct = crossing * crossing * (3 - 2 * crossing);
      return {
        gain: Number((corner.gain + (clear.gain - corner.gain) * direct).toFixed(5)),
        pan: Number((corner.pan + (clear.pan - corner.pan) * direct).toFixed(5)),
        cutoff: Math.round(corner.cutoff * (clear.cutoff / corner.cutoff) ** direct),
      };
    });
  });
const mixes = {
  open: samplesFor(false),
  closed: samplesFor(true),
  listening: samplesFor(true, true),
};

const LINES = [
  {
    who: "In the hall",
    start: 0.5,
    end: 3.3,
    text: "The bridge needs repairs before the next market.",
  },
  { who: "Reader", start: 1.2, end: 4.2, text: "Look at the seal on this letter." },
  { who: "Friend", start: 5, end: 6.7, text: "That's the mill's mark." },
  {
    who: "In the hall",
    start: 7,
    end: 12.2,
    text: "We have the timber. What we need are a few willing hands.",
  },
  { who: "Reader", start: 9.4, end: 12.6, text: "I found it under the flour sacks." },
  { who: "Friend", start: 13.3, end: 15.8, text: "Then somebody has been back since we left." },
  {
    who: "In the hall",
    start: 14,
    end: 17.4,
    text: "All right, one at a time. Who can help tomorrow?",
  },
];

const SCRIPT = `{
const byId = (id) => document.getElementById(id);
const player = byId("voice-player"), button = byId("voice-play"), scene = byId("voice-demo");
const slider = byId("voice-distance"), status = byId("voice-status"), position = byId("voice-position");
const samples = ${JSON.stringify(mixes)}, lines = ${JSON.stringify(LINES)}, urls = ${JSON.stringify(VOICE_FILES)};
const sourceIds = ${JSON.stringify(SPEAKERS.map(({ id }) => id))};
const doorButton = byId("voice-door"), listenButton = byId("voice-listen"), doorHint = byId("voice-door-help");
${SPEAKER_SCRIPT}
const AudioContext = window.AudioContext || window.webkitAudioContext, duration = 18.4;
if (AudioContext && window.fetch) {
  let context, buffers, tracks = [], state = "idle", generation = 0, controller, timer, captionTimer, started = 0;
  let doorClosed = true, listening = false, listeningTimer, side = "hall";
  const nearDoor = () => Math.abs(128 + 4.16 * Number(slider.value) - 328) <= 48;
  const level = (gain) => gain > .35 ? "Near" : gain > .12 ? "Further away" : "Faint";
  const captions = () => {
    const time = Math.max(0, context.currentTime - started) % duration;
    const said = lines.filter((line) => time >= line.start && time < line.end);
    byId("voice-caption-hall").textContent = said.filter((line) => line.who === "In the hall").map((line) => line.text).join(" ") || "A pause in the meeting.";
    byId("voice-caption-courtyard").textContent = said.filter((line) => line.who !== "In the hall").map((line) => line.who + ": " + line.text).join(" ") || "The friends pause.";
    const active = [];
    tracks.forEach((track, i) => {
      track.analyser.getFloatTimeDomainData(track.wave);
      const rms = Math.sqrt(track.wave.reduce((sum, value) => sum + value * value, 0) / track.wave.length);
      if (rms > .006) track.lastSpoke = context.currentTime;
      if (context.currentTime - track.lastSpoke < .18) active.push(sourceIds[i]);
    });
    setSpeaking(active);
  };
  const mix = (immediate = false) => {
    let value = Math.max(0, Math.min(100, Number(slider.value) || 0));
    if (doorClosed) value = side === "hall" ? Math.min(value, 43) : Math.max(value, 54);
    else side = 128 + 4.16 * value < 328 ? "hall" : "courtyard";
    slider.value = String(value);
    const table = samples[doorClosed ? listening ? "listening" : "closed" : "open"];
    const lower = Math.floor(value), upper = Math.min(100, lower + 1), fraction = value - lower;
    const heard = table[lower].map((one, i) => {
      const next = table[upper][i];
      return { gain: one.gain + (next.gain - one.gain) * fraction, pan: one.pan + (next.pan - one.pan) * fraction, cutoff: one.cutoff * (next.cutoff / one.cutoff) ** fraction };
    });
    tracks.forEach((track, i) => {
      const now = context.currentTime;
      for (const [parameter, value] of [[track.gain.gain, heard[i].gain], [track.filter.frequency, heard[i].cutoff], [track.pan.pan, heard[i].pan]]) {
        if (immediate) parameter.setValueAtTime(value, now);
        else parameter.setTargetAtTime(value, now, .035);
      }
    });
    const place = doorClosed && nearDoor()
      ? (listening ? "Listening from the " : "At the ") + side + " side of the door"
      : value < 39 ? "In the hall" : value < 58 ? "At the doorway" : "In the courtyard";
    position.textContent = place;
    slider.setAttribute("aria-valuetext", place + ", " + Math.round(value) + "% toward the courtyard");
    scene.style.setProperty("--listener-x", (20 + value * .65) + "%");
    byId("voice-level-hall").textContent = level(heard[0].gain);
    byId("voice-level-courtyard").textContent = level(Math.max(heard[1].gain, heard[2].gain));
    byId("voice-door-picture").src = "/theme/voice-demo/door-" + (doorClosed ? "closed" : "open") + ".png";
    doorButton.textContent = doorClosed ? "Open door" : "Close door";
    listenButton.hidden = !doorClosed;
    listenButton.setAttribute("aria-pressed", String(listening));
    byId("voice-listening").hidden = !listening;
    const help = doorClosed
      ? listening ? "Listening through the closed door from the " + side + "." : "Open the door to cross. Pause beside it to listen through it."
      : "The door is open. Close it to compare how voices carry.";
    if (doorHint.textContent !== help) doorHint.textContent = help;
  };
  const waitToListen = () => {
    clearTimeout(listeningTimer);
    listeningTimer = undefined;
    if (doorClosed && nearDoor()) listeningTimer = setTimeout(() => {
      listeningTimer = undefined;
      listening = true;
      mix();
    }, 1500);
  };
  const dispose = (track) => {
    try { track.source.stop(); } catch {}
    for (const node of [track.source, track.analyser, track.filter, track.gain, track.pan]) node?.disconnect();
  };
  const stop = (words = "Sound off.") => {
    generation++;
    state = "idle";
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    clearInterval(captionTimer);
    clearTimeout(listeningTimer);
    listeningTimer = undefined;
    setSpeaking([]);
    tracks.splice(0).forEach(dispose);
    button.textContent = "Play sound";
    button.setAttribute("aria-pressed", "false");
    status.textContent = words;
    byId("voice-caption-hall").textContent = "A meeting about bridge repairs.";
    byId("voice-caption-courtyard").textContent = "Two friends compare a letter.";
  };
  button.addEventListener("click", async () => {
    if (state !== "idle") { stop(); return; }
    const attempt = ++generation, request = new AbortController();
    controller = request;
    state = "loading";
    button.textContent = "Stop sound";
    button.setAttribute("aria-pressed", "true");
    status.textContent = "Loading sound…";
    let rejectCancelled;
    const cancelled = new Promise((_, reject) => { rejectCancelled = reject; });
    const aborted = () => rejectCancelled(new Error("Stopped"));
    request.signal.addEventListener("abort", aborted, { once: true });
    timer = setTimeout(() => request.abort(), 15000);
    try {
      context ||= new AudioContext();
      const loading = buffers ? Promise.resolve(buffers) : Promise.all(urls.map(async (url) => {
        const response = await window.fetch(url, { signal: request.signal, credentials: "omit" });
        if (!response.ok) throw new Error("Audio unavailable");
        return context.decodeAudioData(await response.arrayBuffer());
      }));
      const [, ready] = await Promise.race([Promise.all([context.resume(), loading]), cancelled]);
      if (attempt !== generation) return;
      if (ready.some((buffer) => buffer.duration < duration)) throw new Error("Incomplete recording");
      buffers = ready;
      for (const buffer of ready) {
        const track = { source: context.createBufferSource() };
        tracks.push(track);
        track.analyser = context.createAnalyser();
        track.analyser.fftSize = 512;
        track.wave = new Float32Array(track.analyser.fftSize);
        track.lastSpoke = -Infinity;
        track.filter = context.createBiquadFilter();
        track.gain = context.createGain();
        track.pan = context.createStereoPanner();
        const { source, analyser, filter, gain, pan } = track;
        source.buffer = buffer;
        source.loop = true;
        source.loopStart = 0;
        source.loopEnd = duration;
        filter.type = "lowpass";
        source.connect(analyser).connect(filter).connect(gain).connect(pan).connect(context.destination);
      }
      mix(true);
      started = context.currentTime + .04;
      tracks.forEach(({ source }) => source.start(started));
      state = "playing";
      status.textContent = "Sound is looping. Move the slider to listen.";
      captions();
      captionTimer = setInterval(captions, 100);
      if (!listening && listeningTimer === undefined) waitToListen();
    } catch {
      if (attempt === generation) stop("Sound could not play. Try again, or read the scene below.");
    } finally {
      request.signal.removeEventListener("abort", aborted);
      if (attempt === generation) { clearTimeout(timer); controller = undefined; }
    }
  });
  slider.addEventListener("input", () => {
    listening = false;
    mix();
    waitToListen();
  });
  doorButton.addEventListener("click", () => {
    clearTimeout(listeningTimer);
    listening = false;
    doorClosed = !doorClosed;
    mix();
    waitToListen();
  });
  listenButton.addEventListener("click", () => {
    if (!doorClosed) return;
    listening = false;
    slider.value = side === "hall" ? "43" : "54";
    mix();
    waitToListen();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden && state !== "idle") stop(); });
  window.addEventListener("pagehide", () => stop());
  mix();
  player.hidden = false;
}
}`;

export const VOICE_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

export const VOICE_STYLE = `
  .voice-scene{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,6fr);gap:clamp(1.5rem,4vw,3rem);align-items:start}
  .voice-demo{min-width:0;padding:.8rem;background:var(--do-panel);border:2px solid var(--do-line-2)}
  .voice-demo [hidden]{display:none}
  .voice-plan{position:relative;margin:0 0 .6rem;background:var(--do-black);overflow:hidden}
  .voice-plan .voice-art{display:block;width:100%;height:auto;aspect-ratio:5/3;image-rendering:pixelated}
  .voice-door-picture{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated}
  .voice-listener{position:absolute;z-index:2;left:var(--listener-x,20%);top:75%;width:10%;transform:translate(-50%,-100%)}
  .voice-listener .voice-person{width:100%;height:auto;image-rendering:pixelated}
  .voice-listener::before{content:"";position:absolute;left:10%;bottom:0;width:80%;height:12%;border:2px solid var(--do-amber);border-radius:50%;background:#1c172bcc}
  .voice-listener .voice-person{position:relative}
  .voice-you{position:absolute;top:100%;left:50%;transform:translateX(-50%);padding:.05rem .3rem;background:var(--do-action);color:var(--do-on-action);font-size:.7rem;line-height:1.3;font-weight:700;white-space:nowrap}
  .voice-ear{position:absolute;bottom:90%;left:50%;transform:translateX(-50%);padding:.1rem .3rem;background:var(--do-black);color:var(--do-ink);border:1px solid var(--do-ink);font-size:.7rem;white-space:nowrap}
  .voice-controls{display:flex;align-items:center;gap:.6rem;margin:.45rem 0 .55rem}
  .voice-door-controls{display:flex;flex-wrap:wrap;gap:.5rem;margin:.3rem 0}
  .voice-door-controls+.voice-hint{margin:.35rem 0 .65rem}
  .voice-demo .btn{min-height:44px;flex:none}
  .voice-note,.voice-hint{font-size:.77rem;line-height:1.35;color:var(--do-dim-panel)}
  .voice-distance-label{display:flex;justify-content:space-between;flex-wrap:wrap;gap:.2rem .5rem;font-size:.85rem;font-weight:700;color:var(--do-ink)}
  .voice-position{font-weight:400}
  .voice-distance{display:block;width:100%;min-height:44px;cursor:ew-resize;accent-color:var(--do-action)}
  .voice-distance:focus-visible{outline:3px solid var(--do-amber);outline-offset:2px}
  .voice-landmarks{position:relative;display:flex;justify-content:space-between;gap:.5rem;font-size:.75rem;line-height:1.3;color:var(--do-dim-panel);margin-bottom:.6rem}
  .voice-landmarks span:nth-child(2){position:absolute;left:48.08%;transform:translateX(-50%)}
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
    <figure class="voice-plan" aria-label="A meeting hall and courtyard separated by a wooden door">
      <img class="voice-art" src="/theme/voice-demo/scene.webp" alt="A furnished hall on the left and two friends in the courtyard on the right, with a wooden door between them" width="640" height="384" loading="lazy">
      <img class="voice-door-picture" id="voice-door-picture" src="/theme/voice-demo/door-closed.png" alt="" width="640" height="384" loading="lazy">
      ${SPEAKER_MARKUP}
      <span class="voice-listener" aria-hidden="true"><img class="voice-person" id="voice-listener-person" src="/theme/voice-demo/listener.png" alt="" width="64" height="64"><span class="voice-you">You</span><span class="voice-ear" id="voice-listening" hidden>Listening</span></span>
    </figure>
    <div id="voice-player" hidden>
      <div class="voice-controls">
        <button class="btn" type="button" id="voice-play" aria-pressed="false">Play sound</button>
        <p class="voice-note">Recorded example with generated voices.</p>
      </div>
      <div class="voice-door-controls">
        <button class="btn" type="button" id="voice-door" aria-controls="voice-door-picture">Open door</button>
        <button class="btn" type="button" id="voice-listen" aria-pressed="false" aria-describedby="voice-door-help">Listen at door</button>
      </div>
      <p class="voice-hint" id="voice-door-help">Open the door to cross. Pause beside it to listen through it.</p>
      <div class="voice-distance-label"><label for="voice-distance">Move between conversations</label><output class="voice-position" id="voice-position" for="voice-distance">In the hall</output></div>
      <input class="voice-distance" id="voice-distance" type="range" min="0" max="100" step="1" value="0" aria-valuetext="In the hall, 0% toward the courtyard" aria-describedby="voice-status">
      <div class="voice-landmarks" aria-hidden="true"><span>Hall</span><span>Door</span><span>Courtyard</span></div>
      <p class="voice-hint" id="voice-status" role="status">Play sound, then move the slider. It loops until you stop.</p>
      <div class="voice-captions" aria-label="Scene captions">
        <div class="voice-caption"><header><b>Hall</b><span id="voice-level-hall">Near</span></header><p id="voice-caption-hall">A meeting about bridge repairs.</p></div>
        <div class="voice-caption"><header><b>Courtyard</b><span id="voice-level-courtyard">Faint</span></header><p id="voice-caption-courtyard">Two friends compare a letter.</p></div>
      </div>
    </div>
    <details><summary>Read the scene</summary>
      <p>The two conversations happen at the same time. A closed door muffles the other side.
        In a town, stand still beside either side of the door to listen more closely. The Listen at door button moves you there in this example.
        A speaking mark shows who is talking, even when their voice is faint.</p>
      ${LINES.map(({ who, text }) => `<p><b>${who}:</b> ${text}</p>`).join("\n")}
    </details>
  </div>
</section><script>${SCRIPT}</script>`;
