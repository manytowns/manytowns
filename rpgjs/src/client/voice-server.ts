/**
 * One line to the voice server (LiveKit) instead of a call to everybody near. Who may hear me is
 * said here and kept to by the server, so nobody listens in from the other end of the room.
 */
import type { RemoteParticipant, RemoteTrackPublication, Room } from "livekit-client";
import type { VoicePass } from "../server/voice-server";

/** So long nobody is called directly, so that no call is made only to be dropped again. */
const COMING_MS = 5000;
const AGAIN_MS = 15_000;
const TRIES = 20;

interface Heard {
  /** A voice or camera came in. */
  came(id: string, track: MediaStreamTrack): void;
  /** Their camera went off. */
  dark(id: string): void;
}

/** `isOnlyWay` is for a world without direct calls: it never stops trying. */
export function voiceServer(pass: VoicePass | undefined, heard: Heard, isOnlyWay = false) {
  const startedAt = Date.now();
  let room: Room | undefined;
  let livekit: typeof import("livekit-client") | undefined;
  let isUp = false;
  /** It dropped, and the library is trying to get it back by itself, which can take a minute. */
  let brokenAt: number | undefined;
  let hasFailed = !pass;
  let isOver = false;
  let near = "";
  const wanted = new Set<string>();
  const mine: { voice?: MediaStreamTrack; film?: MediaStreamTrack } = {};
  const sent: { voice?: MediaStreamTrack; film?: MediaStreamTrack } = {};

  const ask = (person: RemoteParticipant) => {
    for (const track of person.trackPublications.values()) {
      (track as RemoteTrackPublication).setSubscribed(wanted.has(person.identity));
    }
  };

  /** One after the other: turned on and off quickly, the last word counts. */
  let sending = Promise.resolve();
  const send = () =>
    (sending = sending
      .then(async () => {
        const { Track } = livekit!;
        for (const [kind, source] of [
          ["voice", Track.Source.Microphone],
          ["film", Track.Source.Camera],
        ] as const) {
          if (!isUp || !room || sent[kind] === mine[kind]) continue;
          const [before, next] = [sent[kind], mine[kind]];
          sent[kind] = undefined;
          if (before) await room.localParticipant.unpublishTrack(before, false);
          if (!next) continue;
          await room.localParticipant.publishTrack(next, { source });
          sent[kind] = next;
        }
      })
      .catch((error: unknown) => console.warn("The voice server didn't take it.", error)));

  function allow(): void {
    room?.localParticipant.setTrackSubscriptionPermissions(
      false,
      [...wanted].map((participantIdentity) => ({ participantIdentity, allowAll: true })),
    );
  }

  async function connect({ url, token }: VoicePass): Promise<void> {
    livekit = await import("livekit-client");
    if (isOver) return;
    const { DisconnectReason, Room, RoomEvent, Track } = livekit;
    room = new Room({ stopLocalTrackOnUnpublish: false });
    room
      .on(RoomEvent.TrackPublished, (_track, person) => ask(person))
      .on(RoomEvent.TrackSubscribed, (track, _publication, person) =>
        heard.came(person.identity, track.mediaStreamTrack),
      )
      .on(RoomEvent.TrackUnsubscribed, (track, _publication, person) => {
        if (track.kind === Track.Kind.Video) heard.dark(person.identity);
      })
      .on(RoomEvent.SignalReconnecting, () => (brokenAt ??= Date.now()))
      .on(RoomEvent.Reconnecting, () => (brokenAt ??= Date.now()))
      .on(RoomEvent.Reconnected, () => (brokenAt = undefined))
      .on(RoomEvent.Disconnected, (reason) => {
        brokenAt = undefined;
        // The same person came in again, in another tab: that one has the line now.
        const isLost = isUp && !isOver && reason !== DisconnectReason.DUPLICATE_IDENTITY;
        isUp = false;
        sent.voice = sent.film = undefined;
        if (isLost) void join();
      });
    let tries = 0;
    const join = async () => {
      try {
        await room!.connect(url, token, { autoSubscribe: false });
        if (isOver) return void room!.disconnect(false);
        // Before anything is sent: left unsaid, everybody in the room may listen.
        allow();
        isUp = true;
        tries = 0;
        for (const person of room!.remoteParticipants.values()) ask(person);
        void send();
      } catch (error) {
        if (isOver) return;
        hasFailed = true;
        if (!tries) console.warn("No line to the voice server.", error);
        if (++tries < TRIES || isOnlyWay) setTimeout(() => void join(), AGAIN_MS);
      }
    };
    await join();
  }
  if (pass) void connect(pass).catch(() => (hasFailed = true));
  const isComing = () => !isUp && !hasFailed && Date.now() - startedAt < COMING_MS;

  return {
    /** Whether to hold on with direct calls. */
    isComing,
    isDown: () => (isUp ? !!brokenAt && Date.now() - brokenAt > COMING_MS : !isComing()),
    isUp: () => isUp && !brokenAt,
    /** Both of two people see each other there, or neither does, so they agree which way to talk. */
    has: (id: string) => isUp && !!room?.remoteParticipants.has(id),
    /** Who may hear me, and whom I listen to. */
    near(ids: string[]): void {
      const now = ids.toSorted().join();
      if (now === near) return;
      near = now;
      wanted.clear();
      for (const id of ids) wanted.add(id);
      if (!isUp) return;
      allow();
      for (const person of room!.remoteParticipants.values()) ask(person);
    },
    /** They went to another room, which has a line of its own. */
    leave(): void {
      isOver = true;
      isUp = false;
      // Their microphone goes along, so it stays on.
      void room?.disconnect(false);
    },
    speak(track: MediaStreamTrack | undefined): void {
      mine.voice = track;
      if (isUp) void send();
    },
    film(track: MediaStreamTrack | undefined): void {
      mine.film = track;
      if (isUp) void send();
    },
  };
}
