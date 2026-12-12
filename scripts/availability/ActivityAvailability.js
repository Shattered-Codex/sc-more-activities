import { Constants } from "../constants/Constants.js";
import { SETTINGS_KEYS } from "../constants/SettingsKeys.js";

/**
 * Reads the GM's activity availability. Every write goes through
 * `ActivityAvailabilityWriter`.
 */
export class ActivityAvailability {
  static getDisabledMap() {
    try {
      const value = game?.settings?.get?.(Constants.MODULE_ID, SETTINGS_KEYS.DISABLED_ACTIVITY_TYPES);
      return ActivityAvailability.#normalizeDisabledMap(value);
    } catch (_error) {
      return {};
    }
  }

  static isTypeEnabled(type) {
    const normalizedType = ActivityAvailability.normalizeType(type);
    if (!normalizedType) {
      return true;
    }
    return ActivityAvailability.getDisabledMap()[normalizedType] !== true;
  }

  static canUseType(type, labelKey = type) {
    if (ActivityAvailability.isTypeEnabled(type)) {
      return true;
    }

    const label = Constants.localize(labelKey, type);
    ui?.notifications?.warn?.(Constants.format(
      "SCMOREACTIVITIES.Warning.ActivityTypeDisabled",
      { type: label },
      `${label} is disabled by the GM.`
    ));
    return false;
  }

  static #normalizeDisabledMap(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return Object.fromEntries(
      Object.entries(source)
        .filter(([type, disabled]) => ActivityAvailability.normalizeType(type) && disabled === true)
        .map(([type]) => [ActivityAvailability.normalizeType(type), true])
    );
  }

  static normalizeType(type) {
    return String(type ?? "").trim();
  }
}
