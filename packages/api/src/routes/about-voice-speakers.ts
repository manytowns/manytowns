/** The speaking marks follow the real characters in the recorded scene. */
const SPEAKERS = [
  { id: "hall", x: 160, y: 137 },
  { id: "reader", x: 480, y: 188 },
  { id: "friend", x: 528, y: 222 },
  { id: "volunteer-left", x: 96, y: 207 },
  { id: "volunteer-right", x: 224, y: 207 },
] as const;

export const SPEAKER_MARKUP = SPEAKERS.map(
  ({ id, x, y }) =>
    `<span class="voice-speaker" id="voice-speaking-${id}" style="left:${(x / 640) * 100}%;top:${(y / 384) * 100}%" aria-hidden="true" hidden><span class="voice-speaking-label">Speaking</span></span>`,
).join("");

export const SPEAKER_STYLE = `
  .voice-speaker{position:absolute;z-index:3;width:6.25%;height:14.58333%;transform:translate(-50%,-100%);
    border:2px solid var(--do-ink);border-radius:4px;box-shadow:0 0 0 2px var(--do-black);pointer-events:none}
  .voice-speaker[hidden]{display:none}
  .voice-speaking-label{position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);
    padding:.1rem .25rem;border:1px solid var(--do-ink);background:var(--do-black);color:var(--do-ink);
    font:700 .7rem/1.25 var(--font-body);white-space:nowrap}
`;

/** Included in the page's existing script; the caller supplies currently active source IDs. */
export const SPEAKER_SCRIPT = `
const speakingMarkers = ${JSON.stringify(SPEAKERS.map(({ id }) => id))}.map((id) => [id, document.getElementById("voice-speaking-" + id)]);
const setSpeaking = (activeIds) => {
  const active = new Set(activeIds);
  for (const [id, marker] of speakingMarkers) {
    if (marker) marker.hidden = !active.has(id);
  }
};
`;
