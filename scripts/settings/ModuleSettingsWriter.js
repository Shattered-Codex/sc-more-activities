import { Constants } from "../constants/Constants.js";
import { SETTINGS_KEYS } from "../constants/SettingsKeys.js";
import { ActivityAvailabilityWriter } from "../availability/ActivityAvailabilityWriter.js";
import { ActivityToggleList } from "./ActivityToggleList.js";
import { ModuleSettingsCatalog } from "./ModuleSettingsCatalog.js";
import { SettingsWriteQueue } from "../support/SettingsWriteQueue.js";

/**
 * Persists what the settings window submits. Only what changed since the form
 * was loaded is written, so a window open on stale values cannot revert a
 * setting another GM saved in the meantime.
 *
 * Saves take their place in `SettingsWriteQueue` when Save is clicked, the
 * same queue the Activity Catalog's toggles use, so every change on this
 * client lands in click order. A save reads its baseline only when its turn
 * comes; the activity toggles go to `ActivityAvailabilityWriter`, which
 * orders them against every other GM's.
 */
export class ModuleSettingsWriter {
  /** Queues a save task; `write` must run inside one. */
  static enqueue(task) {
    return SettingsWriteQueue.enqueue(task);
  }

  /**
   * Writes what differs between `values` and `baseline`, the fields first,
   * then the activity toggles as one update. Both are what the form held when
   * Save was clicked, so the change is what the GM made, even if the stored
   * state moved before this save ran.
   *
   * Resolves with `{ ok, written, error }`: `written` holds only the values
   * confirmed stored, for the form to fold into its baseline. After a partial
   * failure the rest stays unsaved, and the next save sends it again.
   */
  static async write(values = {}, { baseline = {}, isGM = false, activityGroups = [] } = {}) {
    const written = {};
    try {
      for (const { key, value } of ModuleSettingsCatalog.collectWrites(values, { isGM, baseline })) {
        const stored = await game.settings.set(Constants.MODULE_ID, key, value);
        // A hook may veto the update, in which case Foundry hands back the
        // value that was already stored: only a value that landed counts.
        if (ModuleSettingsCatalog.normalize(ModuleSettingsCatalog.field(key), stored) !== value) {
          throw new Error(ModuleSettingsWriter.#rejected(key));
        }
        written[key] = values[key];
      }

      const changes = isGM ? ActivityToggleList.disabledChanges(activityGroups, values, baseline) : {};
      if (Object.keys(changes).length) {
        const result = await ActivityAvailabilityWriter.applyChanges(changes);
        if (!result.ok) {
          throw new Error(ModuleSettingsWriter.#rejected(SETTINGS_KEYS.DISABLED_ACTIVITY_TYPES));
        }
        for (const type of Object.keys(changes)) {
          written[type] = values[type];
        }
      }
    } catch (error) {
      return { ok: false, written, error };
    }
    return { ok: true, written, error: null };
  }

  /**
   * The form values `write` would send for this baseline, keyed as the form
   * reads them: what a save is about to change.
   */
  static changes(values = {}, { baseline = {}, isGM = false, activityGroups = [] } = {}) {
    const changed = {};
    for (const { key } of ModuleSettingsCatalog.collectWrites(values, { isGM, baseline })) {
      changed[key] = values[key];
    }
    if (isGM) {
      for (const type of Object.keys(ActivityToggleList.disabledChanges(activityGroups, values, baseline))) {
        changed[type] = values[type];
      }
    }
    return changed;
  }

  /** Names the setting the GM sees, not its storage key. */
  static #rejected(key) {
    const field = ModuleSettingsCatalog.field(key);
    const setting = field
      ? Constants.localize(field.nameKey, field.nameFallback)
      : Constants.localize("SCMOREACTIVITIES.Settings.DisabledActivityTypes.Name", "Disabled activity types");
    return Constants.format(
      "SCMOREACTIVITIES.Settings.Window.WriteRejected",
      { setting },
      `The change to "${setting}" was not accepted.`
    );
  }
}
