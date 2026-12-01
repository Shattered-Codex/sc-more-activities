import { Constants } from "../../constants/Constants.js";
import { Logger } from "../../support/Logger.js";
import {
  CONTEST_ROLL_TYPES,
  CONTEST_TARGET_SOURCES,
  CONTEST_TIE_POLICIES
} from "./ScContestConstants.js";
import { ScContestCard } from "./ScContestCard.js";
import { ScContestRollRelay } from "./ScContestRollRelay.js";

const MAX_REROLLS = 1;
const ROLES = Object.freeze(["initiator", "defender"]);

export class ScContestActivityService {
  static registerQueries() {
    return ScContestRollRelay.registerHandler(ScContestActivityService.handleContestQuery);
  }

  /**
   * Rolls one participant on this client for another user's contest. The
   * request carries the roll setup, as the item it came from may already be
   * spent and gone; the sender is checked against the initiating actor instead.
   */
  static async handleContestQuery(request, sender) {
    const initiator = ScContestActivityService.#subjectFromDocument(
      await ScContestActivityService.#fromUuid(request.initiatorUuid)
    );
    const subject = request.role === "initiator"
      ? initiator
      : ScContestActivityService.#subjectFromDocument(await ScContestActivityService.#fromUuid(request.defenderUuid));
    const isAllowed = ROLES.includes(request.role)
      && ScContestRollRelay.canRequest(initiator.actor, sender)
      && Boolean(subject.actor)
      && ScContestActivityService.#canRollActor(subject.actor);
    if (!isAllowed) {
      throw new Error(Constants.localize(
        "SCMOREACTIVITIES.Activities.ScContest.Error.InvalidRollRequest",
        "The contest roll request is not valid."
      ));
    }

    try {
      const result = await ScContestActivityService.#rollParticipant(
        request.role,
        subject.actor,
        request.participant,
        subject,
        { usage: { activityId: request.activityId ?? null } }
      );
      return result.canceled ? { canceled: true } : ScContestRollRelay.serialize(result);
    } catch (error) {
      Logger.error("Could not roll for a remote sc-contest activity.", error);
      throw error;
    }
  }

  static async execute(activity, usageContext = {}) {
    usageContext = { ...usageContext, activity };
    const initiatorActor = ScContestActivityService.#resolveInitiatorActor(activity);
    if (!initiatorActor) {
      return ScContestActivityService.#cancel("SCMOREACTIVITIES.Activities.ScContest.Warning.MissingInitiator", "This contest needs an initiating actor.");
    }

    const defender = ScContestActivityService.#resolveDefender(activity, initiatorActor);
    if (defender.canceled) {
      return defender;
    }

    try {
      const result = await ScContestActivityService.#resolveContest(activity, initiatorActor, defender, usageContext);
      if (result?.canceled) {
        return result;
      }

      await ScContestActivityService.#createChatCard(activity, result);
      return result;
    } catch (error) {
      Logger.error("Could not execute sc-contest activity.", error);
      ui.notifications?.error?.(Constants.format(
        "SCMOREACTIVITIES.Activities.ScContest.Error.ExecutionFailed",
        { error: error?.message ?? String(error) },
        `Could not resolve contest: ${error?.message ?? String(error)}`
      ));
      return { canceled: true, error };
    }
  }

  static async #resolveContest(activity, initiatorActor, defender, usageContext) {
    const tiePolicy = activity?.contest?.tiePolicy ?? CONTEST_TIE_POLICIES.TIE;
    const initiatorSubject = ScContestActivityService.#resolveInitiatorSubject(initiatorActor);
    // Nobody rolls for a contest the other side cannot answer.
    for (const actor of [initiatorActor, defender.actor]) {
      const roller = ScContestRollRelay.rollerFor(actor);
      if (!roller) {
        return ScContestActivityService.#rollerUnavailable(actor);
      }
      if (!ScContestRollRelay.canAsk(roller)) {
        return ScContestActivityService.#cancel(
          "SCMOREACTIVITIES.Activities.ScContest.Warning.QueryPermission",
          "You need the Query User permission to contest someone else's actor."
        );
      }
    }
    let attempt = 0;

    while (attempt <= MAX_REROLLS) {
      const initiator = await ScContestActivityService.#rollForParticipant(
        "initiator",
        { initiator: initiatorSubject, defender },
        usageContext
      );
      if (initiator.canceled) {
        return initiator;
      }

      const defenderRoll = await ScContestActivityService.#rollForParticipant(
        "defender",
        { initiator: initiatorSubject, defender },
        usageContext
      );
      if (defenderRoll.canceled) {
        return defenderRoll;
      }

      const outcome = ScContestActivityService.#determineOutcome(initiator, defenderRoll, tiePolicy, attempt);
      if (outcome.shouldReroll) {
        attempt += 1;
        ui.notifications?.info?.(Constants.localize(
          "SCMOREACTIVITIES.Activities.ScContest.Info.RerollingTie",
          "Contest tied. Rerolling once."
        ));
        continue;
      }

      const initiatorIdentity = ScContestActivityService.#participantIdentity(initiatorSubject);
      const defenderIdentity = ScContestActivityService.#participantIdentity(defender);
      return {
        canceled: false,
        activity,
        initiator: {
          ...initiator,
          ...initiatorIdentity
        },
        defender: {
          ...defenderRoll,
          ...defenderIdentity
        },
        outcome,
        attempt
      };
    }

    return { canceled: true };
  }

  static #resolveInitiatorActor(activity) {
    return activity?.actor ?? activity?.item?.actor ?? null;
  }

  static #resolveInitiatorSubject(actor) {
    const controlledToken = Array.from(canvas?.tokens?.controlled ?? [])
      .find((token) => token?.actor === actor || token?.actor?.uuid === actor?.uuid);
    const activeToken = actor?.getActiveTokens?.(false, true)?.[0] ?? null;
    return {
      actor,
      token: controlledToken ?? activeToken ?? null
    };
  }

  static #resolveDefender(activity, initiatorActor) {
    const source = activity?.contest?.targetSource ?? CONTEST_TARGET_SOURCES.TARGET;
    if (source === CONTEST_TARGET_SOURCES.SELF) {
      return { actor: initiatorActor, token: null };
    }

    const targets = Array.from(game?.user?.targets ?? []);
    if (targets.length !== 1) {
      return ScContestActivityService.#cancel(
        "SCMOREACTIVITIES.Activities.ScContest.Warning.SelectOneTarget",
        "Select exactly one target for this contest."
      );
    }

    const token = targets[0];
    const actor = token?.actor ?? null;
    if (!actor) {
      return ScContestActivityService.#cancel(
        "SCMOREACTIVITIES.Activities.ScContest.Warning.MissingDefender",
        "The selected target has no actor."
      );
    }

    return { actor, token };
  }

  static #subjectFromDocument(document) {
    if (!document) {
      return { actor: null, token: null };
    }
    if (document.actor) {
      return {
        actor: document.actor,
        token: document.object ?? document
      };
    }
    if (document.documentName === "Actor" || document.constructor?.documentName === "Actor") {
      return {
        actor: document,
        token: null
      };
    }
    return { actor: null, token: null };
  }

  static async #rollForParticipant(role, subjects, usageContext) {
    const subject = subjects[role];
    // Chosen for each roll: a player may have left while the other side rolled.
    const roller = ScContestRollRelay.rollerFor(subject.actor);
    if (!roller) {
      return ScContestActivityService.#rollerUnavailable(subject.actor);
    }
    const participant = usageContext.activity?.contest?.[role];
    if (ScContestRollRelay.isCurrentUser(roller)) {
      return ScContestActivityService.#rollParticipant(role, subject.actor, participant, subject, usageContext);
    }

    const { name } = ScContestActivityService.#participantIdentity(subject);
    ui.notifications?.info?.(Constants.format(
      "SCMOREACTIVITIES.Activities.ScContest.Info.WaitingForRoll",
      { user: roller.name, actor: name },
      `Waiting for ${roller.name} to roll for ${name}.`
    ));

    const config = ScContestActivityService.#normalizeParticipant(participant);
    let reply = null;
    try {
      reply = await ScContestRollRelay.request(roller, {
        role,
        subjects,
        participant: config,
        activityId: usageContext.activity?.id ?? null
      });
    } catch (error) {
      Logger.error("Could not request remote sc-contest roll.", error);
      ui.notifications?.warn?.(Constants.format(
        "SCMOREACTIVITIES.Activities.ScContest.Warning.RemoteFailed",
        { actor: name, error: error?.message ?? String(error) },
        `Could not request the roll for ${name}: ${error?.message ?? String(error)}`
      ));
      return { canceled: true, error };
    }
    return ScContestActivityService.#participantResult(role, config, reply?.roll ?? null, reply?.ability ?? null);
  }

  static async #rollParticipant(role, actor, participant = {}, subject = {}, usageContext = {}) {
    const config = ScContestActivityService.#normalizeParticipant(participant);
    const message = ScContestActivityService.#rollMessage(role, subject, usageContext);
    let rolls = null;

    if (config.rollType === CONTEST_ROLL_TYPES.SKILL && typeof actor?.rollSkill === "function") {
      rolls = await actor.rollSkill({ skill: config.skill }, {}, message);
    } else if (config.rollType === CONTEST_ROLL_TYPES.SAVING_THROW && typeof actor?.rollSavingThrow === "function") {
      rolls = await actor.rollSavingThrow({ ability: config.ability }, {}, message);
    } else if (config.rollType === CONTEST_ROLL_TYPES.ABILITY_CHECK && typeof actor?.rollAbilityCheck === "function") {
      rolls = await actor.rollAbilityCheck({ ability: config.ability }, {}, message);
    } else {
      const roll = await ScContestActivityService.#rollFormula(actor, config, role, message);
      rolls = roll ? [roll] : null;
    }

    const roll = ScContestActivityService.#extractRoll(rolls);
    return ScContestActivityService.#participantResult(
      role,
      config,
      roll,
      ScContestActivityService.#rolledAbility(config, actor, roll)
    );
  }

  /** The ability behind the roll; a skill check may be made with another one chosen in the dialog. */
  static #rolledAbility(config, actor, roll) {
    if (config.rollType === CONTEST_ROLL_TYPES.CUSTOM) {
      return null;
    }
    if (config.rollType !== CONTEST_ROLL_TYPES.SKILL) {
      return config.ability;
    }
    return roll?.data?.abilityId
      ?? actor?.system?.skills?.[config.skill]?.ability
      ?? globalThis.CONFIG?.DND5E?.skills?.[config.skill]?.ability
      ?? null;
  }

  static #participantResult(role, config, roll, ability = null) {
    if (!roll) {
      return ScContestActivityService.#cancel(
        "SCMOREACTIVITIES.Activities.ScContest.Warning.RollCanceled",
        "Contest roll canceled."
      );
    }

    const total = Number(roll.total);
    if (!Number.isFinite(total)) {
      throw new Error(Constants.localize(
        "SCMOREACTIVITIES.Activities.ScContest.Error.InvalidRollTotal",
        "Contest roll did not produce a valid total."
      ));
    }

    return {
      canceled: false,
      role,
      config,
      ability,
      roll,
      total
    };
  }

  static #normalizeParticipant(participant = {}) {
    const rollType = Object.values(CONTEST_ROLL_TYPES).includes(participant?.rollType)
      ? participant.rollType
      : CONTEST_ROLL_TYPES.ABILITY_CHECK;
    return {
      rollType,
      ability: String(participant?.ability ?? "str").trim() || "str",
      skill: String(participant?.skill ?? "ath").trim() || "ath",
      formula: String(participant?.formula ?? "").trim()
    };
  }

  static async #rollFormula(actor, config, role, message = {}) {
    const formula = config.formula || (
      config.rollType === CONTEST_ROLL_TYPES.CUSTOM ? "" : ScContestActivityService.#fallbackFormula(config)
    );
    if (!formula) {
      throw new Error(Constants.localize(
        "SCMOREACTIVITIES.Activities.ScContest.Error.MissingFormula",
        "Custom contests need a formula."
      ));
    }

    if (config.rollType === CONTEST_ROLL_TYPES.CUSTOM) {
      const promptedRoll = await ScContestActivityService.#promptCustomFormulaRoll(actor, formula, role, message);
      if (promptedRoll !== undefined) {
        return promptedRoll;
      }
    }

    const roll = new Roll(formula, actor?.getRollData?.() ?? {});
    if (typeof roll.evaluate === "function") {
      await roll.evaluate();
    }
    return roll;
  }

  static async #promptCustomFormulaRoll(actor, formula, role, message = {}) {
    const diceConfig = globalThis.CONFIG?.Dice;
    const rollData = actor?.getRollData?.() ?? {};
    const d20Parts = ScContestActivityService.#customD20Parts(formula);
    const RollType = d20Parts ? (diceConfig?.D20Roll ?? diceConfig?.BasicRoll) : diceConfig?.BasicRoll;
    if (typeof RollType?.build !== "function") {
      const confirmed = await ScContestActivityService.#confirmCustomRoll(actor, formula, role);
      return confirmed ? undefined : null;
    }

    const rollConfig = {
      hookNames: ["scContestCustom"],
      rolls: [{
        parts: d20Parts ?? [formula],
        data: rollData,
        options: {}
      }],
      subject: actor
    };
    if (actor && typeof actor.getFlag === "function") {
      rollConfig.halflingLucky = actor.getFlag("dnd5e", "halflingLucky");
    }

    const messageConfig = ScContestActivityService.#customRollMessage(actor, formula, role, message);
    const dialogConfig = {
      configure: true,
      options: {
        window: {
          title: Constants.format(
            "SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Title",
            { actor: actor?.name ?? role, role },
            `Roll custom formula for ${actor?.name ?? role}`
          ),
          subtitle: actor?.name ?? ""
        }
      }
    };

    try {
      const rolls = await RollType.build(rollConfig, dialogConfig, messageConfig);
      return ScContestActivityService.#extractRoll(rolls);
    } catch (error) {
      Logger.warn("Could not render dnd5e custom contest roll dialog.", error);
      const confirmed = await ScContestActivityService.#confirmCustomRoll(actor, formula, role);
      if (!confirmed) {
        return null;
      }
      return undefined;
    }
  }

  static #customD20Parts(formula) {
    const match = String(formula ?? "").trim().match(/^(?:1\s*)?d20(?:\s*\+\s*)?(.*)$/i);
    if (!match) {
      return null;
    }
    const remainder = String(match[1] ?? "").trim();
    return remainder ? [remainder] : [];
  }

  static #customRollMessage(actor, formula, role, message = {}) {
    const roleLabel = Constants.localize(
      role === "defender"
        ? "SCMOREACTIVITIES.Activities.ScContest.Chat.Defender"
        : "SCMOREACTIVITIES.Activities.ScContest.Chat.Initiator",
      role
    );
    return {
      create: false,
      ...message,
      data: {
        ...(message.data ?? {}),
        flavor: Constants.format(
          "SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Title",
          { actor: actor?.name ?? roleLabel, formula, role: roleLabel },
          `Roll custom formula for ${actor?.name ?? roleLabel}`
        ),
        flags: {
          ...(message.data?.flags ?? {}),
          dnd5e: {
            ...(message.data?.flags?.dnd5e ?? {}),
            messageType: "roll",
            roll: {
              ...(message.data?.flags?.dnd5e?.roll ?? {}),
              type: "sc-contest-custom"
            }
          }
        },
        speaker: message.data?.speaker ?? message.speaker ?? ScContestActivityService.#speaker({ actor })
      }
    };
  }

  static async #confirmCustomRoll(actor, formula, role) {
    const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
    if (typeof DialogV2?.confirm !== "function") {
      return true;
    }

    const roleLabel = Constants.localize(
      role === "defender"
        ? "SCMOREACTIVITIES.Activities.ScContest.Chat.Defender"
        : "SCMOREACTIVITIES.Activities.ScContest.Chat.Initiator",
      role
    );
    const actorName = actor?.name ?? roleLabel;
    const content = `
      <div class="sc-more-activities sc-ma-contest-roll-prompt">
        <p>${ScContestActivityService.#escape(Constants.format(
          "SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Content",
          { actor: actorName, formula },
          `${actorName} will roll ${formula}.`
        ))}</p>
        <code>${ScContestActivityService.#escape(formula)}</code>
      </div>
    `;

    try {
      return await DialogV2.confirm({
        content,
        modal: true,
        window: {
          icon: "fa-solid fa-dice-d20",
          title: Constants.format(
            "SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Title",
            { actor: actorName, role: roleLabel },
            `Roll custom formula for ${actorName}`
          )
        },
        yes: {
          icon: "fa-solid fa-dice-d20",
          label: Constants.localize("SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Roll", "Roll")
        },
        no: {
          icon: "fa-solid fa-xmark",
          label: Constants.localize("Cancel", "Cancel")
        }
      }, { rejectClose: false });
    } catch (error) {
      Logger.warn("Could not render custom contest roll confirmation dialog.", error);
    }

    if (typeof globalThis.Dialog?.confirm === "function") {
      try {
        return await globalThis.Dialog.confirm({
          title: Constants.format(
            "SCMOREACTIVITIES.Activities.ScContest.Dialog.CustomRoll.Title",
            { actor: actorName, role: roleLabel },
            `Roll custom formula for ${actorName}`
          ),
          content,
          yes: () => true,
          no: () => false,
          defaultYes: true
        });
      } catch (error) {
        Logger.warn("Could not render fallback custom contest roll confirmation dialog.", error);
      }
    }

    return true;
  }

  static #fallbackFormula(config) {
    if (config.rollType === CONTEST_ROLL_TYPES.SKILL) {
      return `1d20 + @skills.${config.skill}.total`;
    }
    if (config.rollType === CONTEST_ROLL_TYPES.SAVING_THROW) {
      // `save` is the roll configuration; its prepared total is `save.value`.
      return `1d20 + @abilities.${config.ability}.save.value`;
    }
    return `1d20 + @abilities.${config.ability}.mod`;
  }

  static #extractRoll(rolls) {
    if (!rolls) {
      return null;
    }
    if (Array.isArray(rolls)) {
      return rolls.find((roll) => Number.isFinite(Number(roll?.total))) ?? null;
    }
    return Number.isFinite(Number(rolls?.total)) ? rolls : null;
  }

  static #determineOutcome(initiator, defender, tiePolicy, attempt) {
    const initiatorTotal = Number(initiator.total);
    const defenderTotal = Number(defender.total);
    if (initiatorTotal > defenderTotal) {
      return { result: "initiator", winner: "initiator", tied: false, shouldReroll: false };
    }
    if (defenderTotal > initiatorTotal) {
      return { result: "defender", winner: "defender", tied: false, shouldReroll: false };
    }

    if (tiePolicy === CONTEST_TIE_POLICIES.REROLL && attempt < MAX_REROLLS) {
      return { result: "tie", winner: null, tied: true, shouldReroll: true };
    }
    if (tiePolicy === CONTEST_TIE_POLICIES.INITIATOR) {
      return { result: "initiator", winner: "initiator", tied: true, shouldReroll: false };
    }
    if (tiePolicy === CONTEST_TIE_POLICIES.DEFENDER) {
      return { result: "defender", winner: "defender", tied: true, shouldReroll: false };
    }
    return { result: "tie", winner: null, tied: true, shouldReroll: false };
  }

  static async #createChatCard(activity, result) {
    const content = await ScContestCard.render(result);
    const speaker = ScContestActivityService.#speaker(result.initiator);
    await ChatMessage.create({
      speaker,
      content,
      flags: {
        "sc-more-activities": {
          activityType: "sc-contest",
          activityId: activity?.id ?? activity?._id ?? null,
          result: result.outcome.result,
          tied: result.outcome.tied
        }
      }
    });
  }

  static #rollMessage(role, subject, usageContext) {
    return {
      create: false,
      data: {
        flags: {
          "sc-more-activities": {
            role,
            activityId: usageContext?.activity?.id ?? usageContext?.usage?.activityId ?? null
          }
        }
      },
      speaker: ScContestActivityService.#speaker(subject)
    };
  }

  static #participantIdentity({ actor, token } = {}) {
    const tokenDocument = token?.document ?? token ?? null;
    const name = tokenDocument?.name
      ?? actor?.name
      ?? Constants.localize("SCMOREACTIVITIES.Activities.ScContest.Chat.UnknownActor", "Unknown actor");
    const image = tokenDocument?.texture?.src
      ?? actor?.img
      ?? actor?.prototypeToken?.texture?.src
      ?? globalThis.CONST?.DEFAULT_TOKEN
      ?? "icons/svg/mystery-man.svg";
    return {
      actor,
      token: tokenDocument,
      image,
      name,
      color: ScContestRollRelay.playerFor(actor)?.color?.css ?? null
    };
  }

  static #canRollActor(actor) {
    if (game?.user?.isGM) {
      return true;
    }
    if (actor?.isOwner) {
      return true;
    }
    if (typeof actor?.testUserPermission === "function") {
      return actor.testUserPermission(game.user, "OWNER");
    }
    return false;
  }

  static async #fromUuid(uuid) {
    if (!uuid) {
      return null;
    }
    if (typeof globalThis.fromUuid === "function") {
      return globalThis.fromUuid(uuid);
    }
    if (typeof globalThis.fromUuidSync === "function") {
      return globalThis.fromUuidSync(uuid);
    }
    return null;
  }

  static #speaker({ actor, token } = {}) {
    const tokenDocument = token?.document ?? token ?? null;
    const data = {
      actor,
      token: tokenDocument,
      scene: tokenDocument?.parent ?? canvas?.scene ?? null,
      alias: tokenDocument?.name ?? actor?.name ?? null
    };
    return ChatMessage.implementation?.getSpeaker?.(data) ?? ChatMessage.getSpeaker(data);
  }

  static #rollerUnavailable(actor) {
    const name = actor?.name ?? Constants.localize("SCMOREACTIVITIES.Activities.ScContest.Chat.UnknownActor", "Unknown actor");
    ui.notifications?.warn?.(Constants.format(
      "SCMOREACTIVITIES.Activities.ScContest.Warning.RollerUnavailable",
      { actor: name },
      `No connected user can roll for ${name}.`
    ));
    return { canceled: true };
  }

  static #cancel(key, fallback) {
    ui.notifications?.warn?.(Constants.localize(key, fallback));
    return { canceled: true };
  }

  static #escape(value) {
    const text = String(value ?? "");
    const foundryUtils = globalThis.foundry?.utils;
    if (typeof foundryUtils?.escapeHTML === "function") {
      return foundryUtils.escapeHTML(text);
    }
    return text.replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#039;"
    }[char]));
  }
}
