import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SUMMON_STATION_SCENARIO_KEY } from "../../../../spatial-bot/src/scenario-keys.ts";
import type { ApiConfig } from "../../config.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import { type NpcScenarioAdminService, type OfferedScenario } from "./npc-scenarios.ts";
import { fetchRoomRender, type RoomRender } from "./buildings-studio-data.ts";
import { renderNpcRuntimesPage } from "./npc-runtimes-page.ts";
import {
  renderNpcRuntimeDetailPage,
  type NpcRuntimeMoveFormValues,
} from "./npc-runtime-detail-page.ts";
import { renderNpcSummonPage, type NpcSummonFormValues } from "./npc-summon-page.ts";
import { parseNpcScheduleForm, type NpcScheduleFormValues } from "./npc-schedule-form.ts";
import { formValue, type FormField } from "./registry.ts";
import {
  NPC_POSSESSION_MAX_DURATION_MINUTES,
  NPC_POSSESSION_REASON_MAX_LENGTH,
  NPC_RUNTIME_ADMIN_BASE_PATH,
  npcRuntimeKeyForDisplayName,
  type NpcRuntimeAdminService,
  type NpcRuntimeCadenceFormValues,
  type NpcRuntimeCadenceInput,
  type NpcRuntimeCreateInput,
  type NpcRuntimeFormValues,
  type NpcRuntimeReleaseResult,
  type NpcRuntimeMoveResult,
  type NpcRuntimeRetireResult,
  normalizeNpcRuntimeRoomPath,
  type NpcRuntimeSummary,
  type NpcRuntimeTakeResult,
  type NpcStationFacing,
} from "./npc-runtimes.ts";

const NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH = 80;
const NPC_RUNTIME_KEY_MAX_LENGTH = 100;
const NPC_RUNTIME_ROOM_PATH_MAX_LENGTH = 2_000;
const POSTGRES_INTEGER_MAX = 2_147_483_647;
const NONNEGATIVE_DECIMAL_INTEGER = /^[0-9]+$/u;
const STATION_FACINGS: readonly string[] = ["north", "south", "east", "west"];
const IDENTITY_UNAVAILABLE_REASON =
  "NPC identity provisioning is unavailable because Authentik administration is not configured.";

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

interface NpcRuntimeParams {
  key: string;
}

interface NpcRuntimeCreateForm {
  displayName?: FormField;
  roomPath?: FormField;
  scenarioKey?: FormField;
  lifecycle?: FormField;
  scheduleKind?: FormField;
  startsAt?: FormField;
  endsAt?: FormField;
  startTime?: FormField;
  endTime?: FormField;
  requireAudience?: FormField;
  speechGapSeconds?: FormField;
  startOffsetSeconds?: FormField;
}

interface NpcRuntimeSummonForm {
  runtimeKey?: FormField;
  stationX?: FormField;
  stationY?: FormField;
  stationFacing?: FormField;
  durationMinutes?: FormField;
}

export type NpcRuntimeSummonParseResult =
  | {
      ok: true;
      summon: {
        runtimeKey: string;
        stationX: number;
        stationY: number;
        stationFacing: NpcStationFacing;
        durationMinutes: number;
      };
    }
  | { ok: false; error: string };

export function normalizeNpcRuntimeSummonForm(body: NpcRuntimeSummonForm): NpcSummonFormValues {
  return {
    runtimeKey: formValue(body.runtimeKey)?.trim() ?? "",
    stationX: formValue(body.stationX)?.trim() ?? "",
    stationY: formValue(body.stationY)?.trim() ?? "",
    stationFacing: formValue(body.stationFacing)?.trim() ?? "",
    durationMinutes: formValue(body.durationMinutes)?.trim() ?? "",
  };
}

export function parseNpcRuntimeSummonForm(
  values: NpcSummonFormValues,
): NpcRuntimeSummonParseResult {
  if (!values.runtimeKey || values.runtimeKey.length > NPC_RUNTIME_KEY_MAX_LENGTH) {
    return { ok: false, error: "Choose an NPC runtime." };
  }
  if (
    !NONNEGATIVE_DECIMAL_INTEGER.test(values.stationX) ||
    !NONNEGATIVE_DECIMAL_INTEGER.test(values.stationY)
  ) {
    return { ok: false, error: "Choose a whole-number station tile on the room map." };
  }
  const stationX = Number(values.stationX);
  const stationY = Number(values.stationY);
  if (
    !Number.isSafeInteger(stationX) ||
    !Number.isSafeInteger(stationY) ||
    stationX > POSTGRES_INTEGER_MAX ||
    stationY > POSTGRES_INTEGER_MAX
  ) {
    return { ok: false, error: "Station coordinates are outside the supported range." };
  }
  if (!STATION_FACINGS.includes(values.stationFacing)) {
    return { ok: false, error: "Facing must be north, south, east, or west." };
  }
  if (!NONNEGATIVE_DECIMAL_INTEGER.test(values.durationMinutes)) {
    return { ok: false, error: "Duration must be a whole number of minutes from 1 through 1440." };
  }
  const durationMinutes = Number(values.durationMinutes);
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
    return { ok: false, error: "Duration must be a whole number of minutes from 1 through 1440." };
  }
  return {
    ok: true,
    summon: {
      runtimeKey: values.runtimeKey,
      stationX,
      stationY,
      stationFacing: values.stationFacing as NpcStationFacing,
      durationMinutes,
    },
  };
}

export function summonApproachTile(
  stationX: number,
  stationY: number,
  facing: NpcStationFacing,
): { x: number; y: number } {
  if (facing === "north") return { x: stationX, y: stationY + 1 };
  if (facing === "south") return { x: stationX, y: stationY - 1 };
  if (facing === "east") return { x: stationX - 1, y: stationY };
  return { x: stationX + 1, y: stationY };
}

function stationFitsRoom(
  room: Pick<RoomRender, "cols" | "rows">,
  stationX: number,
  stationY: number,
  facing: NpcStationFacing,
): boolean {
  const approach = summonApproachTile(stationX, stationY, facing);
  return [{ x: stationX, y: stationY }, approach].every(
    ({ x, y }) => x >= 0 && y >= 0 && x < room.cols && y < room.rows,
  );
}

type NpcRuntimeScheduleForm = Pick<
  NpcRuntimeCreateForm,
  "scheduleKind" | "startsAt" | "endsAt" | "startTime" | "endTime"
>;

type NpcRuntimeCadenceForm = Pick<
  NpcRuntimeCreateForm,
  "requireAudience" | "speechGapSeconds" | "startOffsetSeconds"
>;

export type NpcRuntimeCadenceParseResult =
  { ok: true; cadence: NpcRuntimeCadenceInput } | { ok: false; error: string };

export function normalizeNpcRuntimeScheduleForm(
  body: NpcRuntimeScheduleForm,
): NpcScheduleFormValues {
  return {
    scheduleKind: formValue(body.scheduleKind)?.trim() ?? "",
    startsAt: formValue(body.startsAt)?.trim() ?? "",
    endsAt: formValue(body.endsAt)?.trim() ?? "",
    startTime: formValue(body.startTime)?.trim() ?? "",
    endTime: formValue(body.endTime)?.trim() ?? "",
  };
}

export function normalizeNpcRuntimeCadenceForm(
  body: NpcRuntimeCadenceForm,
): NpcRuntimeCadenceFormValues {
  return {
    requireAudience: formValue(body.requireAudience)?.trim() ?? "",
    speechGapSeconds: formValue(body.speechGapSeconds)?.trim() ?? "",
    startOffsetSeconds: formValue(body.startOffsetSeconds)?.trim() ?? "",
  };
}

function parseNullableSeconds(label: string, value: string): number | null | string {
  if (value === "") return null;
  if (!NONNEGATIVE_DECIMAL_INTEGER.test(value)) {
    return `${label} must be blank or a whole number of seconds from 0 through ${POSTGRES_INTEGER_MAX}.`;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= POSTGRES_INTEGER_MAX
    ? parsed
    : `${label} must be blank or a whole number of seconds from 0 through ${POSTGRES_INTEGER_MAX}.`;
}

export function parseNpcRuntimeCadenceForm(
  values: NpcRuntimeCadenceFormValues,
): NpcRuntimeCadenceParseResult {
  if (values.requireAudience !== "true" && values.requireAudience !== "false") {
    return { ok: false, error: "Require audience must be true or false." };
  }
  const speechGapSeconds = parseNullableSeconds("Speech gap", values.speechGapSeconds);
  if (typeof speechGapSeconds === "string") return { ok: false, error: speechGapSeconds };
  const startOffsetSeconds = parseNullableSeconds("Start offset", values.startOffsetSeconds);
  if (typeof startOffsetSeconds === "string") return { ok: false, error: startOffsetSeconds };
  return {
    ok: true,
    cadence: {
      requireAudience: values.requireAudience === "true",
      speechGapSeconds,
      startOffsetSeconds,
    },
  };
}

export function normalizeNpcRuntimeCreateForm(body: NpcRuntimeCreateForm): NpcRuntimeFormValues {
  return {
    displayName: formValue(body.displayName)?.trim() ?? "",
    roomPath: formValue(body.roomPath)?.trim() ?? "",
    scenarioKey: formValue(body.scenarioKey)?.trim() ?? "",
    ...normalizeNpcRuntimeScheduleForm(body),
    ...normalizeNpcRuntimeCadenceForm(body),
  };
}

function invalidCreateForm(values: NpcRuntimeFormValues): string | null {
  if (!values.displayName) return "Display name is required.";
  if (values.displayName.length > NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH) {
    return `Display name must be at most ${NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH} characters.`;
  }
  if (!npcRuntimeKeyForDisplayName(values.displayName)) {
    return "Display name must include at least one letter or number usable in an NPC identity.";
  }
  if (!values.roomPath) return "Room path is required.";
  if (values.roomPath.length > NPC_RUNTIME_ROOM_PATH_MAX_LENGTH) {
    return `Room path must be at most ${NPC_RUNTIME_ROOM_PATH_MAX_LENGTH} characters.`;
  }
  if (normalizeNpcRuntimeRoomPath(values.roomPath) === null) {
    // A typo'd path used to create cleanly and surface pages later as launch
    // failures disconnected from the mistake; refuse it while the form is
    // still on screen instead.
    return "Room path must be a maps/*.wam or built/*.wam path (optionally prefixed /~/).";
  }
  // Scenario bindings are validated against the OFFERED list (the
  // enabled authored scenarios) in the route, where the list can be awaited.
  return null;
}

interface NpcRuntimePossessionForm {
  durationMinutes?: string | string[];
  reason?: string | string[];
}

interface NpcRuntimeRetireForm {
  confirm?: FormField;
}

interface NpcRuntimeMoveForm {
  displayName?: string | string[];
  roomPath?: string | string[];
  scenarioKey?: string | string[];
  reason?: string | string[];
}

interface NpcRuntimePossessionReleaseForm {
  force?: string | string[];
  confirm?: string | string[];
}

/** Returns the parsed lease, or the one sentence explaining what to fix. */
export function parseNpcPossessionForm(
  body: NpcRuntimePossessionForm,
): { durationMinutes: number; reason: string } | string {
  const rawDuration = formValue(body.durationMinutes)?.trim() ?? "";
  const reason = formValue(body.reason)?.trim() ?? "";
  if (!NONNEGATIVE_DECIMAL_INTEGER.test(rawDuration)) {
    return "Enter the possession length in whole minutes.";
  }
  const durationMinutes = Number(rawDuration);
  if (durationMinutes < 1 || durationMinutes > NPC_POSSESSION_MAX_DURATION_MINUTES) {
    return `Possession length must be between 1 and ${NPC_POSSESSION_MAX_DURATION_MINUTES} minutes.`;
  }
  // Possession is someone speaking as a character in front of players, so the
  // record of why is not optional.
  if (!reason) return "A possession reason is required.";
  if (reason.length > NPC_POSSESSION_REASON_MAX_LENGTH) {
    return `Keep the possession reason under ${NPC_POSSESSION_REASON_MAX_LENGTH} characters.`;
  }
  return { durationMinutes, reason };
}

interface RouteRefusal {
  status: number;
  title: string;
  detail: string;
}

const NPC_TAKE_REFUSALS: Record<
  Exclude<NpcRuntimeTakeResult["kind"], "ready" | "pending-vacate">,
  RouteRefusal
> = {
  "not-found": { status: 404, title: "NPC not found", detail: "No NPC has that key." },
  "already-possessed": {
    status: 409,
    title: "Stage already taken",
    detail: "Another director holds this NPC. Wait for their lease to end or ask them to release.",
  },
  "not-npc": {
    status: 409,
    title: "Not a managed NPC",
    detail:
      "This account is not a managed NPC identity, so it cannot be possessed. Nothing changed.",
  },
  forbidden: {
    status: 403,
    title: "GM only",
    detail: "Only GMs can direct NPCs. Nothing changed.",
  },
  invalid: {
    status: 400,
    title: "Cannot take the stage",
    detail: "The possession length or reason was rejected. Nothing changed.",
  },
  "identity-unavailable": {
    status: 503,
    title: "Identity service unavailable",
    detail:
      "Authentik could not confirm this NPC's identity, so the stage was not taken. Nothing changed.",
  },
  "npc-marker-missing": {
    status: 409,
    title: "NPC marker missing",
    detail:
      "This identity is not marked as a managed NPC in Authentik, so it cannot be possessed. Nothing changed.",
  },
};

const NPC_MOVE_REFUSALS: Record<Exclude<NpcRuntimeMoveResult["kind"], "moved">, RouteRefusal> = {
  "not-found": { status: 404, title: "NPC not found", detail: "No NPC has that key." },
  forbidden: {
    status: 403,
    title: "GM only",
    detail: "Only GMs can move or rename an NPC. Nothing changed.",
  },
  possessed: {
    status: 409,
    title: "NPC is possessed",
    detail:
      "A director holds this NPC's stage. Moving the ground out from under them mid-scene is " +
      "never right — have the stage released first. Nothing changed.",
  },
  summoned: {
    status: 409,
    title: "NPC is standing a summon",
    detail: "A posting is actively applying. Dismiss the summon first. Nothing changed.",
  },
  "not-stopped": {
    status: 409,
    title: "NPC is in the world",
    detail:
      "It is not stopped yet, so a move would leave it standing in the old room. " +
      "Take it off duty, wait a few seconds for the stop, then move it. Nothing changed.",
  },
  "duplicate-display-name": {
    status: 409,
    title: "Display name already in use",
    detail:
      "Another NPC already uses that display name (names are compared case-insensitively, " +
      "the same rule creation enforces). Nothing changed.",
  },
};

const NPC_RETIRE_REFUSALS: Record<
  Exclude<NpcRuntimeRetireResult["kind"], "deleted" | "retired">,
  RouteRefusal
> = {
  "not-found": { status: 404, title: "NPC not found", detail: "No NPC has that key." },
  forbidden: {
    status: 403,
    title: "GM only",
    detail: "Only GMs can retire an NPC. Nothing changed.",
  },
  "confirm-required": {
    status: 400,
    title: "Confirmation required",
    detail: "Type the NPC's key exactly to retire it. Nothing changed.",
  },
  possessed: {
    status: 409,
    title: "NPC is possessed",
    detail:
      "A director is holding this NPC's stage. Release it before retiring, so nobody is speaking as an NPC that is being removed. Nothing changed.",
  },
  "vacate-unconfirmed": {
    status: 409,
    title: "The NPC is still in the room",
    detail:
      "The NPC's seat is still occupied, so it was not retired. Its launch has been superseded and it should leave shortly; try again in a moment.",
  },
  "presence-unavailable": {
    status: 503,
    title: "Cannot confirm the room",
    detail:
      "Room presence could not be observed, so the NPC was not retired. Retiring while it may still be standing somewhere would leave an avatar with no record behind it.",
  },
  "identity-unavailable": {
    status: 503,
    title: "Identity service unavailable",
    detail:
      "Authentik could not confirm this NPC's identity, so nothing was removed. Nothing changed.",
  },
  "identity-deletion-unconfirmed": {
    status: 503,
    title: "Cannot confirm the account was removed",
    detail:
      "Authentik did not confirm the NPC's account was revoked and deleted, so no local records were removed. Deleting them first would strand an account that can still sign in.",
  },
};

const NPC_RELEASE_REFUSALS: Record<
  Exclude<NpcRuntimeReleaseResult, "released" | "released-unproven">,
  RouteRefusal
> = {
  forbidden: {
    status: 403,
    title: "Release not allowed",
    detail: "Only the director holding this NPC or a GM can release it.",
  },
  "not-found": { status: 404, title: "NPC not found", detail: "No NPC has that key." },
  inactive: {
    status: 409,
    title: "Stage already free",
    detail: "No director holds this NPC.",
  },
  // Every refusal below keeps the lease. Saying so plainly is the point: staff
  // must know the stage is still theirs rather than assume it fell back to the bot.
  "vacate-unconfirmed": {
    status: 409,
    title: "The NPC is still in the room",
    detail:
      "The NPC's seat is still occupied, so the stage was not released and remains yours. Leave the room as the NPC, then release again.",
  },
  "presence-unavailable": {
    status: 503,
    title: "Cannot confirm the room",
    detail:
      "Room presence could not be observed, so the stage was not released and remains yours. Try again shortly; a GM can force the release if this persists.",
  },
  "session-revocation-unconfirmed": {
    status: 503,
    title: "Cannot confirm sign-out",
    detail:
      "Authentik could not confirm the NPC's sessions were revoked, so the stage was not released and remains yours. Try again shortly.",
  },
};

export function managerActor(request: FastifyRequest): { id: string; isGm: boolean } {
  const staff = request.staffPlayer;
  if (!staff) {
    throw new Error("NPC runtime routes must be registered inside the authenticated manager scope");
  }
  return staff;
}

export interface NpcRuntimeRouteDependencies {
  now?: () => Date;
  loadRoomRender?: typeof fetchRoomRender;
  /** Absent in unit fixtures: no routine can then be bound. */
  scenarioService?: NpcScenarioAdminService;
}

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerNpcRuntimeRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: NpcRuntimeAdminService,
  dependencies: NpcRuntimeRouteDependencies = {},
): void {
  const now = dependencies.now ?? (() => new Date());
  const loadRoomRender = dependencies.loadRoomRender ?? fetchRoomRender;
  const scenarioService = dependencies.scenarioService;
  /**
   * Everything a binding select may offer, each with the room it belongs to: a
   * routine's waypoints are places in exactly one room.
   */
  const offeredScenarios = async (): Promise<OfferedScenario[]> =>
    (await scenarioService?.listOfferedScenarios()) ?? [];
  /** Null when valid; otherwise the sentence explaining the refusal. */
  const invalidScenarioBinding = (
    offered: readonly OfferedScenario[],
    scenarioKey: string,
    roomPath: string,
  ): string | null => {
    if (scenarioKey === SUMMON_STATION_SCENARIO_KEY) {
      return "Choose a scenario from the offered list.";
    }
    const entry = offered.find((candidate) => candidate.key === scenarioKey);
    if (!entry) return "Choose a scenario from the offered list.";
    const canonical = normalizeNpcRuntimeRoomPath(roomPath);
    if (entry.roomPath !== "" && canonical !== null && entry.roomPath !== `/~/${canonical}`) {
      return (
        `${entry.name} belongs to ${entry.roomPath}; its steps are places in that room. ` +
        "Pick a scenario authored for this room."
      );
    }
    return null;
  };
  const sendPage = async (
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode = 200,
    form?: NpcRuntimeFormValues,
    error?: string,
    unavailableReason?: string,
    // Summoning is one of two board notices. Every other per-runtime outcome
    // lands on that runtime's own page, where the reader is already looking at
    // the thing the notice is about — but a retired NPC has no page left.
    summoning?: string,
    retired?: { displayName: string; retained: boolean },
  ): Promise<FastifyReply> => {
    const staff = managerActor(request);
    const observedAt = now();
    const [runtimes, readiness, rooms] = await Promise.all([
      service.listRuntimes(),
      service.readReadiness(observedAt),
      service.listActiveRooms(),
    ]);
    const createUnavailableReason =
      unavailableReason ??
      (service.identityCreationAvailable ? undefined : IDENTITY_UNAVAILABLE_REASON);
    return noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "NPCs",
          renderNpcRuntimesPage(
            runtimes,
            {
              scenarioKeys: (await offeredScenarios()).map((entry) => entry.key),
              roomPaths: rooms.map(({ path }) => path),
              roomNames: new Map(rooms.map(({ path, name }) => [path, name])),
              canCreate: staff.isGm,
              canEditAppearance: staff.isGm,
              actorPlayerId: staff.id,
              actorIsGm: staff.isGm,
              canPossess: staff.isGm,
              ...(staff.isGm && createUnavailableReason ? { createUnavailableReason } : {}),
              ...(form ? { form } : {}),
              ...(error ? { error } : {}),
              ...(summoning ? { summoning } : {}),
              ...(retired ? { retired } : {}),
              readiness,
            },
            observedAt,
          ),
          { current: "npc-runtimes" },
        ),
      );
  };

  const sendSummonPage = async (
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode = 200,
    form?: NpcSummonFormValues,
    error?: string,
  ): Promise<FastifyReply> => {
    const staff = managerActor(request);
    const candidates = await service.listSummonCandidates();
    return noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Run a scene",
          renderNpcSummonPage(candidates, {
            canPossess: staff.isGm,
            ...(form ? { form } : {}),
            ...(error ? { error } : {}),
          }),
          { current: "npc-runtimes" },
        ),
      );
  };

  const detailPath = (key: string, query = ""): string =>
    `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}/${encodeURIComponent(key)}${query}`;

  /**
   * The detail page reads through listRuntimes rather than a dedicated getter so
   * it sees the same identity-session derivation the board does. That costs one
   * extra Authentik round trip on a staff page nobody loads in a loop.
   */
  const findRuntime = async (key: string) =>
    (await service.listRuntimes()).find((runtime) => runtime.key === key);

  const sendDetail = async (
    request: FastifyRequest,
    reply: FastifyReply,
    key: string,
    statusCode = 200,
    extra: Partial<Parameters<typeof renderNpcRuntimeDetailPage>[1]> = {},
    // Notices that must not outlive the state they describe (a possession
    // claim replayed from history is a lie) get computed WITH the runtime.
    withRuntime?: (
      runtime: NpcRuntimeSummary,
    ) => Partial<Parameters<typeof renderNpcRuntimeDetailPage>[1]>,
  ): Promise<FastifyReply> => {
    const staff = managerActor(request);
    const runtime = await findRuntime(key);
    if (!runtime) {
      return noStore(reply)
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"));
    }
    const rooms = await service.listActiveRooms();
    // Only a routine from the registry has steps to change; the rest is code.
    const routine = await scenarioService?.findScenario(runtime.scenarioKey);
    return noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          runtime.displayName,
          renderNpcRuntimeDetailPage(
            runtime,
            {
              actorPlayerId: staff.id,
              actorIsGm: staff.isGm,
              canEditAppearance: staff.isGm,
              canPossess: staff.isGm,
              canRetire: staff.isGm,
              canEditRoutine: staff.isGm && Boolean(routine),
              roomNames: new Map(rooms.map(({ path, name }) => [path, name])),
              ...(staff.isGm
                ? {
                    roomPaths: rooms.map(({ path }) => path),
                    scenarioKeys: (await offeredScenarios()).map((entry) => entry.key),
                  }
                : {}),
              ...(withRuntime ? withRuntime(runtime) : {}),
              ...extra,
            },
            now(),
          ),
          { current: "npc-runtimes" },
        ),
      );
  };

  app.get<{ Querystring: { summoning?: string; retired?: string; retained?: string } }>(
    NPC_RUNTIME_ADMIN_BASE_PATH,
    async (request, reply) =>
      sendPage(
        request,
        reply,
        200,
        undefined,
        undefined,
        undefined,
        request.query.summoning,
        request.query.retired
          ? { displayName: request.query.retired, retained: request.query.retained === "1" }
          : undefined,
      ),
  );

  // Registered after the static /summon route. find-my-way prefers a static
  // segment over a parametric one, so /npc-runtimes/summon still reaches the
  // summon canvas rather than being read as an NPC key.
  app.get<{
    Params: NpcRuntimeParams;
    Querystring: {
      possessed?: string;
      relaunched?: string;
      pending?: string;
      released?: string;
      dismissed?: string;
      created?: string;
      routineSaved?: string;
      enabled?: string;
      disabled?: string;
      scheduleSaved?: string;
      moved?: string;
      cadenceSaved?: string;
    };
  }>(`${NPC_RUNTIME_ADMIN_BASE_PATH}/:key`, async (request, reply) => {
    const query = request.query;
    const actor = managerActor(request);
    // Possession notices are claims about NOW, so they render only while the
    // state still backs them: a browser Back to "?possessed=1" after release
    // must not tell a GM they hold a stage they gave up. Past-fact notices
    // (saved, rotated, dismissed, relaunched) replay harmlessly.
    return sendDetail(request, reply, request.params.key, 200, {}, (runtime) => ({
      ...(query.possessed && runtime.possessedByPlayerId === actor.id
        ? {
            notice:
              "The stage is yours. The bot has stood down and its seat is confirmed empty. Reload your game tab and you will be standing there as this NPC — you stay signed in as yourself.",
          }
        : {}),
      ...(query.pending && runtime.possessedByPlayerId === actor.id
        ? {
            alert:
              "This NPC is reserved for you, but the seat is not confirmed empty yet. Do not sign in as the NPC until this clears — use Re-check the seat below in a moment.",
          }
        : {}),
      ...(query.released && runtime.possessedByPlayerId === null
        ? {
            notice:
              (runtime.enabled && runtime.summonRestoresEnabled !== true
                ? "Stage released. The bot retakes it within a few seconds. "
                : "Stage released. This NPC is headed off duty" +
                  (runtime.summonRestoresEnabled === true
                    ? " — its summon posting ended while the stage was held — "
                    : " ") +
                  "so the bot will not retake it; put it on duty if it should stand. ") +
              "Reload your game tab to return to your own character — until you do, players may " +
              "see two of this NPC.",
          }
        : {}),
      ...(query.created
        ? {
            notice: runtime.hasAppearance
              ? query.created === "town"
                ? `${runtime.displayName} is on the way, and walks in within a minute while the hours you set allow it. Not happy with the look? Change it below.`
                : `${runtime.displayName} is saved and out of sight. Put them on duty when you want them in town.`
              : "Saved, but they have no look yet and can't come in until they do. " +
                "Press “Change how they look”.",
          }
        : {}),
      ...(query.enabled && runtime.enabled
        ? {
            notice: "On duty. It launches within a few seconds while its schedule is active.",
          }
        : {}),
      ...(query.disabled && !runtime.enabled
        ? { notice: "Off duty. They leave within a few seconds." }
        : {}),
      ...(query.routineSaved
        ? {
            notice: runtime.enabled
              ? "Saved. They start again with the new steps within a few seconds."
              : "Saved. They are off duty, so nobody sees it yet.",
          }
        : {}),
      ...(query.scheduleSaved ? { notice: "Schedule saved." } : {}),
      ...(query.moved
        ? {
            notice:
              "Moved. It relaunches in its new room within a few seconds while on duty and " +
              "its schedule is active.",
          }
        : {}),
      ...(query.cadenceSaved ? { notice: "Cadence saved." } : {}),
      ...(query.dismissed
        ? { notice: "Dismissal requested. The NPC walks back through spawn, then disconnects." }
        : {}),
      ...(query.relaunched === "1"
        ? {
            notice:
              "Failure cleared and the restart budget reset. It relaunches within a few " +
              "seconds while on duty and its schedule is active.",
          }
        : {}),
      ...(query.relaunched === "2"
        ? { notice: "This NPC is no longer in a failed state; nothing needed clearing." }
        : {}),
    }));
  });

  app.post<{ Body: NpcRuntimeCreateForm }>(NPC_RUNTIME_ADMIN_BASE_PATH, async (request, reply) => {
    const staff = managerActor(request);
    if (!staff.isGm) {
      return noStore(reply)
        .code(403)
        .type("text/html")
        .send(managerPageMessage(config, "GM only", "Only GMs can create NPCs.", "npc-runtimes"));
    }

    const values = normalizeNpcRuntimeCreateForm(request.body ?? {});
    const invalid =
      invalidCreateForm(values) ??
      invalidScenarioBinding(await offeredScenarios(), values.scenarioKey, values.roomPath);
    if (invalid) return sendPage(request, reply, 400, values, invalid);
    // An empty schedule kind is a real answer: no schedule, stands whenever on
    // duty. It is also the default, so the plain create form submits as-is.
    const schedule = parseNpcScheduleForm(values.scheduleKind !== "", values);
    if (!schedule.ok) return sendPage(request, reply, 400, values, schedule.error);
    const cadence = parseNpcRuntimeCadenceForm(values);
    if (!cadence.ok) return sendPage(request, reply, 400, values, cadence.error);
    if (!service.identityCreationAvailable) {
      return sendPage(
        request,
        reply,
        503,
        values,
        "NPC identity provisioning is unavailable. Nothing was saved.",
      );
    }

    const input: NpcRuntimeCreateInput = {
      displayName: values.displayName,
      roomPath: values.roomPath,
      scenarioKey: values.scenarioKey,
      scheduleWindow: schedule.scheduleWindow,
      ...cadence.cadence,
    };
    const result = await service.createNpc(input, staff.id);
    if (result.kind === "gm-required") {
      return noStore(reply)
        .code(403)
        .type("text/html")
        .send(
          managerPageMessage(
            config,
            "GM only",
            "Only GMs can create NPCs. Nothing was saved.",
            "npc-runtimes",
          ),
        );
    }
    if (result.kind === "invalid-display-name") {
      return sendPage(
        request,
        reply,
        400,
        values,
        "That display name cannot produce a valid NPC identity. Nothing was saved.",
      );
    }
    if (result.kind === "duplicate-key") {
      return sendPage(
        request,
        reply,
        409,
        values,
        "That display name produces a key that is already registered. Nothing was saved.",
      );
    }
    if (result.kind === "duplicate-display-name") {
      return sendPage(
        request,
        reply,
        409,
        values,
        "That NPC display name is already registered. Nothing was saved.",
      );
    }
    if (result.kind === "identity-conflict") {
      return sendPage(
        request,
        reply,
        409,
        values,
        "That NPC identity conflicts with an existing identity. " +
          "Existing identities are never reused. Nothing was saved.",
      );
    }
    if (result.kind === "identity-unavailable") {
      return sendPage(
        request,
        reply,
        503,
        values,
        "NPC identity provisioning is unavailable. Nothing was saved.",
        IDENTITY_UNAVAILABLE_REASON,
      );
    }
    if (result.kind === "create-failed") {
      return sendPage(
        request,
        reply,
        500,
        values,
        "NPC creation failed, but its rollback was confirmed. Nothing was saved.",
      );
    }
    if (result.kind === "rollback-unconfirmed") {
      return sendPage(
        request,
        reply,
        503,
        values,
        "NPC creation failed and rollback could not be confirmed.",
        "Stop and reconcile the identity before retrying.",
      );
    }
    return (
      noStore(reply)
        .code(303)
        // Land on the NPC itself: every next step of commissioning (dress, place,
        // put on duty) lives on its page, and the created notice names the first.
        .redirect(detailPath(result.key, "?created=1"))
    );
  });

  app.get(`${NPC_RUNTIME_ADMIN_BASE_PATH}/summon`, async (request, reply) => {
    return sendSummonPage(request, reply);
  });

  app.post<{ Body: NpcRuntimeSummonForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/summon`,
    async (request, reply) => {
      const actor = managerActor(request);
      const values = normalizeNpcRuntimeSummonForm(request.body ?? {});
      const parsed = parseNpcRuntimeSummonForm(values);
      if (!parsed.ok) return sendSummonPage(request, reply, 400, values, parsed.error);

      const target = await service.resolveSummonTarget(parsed.summon.runtimeKey);
      if (!target) {
        return sendSummonPage(
          request,
          reply,
          409,
          values,
          "That NPC does not currently resolve to one active registered room.",
        );
      }
      const room = await loadRoomRender(config, target.room.path);
      if (!room) {
        return sendSummonPage(
          request,
          reply,
          503,
          values,
          "The authoritative room layout is unavailable. Nothing was summoned.",
        );
      }
      if (
        !stationFitsRoom(
          room,
          parsed.summon.stationX,
          parsed.summon.stationY,
          parsed.summon.stationFacing,
        )
      ) {
        return sendSummonPage(
          request,
          reply,
          400,
          values,
          "The station and its facing approach tile must both be inside the room.",
        );
      }

      const result = await service.summonNpc({
        key: target.key,
        expectedRuntimeRoomPath: target.runtimeRoomPath,
        expectedRoomId: target.room.id,
        stationX: parsed.summon.stationX,
        stationY: parsed.summon.stationY,
        stationFacing: parsed.summon.stationFacing,
        durationMinutes: parsed.summon.durationMinutes,
        actorPlayerId: actor.id,
      });
      if (result === "not-found") {
        return sendSummonPage(request, reply, 404, values, "That NPC no longer exists.");
      }
      if (result === "invalid") {
        return sendSummonPage(request, reply, 400, values, "The summon request is invalid.");
      }
      if (result === "actor-unavailable") {
        return sendSummonPage(
          request,
          reply,
          403,
          values,
          "Your staff player record is no longer available. Nothing was summoned.",
        );
      }
      if (result === "clock-unavailable") {
        return sendSummonPage(request, reply, 503, values, "The server clock is unavailable.");
      }
      if (result === "forbidden") {
        return sendSummonPage(
          request,
          reply,
          403,
          values,
          "That NPC is already on another staff member's active summon. Only its summoner or a GM can replace it.",
        );
      }
      if (result === "room-unavailable" || result === "room-changed") {
        return sendSummonPage(
          request,
          reply,
          409,
          values,
          "The NPC's registered room changed or became ambiguous. Reload and choose again.",
        );
      }
      if (result === "possessed") {
        return sendSummonPage(
          request,
          reply,
          409,
          values,
          "That NPC is currently possessed. Release the stage before changing its summon.",
        );
      }
      return noStore(reply)
        .code(303)
        .redirect(
          `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}?summoning=${encodeURIComponent(target.key)}`,
        );
    },
  );

  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimePossessionForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/possession`,
    async (request, reply) => {
      const actor = managerActor(request);
      const parsed = parseNpcPossessionForm(request.body ?? {});
      if (typeof parsed === "string") {
        // Re-render the page, not a message dead end: the typed reason is the
        // one free-text field in this flow, and losing it to a validation slip
        // costs the GM the sentence they owe the audit.
        return sendDetail(request, reply, request.params.key, 400, {
          alert: parsed,
          possessionDraft: {
            durationMinutes: formValue(request.body?.durationMinutes)?.trim() ?? "",
            reason: formValue(request.body?.reason)?.trim() ?? "",
          },
        });
      }
      const result = await service.takeStage({
        key: request.params.key,
        actorPlayerId: actor.id,
        // Directing an NPC is a GM act. This is the only gate: possession swaps
        // the presented character, it does not sign anyone in as the NPC, so
        // there is no identity provider decision behind this one.
        actorIsNpcDirector: actor.isGm,
        durationMinutes: parsed.durationMinutes,
        reason: parsed.reason,
      });
      if (result.kind === "ready" || result.kind === "pending-vacate") {
        // Back to the NPC, not the board: a director who just claimed a stage is
        // about to act on this one NPC, and the pending warning is about it.
        return noStore(reply)
          .code(303)
          .redirect(
            detailPath(result.key, result.kind === "ready" ? "?possessed=1" : "?pending=1"),
          );
      }
      const refusal = NPC_TAKE_REFUSALS[result.kind];
      return noStore(reply)
        .code(refusal.status)
        .type("text/html")
        .send(
          managerPageMessage(config, refusal.title, refusal.detail, "npc-runtimes", {
            href: detailPath(request.params.key),
            label: "Back to this NPC",
          }),
        );
    },
  );

  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimePossessionReleaseForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/possession/release`,
    async (request, reply) => {
      const actor = managerActor(request);
      const force = formValue(request.body?.force)?.trim() === "1";
      if (force && formValue(request.body?.confirm)?.trim() !== request.params.key) {
        // Force skips the vacate proof — the one thing possession exists to
        // provide — so it carries the retire idiom's typed confirm, not one
        // click. The escape hatch survives; only its weight changes.
        return noStore(reply)
          .code(400)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Confirmation required",
              "Type the NPC's key exactly to force-release its stage. Nothing changed.",
              "npc-runtimes",
              { href: detailPath(request.params.key), label: "Back to this NPC" },
            ),
          );
      }
      const result = await service.releaseStage({
        key: request.params.key,
        actorPlayerId: actor.id,
        ...(force ? { force: true } : {}),
      });
      if (result === "released" || result === "released-unproven") {
        return noStore(reply).code(303).redirect(detailPath(request.params.key, "?released=1"));
      }
      const refusal = NPC_RELEASE_REFUSALS[result];
      return noStore(reply)
        .code(refusal.status)
        .type("text/html")
        .send(
          managerPageMessage(config, refusal.title, refusal.detail, "npc-runtimes", {
            href: detailPath(request.params.key),
            label: "Back to this NPC",
          }),
        );
    },
  );

  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimeRetireForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/retire`,
    async (request, reply) => {
      const actor = managerActor(request);
      const result = await service.retireNpc({
        key: request.params.key,
        actorPlayerId: actor.id,
        confirm: formValue(request.body?.confirm) ?? "",
      });
      if (result.kind === "deleted" || result.kind === "retired") {
        // Back to the board, not the NPC's page: that page describes a runtime
        // that no longer exists either way.
        return noStore(reply)
          .code(303)
          .redirect(
            `/manager${NPC_RUNTIME_ADMIN_BASE_PATH}?retired=${encodeURIComponent(result.displayName)}` +
              (result.kind === "retired" ? "&retained=1" : ""),
          );
      }
      const refusal = NPC_RETIRE_REFUSALS[result.kind];
      return noStore(reply)
        .code(refusal.status)
        .type("text/html")
        .send(
          managerPageMessage(config, refusal.title, refusal.detail, "npc-runtimes", {
            href: detailPath(request.params.key),
            label: "Back to this NPC",
          }),
        );
    },
  );

  app.post<{ Params: NpcRuntimeParams }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/dismiss`,
    async (request, reply) => {
      const actor = managerActor(request);
      const result = await service.dismissSummon(request.params.key, actor.id, now());
      if (result === "forbidden") {
        return noStore(reply)
          .code(403)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Dismissal not allowed",
              "Only the summoner or a GM can dismiss this NPC.",
              "npc-runtimes",
              {
                href: detailPath(request.params.key),
                label: "Back to this NPC",
              },
            ),
          );
      }
      if (result === "not-found") {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"),
          );
      }
      if (result === "inactive") {
        return noStore(reply)
          .code(409)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Summon already inactive",
              "That summon is no longer active.",
              "npc-runtimes",
              {
                href: detailPath(request.params.key),
                label: "Back to this NPC",
              },
            ),
          );
      }
      if (result === "possessed") {
        return noStore(reply)
          .code(409)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "NPC is possessed",
              "That NPC is currently possessed. Release the stage before dismissing its summon.",
              "npc-runtimes",
              {
                href: detailPath(request.params.key),
                label: "Back to this NPC",
              },
            ),
          );
      }
      return noStore(reply).code(303).redirect(detailPath(request.params.key, "?dismissed=1"));
    },
  );

  const setEnabled = async (
    reply: FastifyReply,
    key: string,
    enabled: boolean,
  ): Promise<FastifyReply> => {
    if (!(await service.setEnabled(key, enabled))) {
      return noStore(reply)
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"));
    }
    return noStore(reply)
      .code(303)
      .redirect(detailPath(key, enabled ? "?enabled=1" : "?disabled=1"));
  };

  app.post<{ Params: NpcRuntimeParams }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/enable`,
    async (request, reply) => setEnabled(reply, request.params.key, true),
  );
  app.post<{ Params: NpcRuntimeParams }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/disable`,
    async (request, reply) => setEnabled(reply, request.params.key, false),
  );
  app.post<{ Params: NpcRuntimeParams }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/clear-failure`,
    async (request, reply) => {
      const outcome = await service.clearFailure(request.params.key);
      if (outcome === "not-found") {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"),
          );
      }
      // "not-failed" is a success from the staffer's chair: the failure they
      // came to clear is already gone, and saying so beats a refusal page.
      return noStore(reply)
        .code(303)
        .redirect(detailPath(request.params.key, `?relaunched=${outcome === "cleared" ? 1 : 2}`));
    },
  );
  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimeMoveForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/move`,
    async (request, reply) => {
      const actor = managerActor(request);
      if (!actor.isGm) {
        return noStore(reply)
          .code(403)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "GM only",
              "Only GMs can move or rename an NPC. Nothing changed.",
              "npc-runtimes",
              { href: detailPath(request.params.key), label: "Back to this NPC" },
            ),
          );
      }
      const form: NpcRuntimeMoveFormValues = {
        displayName: formValue(request.body?.displayName)?.trim() ?? "",
        roomPath: formValue(request.body?.roomPath)?.trim() ?? "",
        scenarioKey: formValue(request.body?.scenarioKey)?.trim() ?? "",
        reason: formValue(request.body?.reason)?.trim() ?? "",
      };
      // A binding the NPC already holds, in the room it already stands, is
      // grandfathered: a rename must not dead-end because the scenario was
      // withdrawn since. Any CHANGE to key or room revalidates in full.
      const current = await findRuntime(request.params.key);
      const bindingUnchanged =
        current !== undefined &&
        form.scenarioKey === current.scenarioKey &&
        normalizeNpcRuntimeRoomPath(form.roomPath) ===
          normalizeNpcRuntimeRoomPath(current.roomPath);
      const invalid = !form.displayName
        ? "Display name is required."
        : form.displayName.length > NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH
          ? `Display name must be at most ${NPC_RUNTIME_DISPLAY_NAME_MAX_LENGTH} characters.`
          : normalizeNpcRuntimeRoomPath(form.roomPath) === null
            ? "Room path must be a maps/*.wam or built/*.wam path (optionally prefixed /~/)."
            : ((bindingUnchanged
                ? null
                : invalidScenarioBinding(
                    await offeredScenarios(),
                    form.scenarioKey,
                    form.roomPath,
                  )) ??
              (!form.reason ? "A reason is required; it is recorded in the audit." : null));
      if (invalid) {
        return sendDetail(request, reply, request.params.key, 400, {
          moveEdit: { form, error: invalid },
        });
      }
      const result = await service.moveNpc({
        key: request.params.key,
        displayName: form.displayName,
        roomPath: form.roomPath,
        scenarioKey: form.scenarioKey,
        reason: form.reason,
        actorPlayerId: actor.id,
      });
      if (result.kind === "moved") {
        return noStore(reply).code(303).redirect(detailPath(request.params.key, "?moved=1"));
      }
      const refusal = NPC_MOVE_REFUSALS[result.kind];
      return noStore(reply)
        .code(refusal.status)
        .type("text/html")
        .send(
          managerPageMessage(config, refusal.title, refusal.detail, "npc-runtimes", {
            href: detailPath(request.params.key),
            label: "Back to this NPC",
          }),
        );
    },
  );

  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimeScheduleForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/schedule`,
    async (request, reply) => {
      const form = normalizeNpcRuntimeScheduleForm(request.body ?? {});
      // Clearing the schedule is a supported edit, not a malformed one: the
      // runtime goes back to standing whenever it is on duty. And because the
      // editor PREFILLS the window fields from the current schedule, choosing
      // "none" necessarily submits leftover text — the kind select is the
      // staffer's whole answer, so the leftovers are dropped, not refused.
      const cleared = form.scheduleKind === "";
      const schedule = parseNpcScheduleForm(
        !cleared,
        cleared ? { ...form, startsAt: "", endsAt: "", startTime: "", endTime: "" } : form,
      );
      if (!schedule.ok) {
        return sendDetail(request, reply, request.params.key, 400, {
          scheduleEdit: { key: request.params.key, form, error: schedule.error },
        });
      }
      if (!(await service.setScheduleWindow(request.params.key, schedule.scheduleWindow))) {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"),
          );
      }
      return noStore(reply).code(303).redirect(detailPath(request.params.key, "?scheduleSaved=1"));
    },
  );
  app.post<{ Params: NpcRuntimeParams; Body: NpcRuntimeCadenceForm }>(
    `${NPC_RUNTIME_ADMIN_BASE_PATH}/:key/cadence`,
    async (request, reply) => {
      const form = normalizeNpcRuntimeCadenceForm(request.body ?? {});
      const cadence = parseNpcRuntimeCadenceForm(form);
      if (!cadence.ok) {
        return sendDetail(request, reply, request.params.key, 400, {
          cadenceEdit: { key: request.params.key, form, error: cadence.error },
        });
      }
      if (!(await service.setCadence(request.params.key, cadence.cadence))) {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(config, "NPC not found", "No NPC has that key.", "npc-runtimes"),
          );
      }
      return noStore(reply).code(303).redirect(detailPath(request.params.key, "?cadenceSaved=1"));
    },
  );
}
