import { Constants } from "../../constants/Constants.js";
import { ScContestQuery } from "./ScContestQuery.js";
import { ScContestSenderCheck } from "./ScContestSenderCheck.js";

const QUERY_ID = `${Constants.MODULE_ID}.contestRoll`;

/** Decides which connected user rolls for a contest participant and carries that roll between clients. */
export class ScContestRollRelay {
  static QUERY_TIMEOUT = 120000;

  /** `handler` gets the request and the user who sent it. */
  static registerHandler(handler) {
    if (!globalThis.CONFIG?.queries) {
      return false;
    }
    ScContestSenderCheck.registerQuery();
    CONFIG.queries[QUERY_ID] = (payload, context) => ScContestRollRelay.#receive(handler, payload, context);
    return true;
  }

  /**
   * The player whose assigned character this is, then the current player when
   * they own it, then any connected player who owns it. Actors without a
   * connected player belong to the GM, and so do those whose player could not
   * confirm the request (see `ScContestSenderCheck`). Who may not query anyone
   * rolls here for whatever they own, having no other way. Characters are world
   * actors, so an unlinked token is matched by its base actor; ownership stays
   * the token's.
   */
  static rollerFor(actor) {
    if (!ScContestQuery.isAllowedFor(game?.user) && actor?.testUserPermission?.(game.user, "OWNER") === true) {
      return game.user;
    }
    const users = Array.from(game?.users ?? []);
    return ScContestRollRelay.#players(actor, users).find(({ user }) => ScContestRollRelay.#canRoll(user))?.user
      ?? ScContestRollRelay.#gms(users).find((user) => ScContestRollRelay.#canRoll(user))
      ?? null;
  }

  /** Whose actor this is, connected or not: its player, or the GM when no player owns it. */
  static playerFor(actor) {
    const users = Array.from(game?.users ?? []);
    const players = ScContestRollRelay.#players(actor, users);
    const player = players.find(({ isAssigned }) => isAssigned)
      ?? players.find(({ user }) => user.active)
      ?? players[0];
    const gms = ScContestRollRelay.#gms(users);
    return player?.user ?? gms.find((user) => user.active) ?? gms[0] ?? null;
  }

  /** Whether the current user can have this user roll: themselves, or someone the world lets them query. */
  static canAsk(user) {
    return ScContestRollRelay.isCurrentUser(user) || ScContestQuery.isAllowedFor(game?.user);
  }

  static isCurrentUser(user) {
    return Boolean(user) && user.id === game?.user?.id;
  }

  /** Asks another user to roll; resolves to the rebuilt roll and its ability, or null when they cancel. */
  static async request(user, { role, subjects, participant, activityId }) {
    const request = {
      role,
      initiatorUuid: ScContestRollRelay.#subjectUuid(subjects.initiator),
      defenderUuid: ScContestRollRelay.#subjectUuid(subjects.defender),
      participant,
      activityId
    };
    const result = ScContestSenderCheck.isNeeded()
      ? await ScContestRollRelay.#requestChecked(user, request)
      : await ScContestQuery.send(user, QUERY_ID, request, ScContestRollRelay.QUERY_TIMEOUT);
    return result?.roll ? { roll: Roll.fromJSON(result.roll), ability: result.ability ?? null } : null;
  }

  static async #requestChecked(user, request) {
    const ticket = ScContestSenderCheck.open(request, user.id);
    try {
      return await ScContestQuery.send(user, QUERY_ID, ticket, ScContestRollRelay.QUERY_TIMEOUT);
    } finally {
      ScContestSenderCheck.close(ticket);
    }
  }

  static serialize({ roll, ability }) {
    return { roll: JSON.stringify(roll), ability: ability ?? null };
  }

  /** A contest belongs to whoever owns its initiating actor, or a GM. */
  static canRequest(initiatorActor, user) {
    if (!user || !initiatorActor) {
      return false;
    }
    return user.isGM === true || initiatorActor.testUserPermission?.(user, "OWNER") === true;
  }

  /** Foundry v14 names the authenticated sender; on v13 they have to confirm the request. */
  static async #receive(handler, payload = {}, context = {}) {
    if (context?.user) {
      return handler(payload, context.user);
    }
    const confirmed = await ScContestSenderCheck.verify(payload);
    return confirmed ? handler(confirmed.request, confirmed.user) : ScContestSenderCheck.silence();
  }

  static #subjectUuid({ actor, token } = {}) {
    return token?.document?.uuid ?? token?.uuid ?? actor?.uuid ?? null;
  }

  static #canRoll(user) {
    return user.active && (
      ScContestRollRelay.isCurrentUser(user)
      || !ScContestSenderCheck.isNeeded()
      || ScContestQuery.isAllowedFor(user)
    );
  }

  /** The players who own the actor, in the order they are asked to roll. */
  static #players(actor, users) {
    const character = actor?.token?.baseActor ?? actor;
    const rank = ({ user, isAssigned }) => (isAssigned ? 0 : (ScContestRollRelay.isCurrentUser(user) ? 1 : 2));
    return users
      .filter((user) => user && !user.isGM && actor?.testUserPermission?.(user, "OWNER") === true)
      .map((user) => ({ user, isAssigned: Boolean(user.character) && user.character.uuid === character.uuid }))
      .sort((left, right) => rank(left) - rank(right));
  }

  /** The GMs, in the order they are asked to roll: the current user, the world's active GM, then any other. */
  static #gms(users) {
    const activeGm = game?.users?.activeGM;
    const rank = (user) => (ScContestRollRelay.isCurrentUser(user) ? 0 : (user.id === activeGm?.id ? 1 : 2));
    return users.filter((user) => user?.isGM).sort((left, right) => rank(left) - rank(right));
  }
}
