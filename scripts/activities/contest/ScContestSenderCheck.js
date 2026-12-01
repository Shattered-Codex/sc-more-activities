import { Constants } from "../../constants/Constants.js";
import { Logger } from "../../support/Logger.js";
import { ScContestQuery } from "./ScContestQuery.js";

const QUERY_ID = `${Constants.MODULE_ID}.contestConfirm`;

/**
 * Establishes who sent a contest roll request on Foundry v13, where a query
 * handler is not told. The query only names its sender and a token; whoever
 * receives it asks that user for the request the token stands for. The server
 * passes a query, and takes its reply, only to and from the user it addresses,
 * so a request nobody but its sender could have made is the one carried out.
 *
 * A query reaches every tab of a user and takes the first reply. A request is
 * therefore handed out once, so one tab prompts, and a tab with nothing to say
 * stays silent until the query times out rather than answer for the other.
 */
export class ScContestSenderCheck {
  static CONFIRM_TIMEOUT = 10000;

  /** Milliseconds a hidden tab leaves for a visible one to take the request. */
  static HIDDEN_WAIT_MS = 750;

  /** Token → `{ request, rollerId }` for the requests of this client not handed out yet. */
  static #open = new Map();

  static registerQuery() {
    CONFIG.queries[QUERY_ID] = ScContestSenderCheck.#confirm;
  }

  static isNeeded() {
    return Number(game?.release?.generation) < 14;
  }

  /** Opens a request for one user to carry out, and returns what their query is to carry. */
  static open(request, rollerId) {
    const token = foundry.utils.randomID(32);
    ScContestSenderCheck.#open.set(token, { request, rollerId });
    return { requestUserId: game.user.id, token };
  }

  static close({ token }) {
    ScContestSenderCheck.#open.delete(token);
  }

  /** The user a query comes from and what they request of this user, or null when they do not confirm it. */
  static async verify({ requestUserId, token } = {}) {
    const user = game?.users?.get?.(requestUserId) ?? null;
    if (!user?.active || typeof token !== "string" || !token) {
      return null;
    }
    if (globalThis.document?.hidden) {
      await new Promise((resolve) => { setTimeout(resolve, ScContestSenderCheck.HIDDEN_WAIT_MS); });
    }
    let confirmed = null;
    try {
      confirmed = await ScContestQuery.send(user, QUERY_ID, { token }, ScContestSenderCheck.CONFIRM_TIMEOUT);
    } catch (error) {
      if (!ScContestQuery.isAllowedFor(game.user)) {
        // No tab of this user can ask, so the sender may as well know now.
        throw error;
      }
      Logger.debug("A contest roll request was not confirmed.", error);
    }
    return confirmed?.request && confirmed.rollerId === game.user.id
      ? { user, request: confirmed.request }
      : null;
  }

  /** Never replies: what another tab of this user says, if anything, counts. */
  static silence() {
    return new Promise(() => {});
  }

  static async #confirm({ token } = {}) {
    const opened = ScContestSenderCheck.#open.get(token);
    ScContestSenderCheck.#open.delete(token);
    return opened ?? ScContestSenderCheck.silence();
  }
}
