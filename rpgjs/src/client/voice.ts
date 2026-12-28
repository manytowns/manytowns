/**
 * Voices by distance, and the cameras of who turned theirs on. They come by the voice server
 * (voice-server.ts). Where there is none, browsers call each other directly (WebRTC), and the game
 * server only passes on the notes that set a call up. A host can turn direct calls off. How loud
 * somebody is, from which side and past which walls is the live game's own arithmetic.
 */
import {
  CLEAR_CUTOFF_HZ,
  computePan,
  hear,
  hearingRange,
  type MuffledMix,
  readVoiceLevel,
  shareArea,
  SILENCE,
  type SpatialArea,
  VOICE_VARIABLE,
  voiceRange,
} from "../shared/spatial-audio";
import type { VoicePass } from "../server/voice-server";
import type { Point } from "../world/room";
import { microphoneAsked } from "./devices";
import type { Hearing } from "./hearing";
import { sound, type SoundPlace, soundPlace } from "./sound";
import { voiceServer } from "./voice-server";

export const NORMAL = { nearRadius: 96, farRadius: 384 };
/** A call opens where a shout could be heard and ends a little further out, so it doesn't flap. */
const IN_REACH = hearingRange(NORMAL.farRadius);
const HANG_UP = IN_REACH + 128;
const EVERY_MS = 100;
const SETTLE_S = 0.035;
const TALKING = 0.02;
const TOO_LONG_MS = 8000;
/** Nobody answers while they are still arriving, or have blocked us. Then we ring again. */
const NO_ANSWER_MS = 3000;

export interface Speaker extends Point {
  id: string;
  uuid: string;
  /** What they show of themselves; how loud they speak is part of it. */
  state: Record<string, unknown>;
}
interface Call {
  /** The call to their browser, or nothing when they come by the voice server. */
  peer?: RTCPeerConnection;
  voice?: RTCRtpSender;
  film?: RTCRtpSender;
  /** What their camera sends, and whether it is on: a line without one shows its last picture. */
  video?: MediaStreamTrack;
  isFilming?: boolean;
  place: SoundPlace;
  heard: AnalyserNode;
  from?: MediaStreamAudioSourceNode;
  /** Chromium gives silence unless some element plays the voice too. */
  pull?: HTMLAudioElement;
  waiting: RTCIceCandidateInit[];
  startedAt: number;
}
interface Room {
  /** From the stage to this listener, or nothing when they aren't up there or out of its reach. */
  fromStage(listener: Point, speaker: Speaker): MuffledMix | undefined;
  me(): Speaker | undefined;
  others(): Speaker[];
  hearing: Hearing;
  /** Where everybody hears everybody, such as round a fight. */
  together(): SpatialArea | undefined;
  /** Whether browsers may call each other directly here. */
  mayCall(): boolean;
  /** Without direct calls: the voice server stopped or started answering. */
  lost(isLost: boolean, isInUse: boolean): void;
  iceServers(): RTCIceServer[];
  isBlocked(uuid: string): boolean;
  send(to: string, data: unknown): void;
  talking(id: string, isTalking: boolean): void;
  /** Their camera, or nothing when it is off or they are out of earshot. */
  show(id: string, video: MediaStreamTrack | undefined): void;
}

function levelOf(node: AnalyserNode): number {
  const wave = new Float32Array(node.fftSize);
  node.getFloatTimeDomainData(wave);
  return Math.sqrt(wave.reduce((sum, value) => sum + value * value, 0) / wave.length);
}

export function voices(room: Room) {
  const calls = new Map<string, Call>();
  const heard = {
    came(id: string, track: MediaStreamTrack) {
      const call = calls.get(id);
      if (!call || call.peer) return;
      if (track.kind === "video") call.isFilming = true;
      listen(call, track);
    },
    dark(id: string) {
      const call = calls.get(id);
      if (call && !call.peer) call.isFilming = false;
    },
  };
  let server = voiceServer(undefined, heard);
  let mic: MediaStreamTrack | undefined;
  let camera: MediaStreamTrack | undefined;
  let isLost = false;
  let mine: { from: MediaStreamAudioSourceNode; level: AnalyserNode } | undefined;

  function mixOf(me: Point, other: Speaker): MuffledMix {
    const level = readVoiceLevel(other.state[VOICE_VARIABLE]);
    const area = room.together();
    if (area && level !== "whisper" && shareArea(area, me, other)) {
      return { gain: 1, pan: computePan(me, other), cutoff: CLEAR_CUTOFF_HZ };
    }
    const staged = room.fromStage(me, other) ?? SILENCE;
    const range = voiceRange(level, NORMAL);
    if (Math.hypot(other.x - me.x, other.y - me.y) >= range.farRadius) return staged;
    const spoken = hear(me, other, room.hearing.wayFrom(me, other), { baseVolume: 1, ...range });
    return spoken.gain >= staged.gain ? spoken : staged;
  }

  function hangUp(id: string): void {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    call.peer?.close();
    if (call.pull) call.pull.srcObject = null;
    call.from?.disconnect();
    call.place.remove();
    call.heard.disconnect();
    room.talking(id, false);
    room.show(id, undefined);
  }

  function hearFrom(id: string): Call {
    hangUp(id);
    const place = soundPlace();
    const heard = new AnalyserNode(sound);
    place.side.connect(heard);
    const call: Call = { place, heard, waiting: [], startedAt: Date.now() };
    calls.set(id, call);
    return call;
  }

  function listen(call: Call, track: MediaStreamTrack): void {
    if (track.kind === "video") {
      call.video = track;
      return;
    }
    const stream = new MediaStream([track]);
    call.pull = new Audio();
    call.pull.muted = true;
    call.pull.srcObject = stream;
    void call.pull.play().catch(() => {});
    call.from?.disconnect();
    call.from = sound.createMediaStreamSource(stream);
    call.from.connect(call.place.input);
  }

  function open(id: string, isAnswer = false): Call & { peer: RTCPeerConnection } {
    const peer = new RTCPeerConnection({ iceServers: room.iceServers() });
    // One line both ways from the start, so that turning the microphone on needs no new call.
    const voice = isAnswer
      ? undefined
      : peer.addTransceiver("audio", { direction: "sendrecv" }).sender;
    void voice?.replaceTrack(mic ?? null);
    const film = isAnswer
      ? undefined
      : peer.addTransceiver("video", { direction: "sendrecv" }).sender;
    void film?.replaceTrack(camera ?? null);
    const call = Object.assign(hearFrom(id), { peer, voice, film });
    peer.onicecandidate = ({ candidate }) => {
      if (candidate) room.send(id, { candidate });
    };
    peer.ontrack = ({ track }) => listen(call, track);
    return call;
  }

  async function ring(id: string): Promise<void> {
    const { peer } = open(id);
    await peer.setLocalDescription();
    room.send(id, { description: peer.localDescription, isFilming: !!camera });
  }

  function look(): void {
    lookForServer();
    const me = room.me();
    if (me) room.show(me.id, camera);
    if (mine && me) room.talking(me.id, !!mic && levelOf(mine.level) > TALKING);
    const near = new Map<string, { other: Speaker; distance: number }>();
    if (me) {
      for (const other of room.others()) {
        if (room.isBlocked(other.uuid)) continue;
        // Both have to agree that there is a call, whoever of the two is up there.
        const isStaged = room.fromStage(me, other) || room.fromStage(other, me);
        const area = room.together();
        const isAnywhere = isStaged || (area && shareArea(area, me, other));
        const distance = isAnywhere ? 0 : Math.hypot(other.x - me.x, other.y - me.y);
        near.set(other.id, { other, distance });
      }
    }
    for (const [id, call] of calls) {
      const one = near.get(id);
      const isUnanswered = call.peer?.signalingState === "have-local-offer";
      const isStuck =
        !!call.peer &&
        call.peer.connectionState !== "connected" &&
        Date.now() - call.startedAt > (isUnanswered ? NO_ANSWER_MS : TOO_LONG_MS);
      const isElsewhere = !call.peer !== server.has(id);
      if (!me || !one || one.distance > HANG_UP || isStuck || isElsewhere) {
        hangUp(id);
        continue;
      }
      const mix = mixOf(me, one.other);
      call.place.set(mix, SETTLE_S);
      room.show(id, call.isFilming && mix.gain > 0 ? call.video : undefined);
      room.talking(id, levelOf(call.heard) > TALKING);
    }
    for (const [id, { distance }] of near) {
      if (distance > IN_REACH || calls.has(id)) continue;
      if (server.has(id)) hearFrom(id);
      // One of the two rings, or both would at once.
      else if (room.mayCall() && me!.id < id && !server.isComing()) void ring(id).catch(failed);
    }
    server.near([...calls].flatMap(([id, { peer }]) => (peer ? [] : [id])));
  }
  setInterval(look, EVERY_MS);
  /** While it is still coming, such as in the next room, what we last knew holds. */
  function lookForServer(): void {
    if (room.mayCall() || !(isLost ? server.isUp() : server.isDown())) return;
    isLost = !isLost;
    room.lost(isLost, !!mic || !!camera);
  }
  /** Somebody who walks off in the middle of setting up a call is no fault. */
  const failed = (error: Error) => {
    if (error.name !== "InvalidStateError") console.error(error);
  };

  async function take(from: string, data: any): Promise<void> {
    if (!room.mayCall()) return;
    const other = room.others().find(({ id }) => id === from);
    if (!other || room.isBlocked(other.uuid)) return;
    if (data?.description?.type === "offer") {
      const call = open(from, true);
      call.isFilming = data.isFilming === true;
      await call.peer.setRemoteDescription(data.description);
      // The lines that came with the offer are the ones to speak and film on.
      for (const line of call.peer.getTransceivers()) {
        const isVoice = line.receiver.track.kind === "audio";
        line.direction = "sendrecv";
        call[isVoice ? "voice" : "film"] = line.sender;
        await line.sender.replaceTrack((isVoice ? mic : camera) ?? null);
      }
      await call.peer.setLocalDescription();
      room.send(from, { description: call.peer.localDescription, isFilming: !!camera });
      return catchUp(call);
    }
    const call = calls.get(from);
    if (!call?.peer) return;
    if (typeof data?.isFilming === "boolean") call.isFilming = data.isFilming;
    if (data?.description) {
      if (call.peer.signalingState !== "have-local-offer") return;
      await call.peer.setRemoteDescription(data.description);
      return catchUp(call);
    }
    if (!data?.candidate) return;
    if (call.peer.remoteDescription) await call.peer.addIceCandidate(data.candidate);
    else call.waiting.push(data.candidate);
  }
  async function catchUp({ peer, waiting }: Call): Promise<void> {
    for (const candidate of waiting.splice(0)) await peer?.addIceCandidate(candidate);
  }

  async function speak(on: boolean): Promise<void> {
    mic?.stop();
    mine?.from.disconnect();
    mic = mine = undefined;
    if (on) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...microphoneAsked(),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mic = stream.getAudioTracks()[0]!;
      const from = sound.createMediaStreamSource(stream);
      const level = new AnalyserNode(sound);
      from.connect(level);
      mine = { from, level };
    }
    const me = room.me();
    if (me) room.talking(me.id, false);
    server.speak(mic);
    await Promise.all([...calls.values()].map(({ voice }) => voice?.replaceTrack(mic ?? null)));
  }

  /** Sends what the camera sees to whoever is near, or nothing any more. */
  async function film(video: MediaStreamTrack | undefined): Promise<void> {
    camera = video;
    server.film(camera);
    await Promise.all(
      [...calls].map(async ([id, { peer, film }]) => {
        if (!peer) return;
        await film?.replaceTrack(camera ?? null);
        room.send(id, { isFilming: !!camera });
      }),
    );
  }

  return {
    /** Each room has a line of its own to the voice server. */
    enter(pass: VoicePass | undefined): void {
      for (const id of [...calls.keys()]) hangUp(id);
      server.leave();
      server = voiceServer(pass, heard, !room.mayCall());
      server.speak(mic);
      server.film(camera);
    },
    speak,
    film,
    isLost: () => isLost,
    take: (from: string, data: unknown) => void take(from, data).catch(failed),
    /** For trying it out: how everybody comes in. */
    levels: () =>
      [...calls].map(([id, { peer, place, heard }]) => ({
        id,
        state: peer?.connectionState ?? "server",
        gain: +place.input.gain.value.toFixed(3),
        pan: +place.side.pan.value.toFixed(2),
        level: +levelOf(heard).toFixed(4),
      })),
  };
}
