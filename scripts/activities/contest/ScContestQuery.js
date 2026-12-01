import { Constants } from "../../constants/Constants.js";

const PERMISSION = "QUERY_USER";

/** Queries another user for a contest, and always comes to an end. */
export class ScContestQuery {
  /** Milliseconds left for the server's own timeout to be reported first. */
  static GRACE_MS = 5000;

  /**
   * The server runs a query's timeout on each connection of its recipient, so
   * one that loses its last connection is never answered. This ends it here.
   */
  static async send(user, name, data, timeout) {
    let timer = null;
    const deadline = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(Constants.localize(
        "SCMOREACTIVITIES.Activities.ScContest.Error.QueryTimedOut",
        "No answer arrived in time."
      ))), timeout + ScContestQuery.GRACE_MS);
    });
    try {
      return await Promise.race([user.query(name, data, { timeout }), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether the world lets this user query others. */
  static isAllowedFor(user) {
    return user?.hasPermission?.(PERMISSION) !== false;
  }
}
