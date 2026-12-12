import { Constants } from "../constants/Constants.js";
import { SETTINGS_KEYS } from "../constants/SettingsKeys.js";
import { Logger } from "../support/Logger.js";
import { SettingsWriteQueue } from "../support/SettingsWriteQueue.js";
import { ActivityAvailability } from "./ActivityAvailability.js";

const QUERY_ID = `${Constants.MODULE_ID}.activityAvailability`;

/**
 * Owns every write to the disabled-activity map.
 *
 * The map is one world setting, and each client reads it from its own copy.
 * Two GMs writing from their own clients would each send a whole map built on
 * what they last saw, and the later write would drop the other's change. So
 * every change is sent to the active GM, who applies it inside its own
 * `SettingsWriteQueue` against the map as it stands then: the active GM's
 * queue is the one all clients share.
 *
 * The active GM accepts a change only from a sender the server reports as a
 * GM. Foundry v13 does not tell a query handler who sent it, so there each
 * client writes for itself, as before.
 *
 * When the active GM cannot be reached, the change fails rather than being
 * written here: a map built on this client's copy could drop another GM's
 * change without anyone noticing, while a failed save stays visibly unsaved
 * and is sent again on the next one.
 */
export class ActivityAvailabilityWriter {
  /** Milliseconds to wait for the active GM before the change is reported as failed. */
  static QUERY_TIMEOUT = 10000;

  /**
   * Milliseconds before the sender gives up that the active GM stops starting
   * a queued request, so a write that does start lands before the sender has
   * reported the change as failed.
   */
  static EXPIRY_MARGIN_MS = 2000;

  static registerQuery() {
    if (!globalThis.CONFIG?.queries) {
      return false;
    }
    CONFIG.queries[QUERY_ID] = ActivityAvailabilityWriter.handleQuery;
    return true;
  }

  /** Switches one type on or off; queued behind every other settings write on this client. */
  static async setTypeEnabled(type, enabled) {
    const normalizedType = ActivityAvailability.normalizeType(type);
    if (!normalizedType) {
      return ActivityAvailabilityWriter.#failure(type, "invalid-type", "Activity type is required.");
    }

    if (!ActivityAvailabilityWriter.#canModify(game?.user)) {
      return ActivityAvailabilityWriter.#failure(
        normalizedType,
        "permission-denied",
        "Only a GM allowed to modify world settings can change activity availability."
      );
    }

    if (typeof game?.settings?.set !== "function") {
      return ActivityAvailabilityWriter.#failure(normalizedType, "settings-unavailable", "Foundry settings are not available.");
    }

    const result = await SettingsWriteQueue.enqueue(
      () => ActivityAvailabilityWriter.applyChanges({ [normalizedType]: !enabled })
    );
    if (!result.ok) {
      return ActivityAvailabilityWriter.#failure(
        normalizedType,
        result.reason ?? "write-rejected",
        "The activity availability change was not saved."
      );
    }
    return Object.freeze({
      ok: true,
      type: normalizedType,
      status: enabled ? "enabled" : "disabled",
      enabled: Boolean(enabled),
      disabled: !enabled
    });
  }

  /**
   * Applies `{ [type]: disabled }` to the stored map and resolves with
   * `{ ok, reason }`; `ok` is true only once the stored map is confirmed to
   * hold every change. Call it from inside a `SettingsWriteQueue` task.
   */
  static async applyChanges(changes) {
    if (!ActivityAvailabilityWriter.#canModify(game?.user)) {
      return { ok: false, reason: "permission-denied" };
    }
    const sanitized = ActivityAvailabilityWriter.#sanitize(changes);
    if (!sanitized) {
      return { ok: false, reason: "invalid-changes" };
    }

    // A second attempt covers the active GM changing while the first was in
    // flight: the old one refuses, and the change goes to whoever holds it now.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (ActivityAvailabilityWriter.#writesLocally()) {
        return ActivityAvailabilityWriter.#applyLocally(sanitized);
      }
      const authority = ActivityAvailabilityWriter.#remoteAuthority();
      if (!authority) {
        break;
      }
      const answer = await ActivityAvailabilityWriter.#ask(authority, sanitized);
      if (answer?.reason !== "not-active-gm") {
        return answer ?? { ok: false, reason: "no-answer" };
      }
    }
    Logger.warn("No active GM could apply an activity availability change.");
    return { ok: false, reason: "no-answer" };
  }

  /** Runs on the active GM for a change another GM sent. */
  static async handleQuery(payload = {}, context = {}) {
    // The sender must be allowed to write the setting itself: an Assistant GM
    // without that permission would otherwise write through this client.
    if (!ActivityAvailabilityWriter.#canModify(context?.user)) {
      return { ok: false, reason: "permission-denied" };
    }
    const changes = ActivityAvailabilityWriter.#sanitize(payload?.changes);
    if (!changes) {
      return { ok: false, reason: "invalid-changes" };
    }
    // Refused before queuing as well: during a handover two GMs can each be
    // holding their own queue while waiting on the other, and a request queued
    // behind such a wait would only run after its sender had given up.
    if (!ActivityAvailabilityWriter.#isActiveGm()) {
      return { ok: false, reason: "not-active-gm" };
    }

    // Timed on this client's clock from when the request arrived, so the two
    // clients' clocks never need to agree.
    const timeout = Number.isFinite(context?.timeout) ? context.timeout : ActivityAvailabilityWriter.QUERY_TIMEOUT;
    const expiresAt = Date.now() + timeout - ActivityAvailabilityWriter.EXPIRY_MARGIN_MS;

    return SettingsWriteQueue.enqueue(() => {
      // Checked again when the task leaves the queue: the sender may have lost
      // the permission or been deleted, or this client the active GM role,
      // while it waited. The user is looked up afresh, since the object the
      // query carried outlives a deleted account.
      if (Date.now() > expiresAt) {
        return { ok: false, reason: "expired" };
      }
      if (!ActivityAvailabilityWriter.#canModify(game?.users?.get?.(context.user.id))) {
        return { ok: false, reason: "permission-denied" };
      }
      if (!ActivityAvailabilityWriter.#isActiveGm()) {
        return { ok: false, reason: "not-active-gm" };
      }
      return ActivityAvailabilityWriter.#applyLocally(changes);
    });
  }

  /** What Foundry itself checks before letting a user write a world setting. */
  static #canModify(user) {
    return user?.isGM === true && user?.can?.("SETTINGS_MODIFY") === true;
  }

  static async #applyLocally(changes) {
    const next = ActivityAvailability.getDisabledMap();
    for (const [type, disabled] of Object.entries(changes)) {
      if (disabled) {
        next[type] = true;
      } else {
        delete next[type];
      }
    }

    let stored;
    try {
      stored = await game.settings.set(Constants.MODULE_ID, SETTINGS_KEYS.DISABLED_ACTIVITY_TYPES, next);
    } catch (error) {
      Logger.warn("Could not store an activity availability change.", error);
      return { ok: false, reason: "write-failed" };
    }

    // A hook may veto the update, in which case Foundry hands back the value
    // that was already stored.
    const landed = Object.entries(changes)
      .every(([type, disabled]) => (stored?.[type] === true) === disabled);
    return landed ? { ok: true, reason: null } : { ok: false, reason: "write-rejected" };
  }

  /** On v13, where no GM could check who asks, or when this client is the active GM. */
  static #writesLocally() {
    return Number(game?.release?.generation) < 14 || ActivityAvailabilityWriter.#isActiveGm();
  }

  /** The active GM, when it is someone else who is connected. */
  static #remoteAuthority() {
    const activeGm = game?.users?.activeGM ?? null;
    return activeGm?.active && activeGm?.isGM && typeof activeGm.query === "function" ? activeGm : null;
  }

  /** The active GM's answer, or null when there is none to rely on. */
  static async #ask(authority, changes) {
    const timeout = ActivityAvailabilityWriter.QUERY_TIMEOUT;
    let timer = null;
    // The server's timeout never fires if the GM loses its last connection.
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), timeout + 1000);
    });
    try {
      const answer = await Promise.race([authority.query(QUERY_ID, { changes }, { timeout }), deadline]);
      return answer && typeof answer.ok === "boolean" ? answer : null;
    } catch (error) {
      Logger.debug("The activity availability query failed.", error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  static #isActiveGm() {
    const activeGm = game?.users?.activeGM ?? null;
    return Boolean(activeGm) && activeGm.id === game?.user?.id;
  }

  /** `{ [type]: disabled }` with every type normalized, or null when nothing usable was sent. */
  static #sanitize(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      return null;
    }
    const sanitized = {};
    for (const [type, disabled] of Object.entries(changes)) {
      const normalizedType = ActivityAvailability.normalizeType(type);
      if (!normalizedType || typeof disabled !== "boolean") {
        return null;
      }
      sanitized[normalizedType] = disabled;
    }
    return Object.keys(sanitized).length ? sanitized : null;
  }

  static #failure(type, reason, message) {
    return Object.freeze({
      ok: false,
      type: type ?? null,
      status: "failed",
      reason,
      message
    });
  }
}
