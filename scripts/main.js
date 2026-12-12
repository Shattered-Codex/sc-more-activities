import { Constants } from "./constants/Constants.js";
import { HOOKS } from "./constants/Hooks.js";
import { ApiPublisher } from "./api/ApiPublisher.js";
import { PublicApiFactory } from "./api/PublicApiFactory.js";
import { RegistrationApi } from "./api/RegistrationApi.js";
import { ActivityAvailabilityWriter } from "./availability/ActivityAvailabilityWriter.js";
import { Dnd5eActivityAdapter } from "./adapters/dnd5e/Dnd5eActivityAdapter.js";
import { ActivityRegistry } from "./registry/ActivityRegistry.js";
import { registerBuiltInActivities } from "./activities/registerBuiltInActivities.js";
import { ActivityCreateDialogTabs } from "./integrations/dnd5e/ActivityCreateDialogTabs.js";
import { ScAutomatedAnimationsIntegration } from "./integrations/autoanimations/ScAutomatedAnimationsIntegration.js";
import { ScCanvasActivityService } from "./activities/canvas/ScCanvasActivityService.js";
import { ScSaveRequestCard } from "./activities/canvas/ScSaveRequestCard.js";
import { ScContestActivityService } from "./activities/contest/ScContestActivityService.js";
import { ScGrantActivityService } from "./activities/grant/ScGrantActivityService.js";
import { ScGrantBastionOrders } from "./activities/grant/ScGrantBastionOrders.js";
import { ScGrantCard } from "./activities/grant/ScGrantCard.js";
import { ScChatRelay } from "./support/ScChatRelay.js";
import { ScIdentifyCard } from "./activities/identify/ScIdentifyCard.js";
import { ScIdentifyRelay } from "./activities/identify/ScIdentifyRelay.js";
import { ScJournalItemDrop } from "./activities/journal/ScJournalItemDrop.js";
import { ScRecallArrivalCamera } from "./activities/recall/ScRecallArrivalCamera.js";
import { ScRecallPointHud } from "./activities/recall/ScRecallPointHud.js";
import { ScRecallPortal } from "./activities/recall/ScRecallPortal.js";
import { ScRecallTravel } from "./activities/recall/ScRecallTravel.js";
import { ScPortalService } from "./activities/portal/ScPortalService.js";
import { ScWallCompanions } from "./activities/wall/ScWallCompanions.js";
import { ModuleSettingsRegistrar } from "./settings/ModuleSettingsRegistrar.js";
import { MoreActivitiesMigrationService } from "./migration/MoreActivitiesMigrationService.js";
import { Logger } from "./support/Logger.js";
import { ScActivityResultTracker } from "./activities/ScActivityResultTracker.js";
import { ScDeferredItemDestroy } from "./activities/ScDeferredItemDestroy.js";
import { ScConditionalChainCardCustomizer } from "./activities/conditional-chain/ScConditionalChainCardCustomizer.js";
import { Dnd5eLegacyTeleportPreserver } from "./adapters/dnd5e/Dnd5eLegacyTeleportPreserver.js";

const registry = new ActivityRegistry();
const registrationApi = new RegistrationApi({ registry });
const dnd5eActivityAdapter = new Dnd5eActivityAdapter();
const settingsRegistrar = new ModuleSettingsRegistrar();
const migrationService = new MoreActivitiesMigrationService();
let publicApi = null;

Hooks.once("init", () => {
  settingsRegistrar.register();
  ActivityAvailabilityWriter.registerQuery();
  Logger.debug(Constants.localize("SCMOREACTIVITIES.Diagnostics.Init", "Initializing module shell."));

  if (!Constants.isDnd5eSystem()) {
    return;
  }

  // Foundry constructs world and compendium documents after init, so this is
  // the last point where legacy teleport fields can be kept from cleaning.
  Dnd5eLegacyTeleportPreserver.install();

  ScActivityResultTracker.registerHooks();
  ScDeferredItemDestroy.registerHooks();
  ScConditionalChainCardCustomizer.registerHook();
  ScContestActivityService.registerQueries();
  ScGrantActivityService.registerQueries();
  ScGrantBastionOrders.registerHooks();
  ScGrantCard.registerHooks();
  ScChatRelay.registerHooks();
  ScIdentifyRelay.registerHandler();
  ScIdentifyCard.registerHooks();
  ScJournalItemDrop.registerHooks();
  ScRecallTravel.registerHandler();
  ScRecallPointHud.registerHooks();
  ScRecallPortal.registerHooks();
  ScRecallArrivalCamera.registerHooks();
  ScCanvasActivityService.registerQueries();
  ScPortalService.registerQueries();
  ScPortalService.registerHooks();
  ScWallCompanions.registerHooks();
  ScAutomatedAnimationsIntegration.register();
  ScSaveRequestCard.registerHooks();
  registry.beginCollection();
  publicApi = ApiPublisher.publish(PublicApiFactory.create({
    activities: registrationApi.asPublicObject(),
    migration: migrationService.asPublicObject(),
    moduleVersion: game.modules.get(Constants.MODULE_ID)?.version
  }));

  registerBuiltInActivities(publicApi.activities);
  Hooks.callAll(HOOKS.REGISTER_ACTIVITIES, publicApi.activities);
  const report = registry.flushWith(dnd5eActivityAdapter);
  Hooks.callAll(HOOKS.REGISTRY_LOCKED, report);
  ActivityCreateDialogTabs.activate(publicApi.activities);
});

Hooks.once("setup", () => {
  if (!Constants.isDnd5eActive()) {
    Logger.warn(Constants.localize(
      "SCMOREACTIVITIES.Warning.UnsupportedSystem",
      "SC - More Activities only supports the dnd5e system."
    ));
    return;
  }

  Logger.debug(Constants.localize("SCMOREACTIVITIES.Diagnostics.Setup", "Setup complete."));
});

Hooks.once("ready", () => {
  if (!Constants.isDnd5eActive()) {
    return;
  }

  Logger.debug(Constants.localize("SCMOREACTIVITIES.Diagnostics.Ready", "Ready."));
  ScWallCompanions.repairScenes();
  if (publicApi) {
    Hooks.callAll(HOOKS.API_READY, publicApi);
  }
});
