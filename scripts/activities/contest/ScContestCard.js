import { Constants } from "../../constants/Constants.js";
import { Logger } from "../../support/Logger.js";
import { CONTEST_ROLL_TYPES } from "./ScContestConstants.js";

const PREFIX = "SCMOREACTIVITIES.Activities.ScContest.Chat";
/** Differences below this come from floating point arithmetic. */
const RESIDUE = 1e-9;
const ROLL_KINDS = Object.freeze({
  [CONTEST_ROLL_TYPES.ABILITY_CHECK]: ["AbilityCheck", "Ability check"],
  [CONTEST_ROLL_TYPES.SAVING_THROW]: ["SavingThrow", "Saving throw"],
  [CONTEST_ROLL_TYPES.SKILL]: ["Skill", "Skill"],
  [CONTEST_ROLL_TYPES.CUSTOM]: ["Custom", "Formula"]
});

/** The chat card of a resolved contest: both sides face to face, what each rolled, and the verdict. */
export class ScContestCard {
  static async render(result) {
    const initiator = ScContestCard.#side("initiator", result);
    const defender = ScContestCard.#side("defender", result);
    const breakdown = await ScContestCard.#breakdown(result);
    const versus = ScContestCard.#localize("Versus", "VS");

    return `
      <section class="sc-ma-contest-duel" data-result="${ScContestCard.#escape(result.outcome.result)}"${ScContestCard.#colors(result)}>
        ${ScContestCard.#header(result)}
        <div class="sc-ma-contest-duel-arena">
          ${initiator}
          <span class="sc-ma-contest-duel-versus">${ScContestCard.#escape(versus)}</span>
          ${defender}
        </div>
        ${ScContestCard.#verdict(result)}
        ${breakdown}
      </section>
    `;
  }

  /** Each side in the colour of the user it belongs to; the stylesheet has a default for both. */
  static #colors(result) {
    const colors = ["initiator", "defender"]
      .filter((role) => /^#[0-9a-f]{6}$/i.test(result[role].color ?? ""))
      .map((role) => `--sc-ma-duel-${role}: ${result[role].color}`);
    return colors.length ? ` style="${colors.join("; ")}"` : "";
  }

  static #header({ activity, attempt }) {
    const title = ScContestCard.#localize("Title", "Contest Result");
    const item = activity?.item ?? null;
    const art = item?.img
      ? `<img src="${ScContestCard.#escape(item.img)}" alt="">`
      : '<i class="fa-solid fa-scale-balanced" inert></i>';
    const note = attempt > 0
      ? `${title} · ${ScContestCard.#localize("Rerolled", "Tie rerolled")}`
      : title;
    return `
      <header class="sc-ma-contest-duel-header">
        ${art}
        <span class="sc-ma-contest-duel-heading">
          <strong>${ScContestCard.#escape(item?.name ?? title)}</strong>
          ${item?.name || attempt > 0 ? `<span>${ScContestCard.#escape(note)}</span>` : ""}
        </span>
      </header>
    `;
  }

  static #side(role, result) {
    const participant = result[role];
    const winner = result.outcome.winner;
    const standing = !winner ? "tie" : (winner === role ? "winner" : "loser");
    const roleLabel = role === "initiator"
      ? ScContestCard.#localize("Initiator", "Initiator")
      : ScContestCard.#localize("Defender", "Defender");
    const crown = standing === "winner"
      ? `<i class="fa-solid fa-crown sc-ma-contest-duel-crown" role="img" aria-label="${ScContestCard.#escape(ScContestCard.#localize("Winner", "Winner"))}"></i>`
      : "";
    const test = ScContestCard.#test(participant);

    return `
      <div class="sc-ma-contest-duel-side" data-role="${role}" data-standing="${standing}">
        <span class="sc-ma-contest-duel-role">${ScContestCard.#escape(roleLabel)}</span>
        <span class="sc-ma-contest-duel-portrait">
          <img src="${ScContestCard.#escape(participant.image)}" alt="">
          ${crown}
        </span>
        <strong class="sc-ma-contest-duel-name">${ScContestCard.#escape(participant.name)}</strong>
        <span class="sc-ma-contest-duel-total">${ScContestCard.#escape(ScContestCard.#whole(participant.total))}</span>
        ${ScContestCard.#dieSummary(participant)}
        <span class="sc-ma-contest-duel-test">
          <span class="sc-ma-contest-duel-test-icon">${test.icon}</span>
          <strong>${ScContestCard.#escape(test.name)}</strong>
          <span>${ScContestCard.#escape(test.detail)}</span>
        </span>
      </div>
    `;
  }

  /** What was rolled: the skill, ability, save or formula, with the system's own icon for it. */
  static #test({ config, ability }) {
    const [key, fallback] = ROLL_KINDS[config.rollType];
    const kind = ScContestCard.#localize(`RollKinds.${key}`, fallback);
    if (config.rollType === CONTEST_ROLL_TYPES.CUSTOM) {
      return { name: config.formula, detail: kind, icon: ScContestCard.#icon(null, "fa-dice-d20") };
    }

    const abilityConfig = globalThis.CONFIG?.DND5E?.abilities?.[ability];
    if (config.rollType === CONTEST_ROLL_TYPES.SKILL) {
      const skillConfig = globalThis.CONFIG?.DND5E?.skills?.[config.skill];
      const abilityName = ability ? ScContestCard.#configLabel(abilityConfig, ability) : "";
      return {
        name: ScContestCard.#configLabel(skillConfig, config.skill),
        detail: [kind, abilityName].filter(Boolean).join(" · "),
        icon: ScContestCard.#icon(skillConfig?.icon ?? abilityConfig?.icon, "fa-star")
      };
    }
    return {
      name: ScContestCard.#configLabel(abilityConfig, config.ability),
      detail: kind,
      icon: ScContestCard.#icon(
        abilityConfig?.icon,
        config.rollType === CONTEST_ROLL_TYPES.SAVING_THROW ? "fa-shield-halved" : "fa-dumbbell"
      )
    };
  }

  static #icon(src, fallback) {
    return src
      ? `<img src="${ScContestCard.#escape(src)}" alt="">`
      : `<i class="fa-solid ${fallback}" inert></i>`;
  }

  /** The d20 that counted, what was added to it, and whether it was rolled with advantage. */
  static #dieSummary({ roll, total }) {
    const die = ScContestCard.#singleD20(roll);
    if (!die) {
      return "";
    }
    const modifier = ScContestCard.#whole(total) - die.kept;
    const extremes = { 1: "min", 20: "max" };
    const extreme = die.face === die.kept ? extremes[die.face] ?? "" : "";
    const mode = roll.hasAdvantage
      ? ["fa-angles-up", ScContestCard.#systemLabel("DND5E.Advantage", "Advantage")]
      : (roll.hasDisadvantage ? ["fa-angles-down", ScContestCard.#systemLabel("DND5E.Disadvantage", "Disadvantage")] : null);
    const modeIcon = mode
      ? `<i class="fa-solid ${mode[0]}" role="img" aria-label="${ScContestCard.#escape(mode[1])}" data-tooltip="${ScContestCard.#escape(mode[1])}"></i>`
      : "";
    const added = modifier ? `<span>${modifier < 0 ? "−" : "+"} ${Math.abs(modifier)}</span>` : "";
    return `
      <span class="sc-ma-contest-duel-die"${extreme ? ` data-natural="${extreme}"` : ""}>
        <i class="fa-solid fa-dice-d20" inert></i><strong>${die.kept}</strong>${added}${modeIcon}
      </span>
    `;
  }

  /**
   * The one d20 a roll starts with, if the rest is only added or subtracted.
   * Any other formula has no single die to show, nor does a die whose own total
   * is something else: a margin (`ms<30` is 30 minus the die) or a success count.
   * `face` is what came up and `kept` what it counts as, which a minimum or
   * maximum may change.
   */
  static #singleD20(roll) {
    const terms = Array.isArray(roll?.terms) ? roll.terms : [];
    const isD20 = (die) => Number(die?.faces) === 20;
    const operators = terms.map((term) => term?.operator).filter((operator) => typeof operator === "string");
    if (!isD20(terms[0])
      || Number(terms[0].number) < 0
      || ScContestCard.#rollDiceTerms(roll).filter(isD20).length !== 1
      || operators.some((operator) => operator !== "+" && operator !== "-")) {
      return null;
    }
    const active = (terms[0].results ?? []).filter((result) => result?.active !== false && !result?.discarded);
    const { marginSuccess, marginFailure } = terms[0].options ?? {};
    if (active.length !== 1 || marginSuccess || marginFailure || "success" in active[0] || "failure" in active[0]) {
      return null;
    }
    const face = Number(active[0].result);
    const kept = Number(active[0].count ?? face);
    return Number.isFinite(face) && Number(terms[0].total) === kept ? { face, kept } : null;
  }

  static #verdict({ initiator, defender, outcome }) {
    const winner = outcome.winner === "initiator" ? initiator : (outcome.winner === "defender" ? defender : null);
    let icon = "fa-crown";
    let detail = "";
    let text;
    if (!winner) {
      icon = "fa-scale-balanced";
      text = ScContestCard.#localize("Tie", "Tie");
      detail = ScContestCard.#localize("NoWinner", "No winner.");
    } else {
      text = Constants.format(`${PREFIX}.WinnerVerdict`, { winner: winner.name }, `${winner.name} wins!`);
      detail = outcome.tied
        ? ScContestCard.#localize("TieBroken", "Tie decided by the contest's rule")
        : ScContestCard.#margin(initiator.total, defender.total);
    }
    return `
      <div class="sc-ma-contest-duel-verdict">
        <i class="fa-solid ${icon}" inert></i>
        <strong>${ScContestCard.#escape(text)}</strong>
        ${detail ? `<span>${ScContestCard.#escape(detail)}</span>` : ""}
      </div>
    `;
  }

  /**
   * By how much the winner won, where that is a whole number: it is then true
   * both to the rolls and to the totals shown. A fractional one is not stated.
   */
  static #margin(left, right) {
    const shown = Math.abs(ScContestCard.#whole(left) - ScContestCard.#whole(right));
    const exact = Math.abs(Number(left) - Number(right));
    const margin = Math.round(exact);
    if (margin && margin === shown && Math.abs(exact - margin) < RESIDUE) {
      return Constants.format(`${PREFIX}.Margin`, { margin }, `Margin: ${margin}`);
    }
    return shown === 0
      ? ScContestCard.#localize("MarginBelowOne", "Margin: less than 1")
      : "";
  }

  static async #breakdown(result) {
    const rolls = [];
    for (const [participant, opponent] of [[result.initiator, result.defender], [result.defender, result.initiator]]) {
      const breakdown = await ScContestCard.#renderRollBreakdown(participant.roll);
      if (breakdown) {
        const exact = ScContestCard.#exactTotal(participant, opponent);
        const total = exact ? ` <span>${ScContestCard.#escape(exact)}</span>` : "";
        rolls.push(`
          <div class="sc-ma-contest-duel-roll"${exact ? " data-exact" : ""}>
            <span class="sc-ma-contest-duel-roller">${ScContestCard.#escape(participant.name)}${total}</span>
            ${breakdown}
          </div>
        `);
      }
    }
    if (!rolls.length) {
      return "";
    }
    return `
      <details class="sc-ma-contest-duel-breakdown">
        <summary>${ScContestCard.#escape(ScContestCard.#localize("Breakdown", "Show rolls"))}</summary>
        ${rolls.join("")}
      </details>
    `;
  }

  /**
   * The exact total, which the rest of the card shows whole, or an empty string
   * where both are whole. Rounded for reading only while that keeps the sides
   * apart; the full number always does, as different totals never share one.
   */
  static #exactTotal({ total }, { total: otherTotal }) {
    if (Number.isInteger(Number(total)) && Number.isInteger(Number(otherTotal))) {
      return "";
    }
    const isAmbiguous = Number(total) !== Number(otherTotal)
      && ScContestCard.#decimal(total) === ScContestCard.#decimal(otherTotal);
    return String(isAmbiguous ? Number(total) : ScContestCard.#decimal(total));
  }

  static #decimal(value) {
    return Number(Number(value).toFixed(4));
  }

  static async #renderRollBreakdown(roll) {
    if (!roll) {
      return "";
    }
    if (typeof roll.render === "function") {
      try {
        const rendered = await roll.render();
        const html = ScContestCard.#renderedRollHtml(rendered);
        if (html) {
          return ScContestCard.#decorateRenderedRoll(html);
        }
      } catch (error) {
        Logger.warn("Could not render native contest roll breakdown.", error);
      }
    }

    const rollTotal = Number(roll.total);
    const part = ScContestCard.#rollTooltipPart(roll);
    if (!part && !Number.isFinite(rollTotal)) {
      return "";
    }

    return `
      <div class="dice-roll sc-ma-contest-dice-roll expanded">
        <div class="dice-result">
          ${roll.formula ? `<div class="dice-formula">${ScContestCard.#escape(roll.formula)}</div>` : ""}
          <div class="dice-tooltip-collapser">
            <div class="dice-tooltip">
              ${part ?? ""}
            </div>
          </div>
          <h4 class="dice-total">${ScContestCard.#escape(Number.isFinite(rollTotal) ? rollTotal : "")}</h4>
        </div>
      </div>
    `;
  }

  static #renderedRollHtml(rendered) {
    if (typeof rendered === "string") {
      return rendered;
    }
    if (typeof rendered?.outerHTML === "string") {
      return rendered.outerHTML;
    }
    if (typeof rendered?.[0]?.outerHTML === "string") {
      return rendered[0].outerHTML;
    }
    return "";
  }

  static #decorateRenderedRoll(html) {
    const markup = String(html ?? "");
    const decorated = markup.replace(
      /<div\s+class=(["'])dice-roll([^"']*)\1([^>]*)>/,
      (_match, quote, classes, attributes) => {
        const classList = ScContestCard.#safeClassList(`dice-roll ${classes} sc-ma-contest-dice-roll expanded`);
        const action = /\sdata-action=/.test(attributes) ? "" : ' data-action="expandRoll"';
        return `<div class=${quote}${classList}${quote}${attributes}${action}>`;
      }
    );
    if (decorated !== markup) {
      return decorated;
    }
    return `<div class="dice-roll sc-ma-contest-dice-roll expanded" data-action="expandRoll">${markup}</div>`;
  }

  static #rollTooltipPart(roll) {
    const breakdown = ScContestCard.#rollBreakdownEntries(roll);
    const rolls = [...breakdown.rolls];
    const rollTotal = Number(roll.total);
    const constant = Number.isFinite(breakdown.constant) ? ScContestCard.#decimal(breakdown.constant) : 0;

    if (constant) {
      const sign = constant < 0 ? "-" : "+";
      rolls.push({
        classes: "constant",
        result: `<span class="sign">${sign}</span>${ScContestCard.#escape(Math.abs(constant))}`
      });
    }
    if (!rolls.length && Number.isFinite(rollTotal)) {
      rolls.push({
        classes: "constant",
        result: ScContestCard.#escape(rollTotal)
      });
    }
    if (!rolls.length) {
      return "";
    }

    return `
      <section class="tooltip-part">
        <div class="dice">
          <ol class="dice-rolls">
            ${rolls.map(({ classes, result }) => `<li class="${ScContestCard.#escape(classes)}">${result}</li>`).join("")}
          </ol>
          <div class="total">
            <span class="value">${ScContestCard.#escape(Number.isFinite(rollTotal) ? rollTotal : "")}</span>
          </div>
        </div>
      </section>
    `;
  }

  static #rollBreakdownEntries(roll) {
    const terms = Array.isArray(roll?.terms) ? roll.terms : [];
    if (!terms.length) {
      return ScContestCard.#rollBreakdownFromDice(roll);
    }

    const entries = [];
    let signedDiceTotal = 0;
    let numericConstant = 0;
    let canResolveConstant = true;
    let operator = "+";

    for (const term of terms) {
      if (typeof term?.operator === "string") {
        if (term.operator === "+" || term.operator === "-") {
          operator = term.operator;
        } else {
          canResolveConstant = false;
        }
        continue;
      }

      const sign = operator === "-" ? -1 : 1;
      if (ScContestCard.#isDiceTerm(term)) {
        if (sign < 0) {
          entries.push({
            classes: "constant",
            result: '<span class="sign">-</span>'
          });
        }
        entries.push(...ScContestCard.#dieTooltipRolls(term));
        const dieTotal = ScContestCard.#dieTotal(term);
        if (Number.isFinite(dieTotal)) {
          signedDiceTotal += sign * dieTotal;
        } else {
          canResolveConstant = false;
        }
      } else if (ScContestCard.#isNumericTerm(term)) {
        const value = ScContestCard.#numericTermValue(term);
        if (Number.isFinite(value)) {
          numericConstant += sign * value;
        } else {
          canResolveConstant = false;
        }
      }
    }

    const rollTotal = Number(roll?.total);
    const constant = canResolveConstant ? numericConstant : NaN;
    if (!entries.length && Number.isFinite(rollTotal)) {
      return { rolls: [], constant: rollTotal };
    }
    return { rolls: entries, constant };
  }

  static #rollBreakdownFromDice(roll) {
    const dice = ScContestCard.#rollDiceTerms(roll);
    const rolls = dice.flatMap((die) => ScContestCard.#dieTooltipRolls(die));
    const diceTotal = dice
      .map((die) => ScContestCard.#dieTotal(die))
      .filter(Number.isFinite)
      .reduce((total, value) => total + value, 0);
    const rollTotal = Number(roll?.total);
    const constant = Number.isFinite(rollTotal) ? rollTotal - diceTotal : NaN;
    return { rolls, constant };
  }

  static #dieTooltipRolls(die) {
    if (typeof die?.getTooltipData === "function") {
      const tooltip = die.getTooltipData();
      if (Array.isArray(tooltip?.rolls)) {
        return tooltip.rolls.map((roll) => ({
          classes: ScContestCard.#safeClassList(`roll ${roll?.classes ?? ScContestCard.#dieClass(die)}`),
          result: ScContestCard.#escape(roll?.result ?? "")
        }));
      }
    }

    const results = Array.isArray(die?.results) ? die.results : [];
    return results.map((result) => ({
      classes: ScContestCard.#safeClassList([
        "roll",
        ScContestCard.#dieClass(die),
        result?.discarded || result?.active === false ? "discarded" : "",
        result?.rerolled ? "rerolled" : "",
        result?.exploded ? "exploded" : ""
      ].filter(Boolean).join(" ")),
      result: ScContestCard.#escape(result?.result ?? result?.value ?? "")
    }));
  }

  static #rollDiceTerms(roll) {
    const dice = Array.isArray(roll?.dice) ? roll.dice : [];
    const terms = Array.isArray(roll?.terms) ? roll.terms.filter((term) => Array.isArray(term?.results)) : [];
    return dice.length ? dice : terms;
  }

  static #isDiceTerm(term) {
    return Array.isArray(term?.results) || typeof term?.getTooltipData === "function";
  }

  static #isNumericTerm(term) {
    return Number.isFinite(Number(term?.number ?? term?.total));
  }

  static #numericTermValue(term) {
    return Number(term?.number ?? term?.total);
  }

  static #dieTotal(die) {
    const directTotal = Number(die?.total);
    if (Number.isFinite(directTotal)) {
      return directTotal;
    }
    const results = Array.isArray(die?.results) ? die.results : [];
    const active = results.filter((result) => result?.active !== false && !result?.discarded && !result?.rerolled);
    const values = active
      .map((result) => Number(result?.result ?? result?.value))
      .filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) : NaN;
  }

  static #dieClass(die) {
    const faces = Number(die?.faces);
    if (Number.isFinite(faces)) {
      return `basicdie d${faces}`;
    }
    return "basicdie";
  }

  static #configLabel(config, key) {
    return config?.label ? game.i18n.localize(config.label) : String(key ?? "").toUpperCase();
  }

  static #systemLabel(key, fallback) {
    const label = game?.i18n?.localize?.(key);
    return label && label !== key ? label : fallback;
  }

  /**
   * A total as shown: rounded down, as D&D does. The contest is decided on the
   * exact totals, so two that read the same may still have a winner.
   */
  static #whole(total) {
    // Residue must not cost a point: 2.9999999999999996 is meant to be 3.
    return Math.floor(Number(total) + RESIDUE);
  }

  static #localize(key, fallback) {
    return Constants.localize(`${PREFIX}.${key}`, fallback);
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

  static #safeClassList(value) {
    return String(value ?? "")
      .split(/\s+/)
      .map((part) => part.replace(/[^a-zA-Z0-9_-]/g, ""))
      .filter(Boolean)
      .join(" ");
  }
}
