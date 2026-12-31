/**
 * Contract tests for the game Admin API backend + player endpoints, against one
 * throwaway database built from the real migrations. Concern modules under
 * test/api register cases here so this remains the sole host for this DB-backed
 * API contract suite.
 */
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { registerAdminCoreCases } from "./api/admin-core.cases.ts";
import { registerAdminRoomCases } from "./api/admin-room.cases.ts";
import { registerAppearanceRouteCases } from "./api/appearance-routes.cases.ts";
import { registerChatRouteCases } from "./api/chat-routes.cases.ts";
import { registerRoomPropsCases } from "./api/room-props.cases.ts";
import { registerCrossingCases } from "./api/crossing.cases.ts";
import { registerVisitorCases } from "./api/visitors.cases.ts";
import { registerWorldListCases } from "./api/world-lists.cases.ts";
import { registerSettingInquiryCases } from "./api/setting-inquiries.cases.ts";
import { registerHomeCases } from "./api/homes.cases.ts";
import { registerOocChatCases } from "./api/ooc-chat.cases.ts";
import { registerInboxCases } from "./api/inbox.cases.ts";
import { registerPaperCases } from "./api/papers.cases.ts";
import { registerLightCases } from "./api/light.cases.ts";
import { registerWeatherCases } from "./api/weather.cases.ts";
import { registerGameReportCases } from "./api/game-report.cases.ts";
import { registerStageCases } from "./api/stage.cases.ts";
import { registerKioskNewsCases } from "./api/kiosk-news.cases.ts";
import { registerMapMakerCases } from "./api/map-maker.cases.ts";
import { registerMeCases } from "./api/me.cases.ts";
import { registerModuleGatingCases } from "./api/module-gating.cases.ts";
import { registerNpcPossessionCases } from "./api/npc-possession.cases.ts";
import { registerNpcPlayCases } from "./api/npc-play.cases.ts";
import { registerNpcStageCases } from "./api/npc-stage.cases.ts";
import { registerNpcRuntimeCreationCases } from "./api/npc-runtime-creation.cases.ts";
import { registerPlayerArtCases } from "./api/player-art.cases.ts";
import { registerPlayerManagementServiceCases } from "./api/player-management-service.cases.ts";
import { registerPlotAuthoringCases } from "./api/plot-authoring.cases.ts";
import { registerPlotClaimLifecycleCases } from "./api/plot-claim-lifecycle.cases.ts";
import { registerRadioCases } from "./api/radio.cases.ts";
import { registerInteractionPromptCases } from "./api/interaction-prompt.cases.ts";
import { startApiHarness, stopApiHarness } from "./support/api-harness.ts";

beforeAll(() => startApiHarness());
afterAll(stopApiHarness);

afterEach(() => {
  vi.unstubAllGlobals();
});

registerAdminCoreCases();
registerAdminRoomCases();
registerRoomPropsCases();
registerCrossingCases();
registerVisitorCases();
registerWorldListCases();
registerSettingInquiryCases();
registerInteractionPromptCases();
registerHomeCases();
registerOocChatCases();
registerPaperCases();
registerInboxCases();
registerLightCases();
registerWeatherCases();
registerGameReportCases();
registerStageCases();
registerKioskNewsCases();
registerMapMakerCases();
registerMeCases();
registerChatRouteCases();
registerAppearanceRouteCases();
registerModuleGatingCases();
registerRadioCases();
registerNpcRuntimeCreationCases();
registerNpcPossessionCases();
registerNpcPlayCases();
registerNpcStageCases();
registerPlayerArtCases();
registerPlayerManagementServiceCases();
registerPlotAuthoringCases();
registerPlotClaimLifecycleCases();
