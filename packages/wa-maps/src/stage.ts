/**
 * A stage: whoever stands in an area named STAGE_AREA is heard all over the area named
 * STAGE_CROWD_AREA, by voice and by text. Both areas can be drawn in the map file, on
 * the Maps page or in the game's map editor; a room needs only the two shared variables.
 *
 * The room script (client/chat-panel-script.ts) says who is up there, the game client
 * turns their voice up (rpgjs/src/shared/stage.ts), and the
 * chat panel and staff's screen read the same (packages/api/src/chat/rp-stage.ts). The
 * names must agree: test/stage.test.ts.
 */
export const STAGE_AREA = "stage";
export const STAGE_CROWD_AREA = "stage-crowd";
/**
 * Who may speak. Staff write it: "" for anybody, or who they called up and since when,
 * { at, called: [{ uuid, name }] }.
 */
export const STAGE_RULES_VARIABLE = "stageRules";
/** Who is up there: { [player uuid]: the game's id for them in this room }. */
export const STAGE_LIVE_VARIABLE = "stageLive";
/** A limit nobody lifted goes by itself. */
export const STAGE_LIMIT_MS = 3 * 60 * 60_000;
/** Time to walk off again before everybody hears you. */
export const STAGE_STEP_UP_MS = 3000;
