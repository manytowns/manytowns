/** A recorded scene heard through the same distance and door model as a live town. */
import { createHash } from "node:crypto";
import { hear, WOODEN_DOOR } from "../../../../rpgjs/src/shared/spatial-audio.ts";

const PLACES = {
  hall: {
    at: { x: 96, y: 80 },
    words:
      "In the hall, the meeting is clear. The courtyard conversation is a murmur through the closed door.",
  },
  door: {
    at: { x: 192, y: 80 },
    words:
      "At the doorway, the meeting is muffled behind you. The courtyard conversation is close by.",
  },
  courtyard: {
    at: { x: 288, y: 80 },
    words:
      "In the courtyard, the two friends are clear. The meeting carries on faintly through the closed door.",
  },
};
const SPEAKERS = [
  { file: "hall", at: { x: 64, y: 64 }, outside: false },
  { file: "reader", at: { x: 288, y: 48 }, outside: true },
  { file: "friend", at: { x: 304, y: 112 }, outside: true },
];
const doorway = { x: 192, y: 80 };
const range = { baseVolume: 0.7, nearRadius: 96, farRadius: 384 };

/** Only the little floor plan is invented. Distance, direction and muffling come from the engine. */
const mixes = Object.fromEntries(
  Object.entries(PLACES).map(([name, { at, words }]) => [
    name,
    {
      words,
      voices: SPEAKERS.map((speaker) => {
        const direct = (name !== "hall") === speaker.outside;
        return hear(
          at,
          speaker.at,
          {
            direct,
            distance: direct
              ? Math.hypot(at.x - speaker.at.x, at.y - speaker.at.y)
              : Math.hypot(at.x - doorway.x, at.y - doorway.y) +
                Math.hypot(speaker.at.x - doorway.x, speaker.at.y - doorway.y),
            from: direct ? speaker.at : doorway,
            doors: direct ? [] : [WOODEN_DOOR],
          },
          range,
        );
      }),
    },
  ]),
);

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
const status = byId("voice-status"), caption = byId("voice-caption"), description = byId("voice-description");
const places = ${JSON.stringify(mixes)}, lines = ${JSON.stringify(LINES)};
const AudioContext = window.AudioContext || window.webkitAudioContext;
if (AudioContext) {
  let context, tracks = [], state = "idle", generation = 0, pending = [], place = "hall";
  const captions = () => {
    const time = tracks[0]?.audio.currentTime || 0;
    const said = lines.filter((line) => time >= line.start && time < line.end);
    caption.textContent = said.map((line) => line.who + ": " + line.text).join(" ") || "A pause in the conversations.";
  };
  const mix = () => {
    tracks.forEach((track, i) => {
      const heard = places[place].voices[i], now = context.currentTime;
      track.gain.gain.setTargetAtTime(heard.gain, now, .035);
      track.filter.frequency.setTargetAtTime(heard.cutoff, now, .035);
      track.pan.pan.setTargetAtTime(heard.pan, now, .035);
    });
    description.textContent = places[place].words;
    scene.dataset.place = place;
  };
  const stop = (words = "Stopped. Choose a place and hear the scene again.") => {
    generation++;
    state = "idle";
    pending.splice(0).forEach((cancel) => cancel());
    tracks.forEach(({ audio }) => { audio.pause(); try { audio.currentTime = 0; } catch {} });
    button.textContent = "Hear the scene";
    button.setAttribute("aria-pressed", "false");
    status.textContent = words;
    caption.textContent = "The full scene is also written below.";
  };
  const ready = (audio) => new Promise((resolve, reject) => {
    if (audio.readyState >= 3) { resolve(); return; }
    let timer;
    const finish = (error) => {
      clearTimeout(timer);
      audio.removeEventListener("canplay", loaded);
      audio.removeEventListener("error", failed);
      pending = pending.filter((one) => one !== cancel);
      error ? reject(error) : resolve();
    };
    const loaded = () => finish(), failed = () => finish(new Error("Audio unavailable"));
    const cancel = () => finish(new Error("Stopped"));
    pending.push(cancel);
    audio.addEventListener("canplay", loaded);
    audio.addEventListener("error", failed);
    timer = setTimeout(failed, 15000);
    audio.load();
  });
  const setup = () => {
    if (context) return;
    const next = new AudioContext();
    try {
      tracks = ${JSON.stringify(SPEAKERS.map(({ file }) => `/theme/voice-demo/${file}.mp3`))}.map((url) => {
      const audio = new Audio();
      audio.preload = "none";
      audio.src = url;
      const source = next.createMediaElementSource(audio), filter = next.createBiquadFilter();
      const gain = next.createGain(), pan = next.createStereoPanner();
      filter.type = "lowpass";
      source.connect(filter).connect(gain).connect(pan).connect(next.destination);
      audio.addEventListener("playing", () => { if (state === "idle") audio.pause(); });
      audio.addEventListener("error", () => {
        if (state === "playing") stop("The recording could not play. Try again, or read the scene below.");
      });
      return { audio, filter, gain, pan };
      });
      context = next;
    } catch (error) {
      tracks = [];
      next.close().catch(() => {});
      throw error;
    }
    tracks[0].audio.addEventListener("timeupdate", () => { if (state === "playing") captions(); });
    tracks[0].audio.addEventListener("ended", () => stop("The scene has ended. Choose another place and hear it again."));
    mix();
  };
  button.addEventListener("click", async () => {
    if (state !== "idle") { stop(); return; }
    const attempt = ++generation;
    state = "loading";
    button.textContent = "Stop the scene";
    button.setAttribute("aria-pressed", "true");
    status.textContent = "Loading the recorded scene…";
    try {
      setup();
      await Promise.all([context.resume(), ...tracks.map(({ audio }) => ready(audio))]);
      if (attempt !== generation) return;
      tracks.forEach(({ audio }) => { audio.currentTime = 0; });
      await Promise.all(tracks.map(({ audio }) => audio.play()));
      if (attempt !== generation) {
        if (state === "idle") tracks.forEach(({ audio }) => audio.pause());
        return;
      }
      state = "playing";
      status.textContent = "Playing. Choose a place to hear the difference.";
      captions();
    } catch {
      if (attempt === generation) stop("The recording could not play. Try again, or read the scene below.");
    }
  });
  byId("voice-places").addEventListener("change", (event) => {
    if (!Object.hasOwn(places, event.target.value)) return;
    place = event.target.value;
    if (context) mix();
    else { scene.dataset.place = place; description.textContent = places[place].words; }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden && state !== "idle") stop(); });
  window.addEventListener("pagehide", () => stop());
  player.hidden = false;
}
}`;

export const VOICE_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

export const VOICE_STYLE = `
  .voice-scene{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,5fr);gap:clamp(1.5rem,5vw,4rem);align-items:center}
  .voice-demo{min-width:0;padding:1rem;background:var(--do-panel);border:2px solid var(--do-line-2)}
  .voice-plan{position:relative;display:grid;grid-template-columns:1fr 1fr;min-height:9.5rem;margin-bottom:.8rem;background:var(--do-black)}
  .voice-room{padding:.75rem .8rem 2rem;border:2px solid var(--do-line-2)}
  .voice-room+.voice-room{border-left:0}
  .voice-room b{display:block;color:var(--do-amber)}
  .voice-room p{font-size:.83rem;line-height:1.4;color:var(--do-ink);margin-top:.35rem}
  .voice-door{position:absolute;left:50%;top:65%;width:12px;height:25px;background:var(--do-amber);transform:translate(-50%,-50%);border:2px solid var(--do-black)}
  .voice-listener{position:absolute;bottom:.5rem;left:22%;transform:translateX(-50%);padding:.15rem .5rem;background:var(--do-action);color:var(--do-on-action);font-size:.8rem;font-weight:700;white-space:nowrap}
  .voice-demo[data-place="door"] .voice-listener{left:50%}
  .voice-demo[data-place="courtyard"] .voice-listener{left:77%}
  .voice-places{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.35rem;padding:0;margin:0 0 .7rem;border:0;min-width:0}
  .voice-places legend{font-size:.85rem;font-weight:700;padding:0 0 .45rem;color:var(--do-ink)}
  .voice-places label{display:flex;align-items:center;justify-content:center;min-height:44px;padding:.35rem .2rem;border:1px solid var(--do-line-2);background:var(--do-black);color:var(--do-ink);cursor:pointer;font-size:.85rem;font-weight:700;text-align:center}
  .voice-places input:checked+label{background:var(--do-action);color:var(--do-on-action);box-shadow:var(--do-action-lip)}
  .voice-places input:focus-visible+label{outline:3px dashed currentColor;outline-offset:-5px}
  .voice-demo .btn{min-height:44px}
  .voice-description,.voice-caption{font-size:.88rem;line-height:1.45;color:var(--do-ink)}
  .voice-description{min-height:4.1em;margin:.65rem 0}
  .voice-caption{min-height:4.3em;padding:.6rem;background:var(--do-black);margin-top:.7rem}
  .voice-status,.voice-note{font-size:.8rem;line-height:1.4;color:var(--do-dim-panel);margin-top:.6rem}
  .voice-scene details{margin-top:.9rem}
  .voice-scene details p{font-size:.9rem}
  .voice-scene details b{color:var(--do-amber)}
  @media(max-width:960px){.voice-scene{grid-template-columns:minmax(0,1fr);gap:1rem}.voice-demo{width:100%;max-width:34rem;justify-self:center}}
  @media(max-width:360px){.voice-demo{padding:.65rem}.voice-places label{font-size:.78rem}.voice-room{padding-inline:.55rem}}
`;

/** The explanation and full transcript stay readable without JavaScript or sound. */
export const voiceDemo = `<section id="several-scenes" class="voice-scene" aria-labelledby="voice-heading">
  <div>
    <p class="eyebrow">Room for everyone to play</p>
    <h2 id="voice-heading">A town can hold more than one conversation.</h2>
    <p>A lively meeting fills the hall. In the courtyard, two friends compare a curious letter,
      with the debate still carrying through the door.</p>
    <p>Your group can play several scenes at once. Walk closer to join in, or step away for a side conversation.</p>
  </div>
  <div class="voice-demo" id="voice-demo" data-place="hall">
    <div class="voice-plan" aria-hidden="true">
      <div class="voice-room"><b>The hall</b><p>A meeting about the bridge</p></div>
      <div class="voice-room"><b>The courtyard</b><p>Two friends and a letter</p></div>
      <span class="voice-door"></span><span class="voice-listener">You</span>
    </div>
    <div id="voice-player" hidden>
      <fieldset class="voice-places" id="voice-places">
        <legend>Choose where to listen</legend>
        <input class="sr-only" type="radio" name="voice-place" value="hall" id="voice-hall" checked>
        <label for="voice-hall">In the hall</label>
        <input class="sr-only" type="radio" name="voice-place" value="door" id="voice-door">
        <label for="voice-door">At the doorway</label>
        <input class="sr-only" type="radio" name="voice-place" value="courtyard" id="voice-courtyard">
        <label for="voice-courtyard">In the courtyard</label>
      </fieldset>
      <p class="voice-description" id="voice-description" aria-live="polite">${PLACES.hall.words}</p>
      <button class="btn" type="button" id="voice-play" aria-pressed="false">Hear the scene</button>
      <p class="voice-status" id="voice-status" role="status">About 20 seconds. Change places while it plays.</p>
      <p class="voice-caption" id="voice-caption" aria-label="Scene captions">The full scene is also written below.</p>
    </div>
    <p class="voice-note">Recorded scene. No microphone needed.</p>
    <details><summary>Read the scene</summary>
      <p>The two conversations happen at the same time. A closed door muffles the voices on the other side.</p>
      ${LINES.map(({ who, text }) => `<p><b>${who}:</b> ${text}</p>`).join("\n")}
    </details>
  </div>
</section><script>${SCRIPT}</script>`;
