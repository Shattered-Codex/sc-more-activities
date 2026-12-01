import test from "node:test";
import assert from "node:assert/strict";

globalThis.game = { i18n: { localize: (key) => key } };
globalThis.CONFIG = {
  DND5E: {
    abilities: {
      str: { label: "Strength", icon: "strength.svg" },
      dex: { label: "Dexterity", icon: "dexterity.svg" }
    },
    skills: { ath: { label: "Athletics", icon: "athletics.webp" } }
  }
};

const { ScContestCard } = await import("../../scripts/activities/contest/ScContestCard.js");

const plus = { operator: "+" };

/** Like a Foundry die, its total adds what its active results count as, unless a modifier says otherwise. */
function dieTerm(entries, { faces = 20, number = entries.length, total } = {}) {
  const results = entries.map((entry) => (typeof entry === "number" ? { result: entry, active: true } : entry));
  const sum = results.reduce((value, result) => value + (result.active ? result.count ?? result.result : 0), 0);
  return { faces, number, results, total: total ?? sum };
}

function makeRoll(terms, extra = {}) {
  return { terms, dice: terms.filter((term) => term.results), ...extra };
}

const d20 = (face, extra = {}) => makeRoll([dieTerm([face])], extra);

function makeResult({ outcome, initiator = {}, defender = {}, ...rest } = {}) {
  return {
    activity: { item: { name: "Grapple", img: "net.svg" } },
    attempt: 0,
    outcome: outcome ?? { result: "initiator", winner: "initiator", tied: false },
    initiator: {
      name: "Anna",
      image: "anna.webp",
      total: 19,
      roll: d20(14),
      ability: "str",
      config: { rollType: "skill", skill: "ath" },
      ...initiator
    },
    defender: {
      name: "Bruno",
      image: "bruno.webp",
      total: 12,
      roll: d20(8),
      ability: "dex",
      config: { rollType: "saving-throw", ability: "dex" },
      ...defender
    },
    ...rest
  };
}

const sideOf = (html, role) => html.match(new RegExp(`data-role="${role}"[\\s\\S]*?sc-ma-contest-duel-test[\\s\\S]*?</div>`))[0];

test("each side shows the test it rolled, with the system icon", async () => {
  const html = await ScContestCard.render(makeResult());
  const initiator = sideOf(html, "initiator");
  const defender = sideOf(html, "defender");

  assert.match(html, /Grapple/);
  assert.match(initiator, /Athletics/);
  assert.match(initiator, /Skill · Strength/);
  assert.match(initiator, /athletics\.webp/);
  assert.match(defender, /Dexterity/);
  assert.match(defender, /Saving throw/);
  assert.match(defender, /dexterity\.svg/);
});

test("the winner is marked and named with the margin", async () => {
  const html = await ScContestCard.render(makeResult());
  assert.match(html, /data-role="initiator" data-standing="winner"/);
  assert.match(html, /data-role="defender" data-standing="loser"/);
  assert.equal(html.match(/sc-ma-contest-duel-crown/g).length, 1);
  assert.match(html, /Anna wins!/);
  assert.match(html, /Margin: 7/);
});

test("a tie has no winner, and a tie the rule decides names one", async () => {
  const tie = await ScContestCard.render(makeResult({ outcome: { result: "tie", winner: null, tied: true } }));
  assert.doesNotMatch(tie, /sc-ma-contest-duel-crown/);
  assert.match(tie, /No winner\./);

  const broken = await ScContestCard.render(makeResult({ outcome: { result: "defender", winner: "defender", tied: true } }));
  assert.match(broken, /Bruno wins!/);
  assert.match(broken, /Tie decided/);
  assert.doesNotMatch(broken, /Margin/);
});

test("the natural die, modifier and advantage are shown", async () => {
  const html = await ScContestCard.render(makeResult({
    initiator: { total: 23, roll: d20(20, { hasAdvantage: true }) },
    defender: { total: 0, roll: d20(1, { hasDisadvantage: true }) }
  }));
  const initiator = sideOf(html, "initiator");
  const defender = sideOf(html, "defender");
  assert.match(initiator, /data-natural="max"/);
  assert.match(initiator, /\+ 3/);
  assert.match(initiator, /aria-label="Advantage"/);
  assert.match(defender, /data-natural="min"/);
  assert.match(defender, /− 1/);
  assert.match(defender, /aria-label="Disadvantage"/);
});

test("only a d20 that truly shows 20 or 1 counts as natural", async () => {
  const summary = async (roll, total) => {
    const html = await ScContestCard.render(makeResult({ initiator: { roll, total } }));
    return sideOf(html, "initiator").match(/<span class="sc-ma-contest-duel-die"[\s\S]*?<\/strong>/)?.[0] ?? null;
  };
  const natural = /data-natural/;

  // Two d20s adding up to 20, as one term or two: no single die to show.
  assert.equal(await summary(makeRoll([dieTerm([12, 8])]), 20), null);
  assert.equal(await summary(makeRoll([dieTerm([12]), plus, dieTerm([8])]), 20), null);
  // A d20 that is multiplied, or that does not lead the formula.
  assert.equal(await summary(makeRoll([dieTerm([10]), { operator: "*" }, { number: 2 }]), 20), null);
  assert.equal(await summary(makeRoll([{ number: 30 }, { operator: "-" }, dieTerm([20])]), 10), null);
  assert.equal(await summary(makeRoll([dieTerm([20], { number: -1 })]), -20), null);

  // Margins (1d20ms<30, 1d20ms10) and success counts (1d20cs>=1): the term's total is not the die,
  // even where the two happen to match (40 minus a 20).
  for (const [options, total] of [[{ marginFailure: 30 }, 10], [{ marginSuccess: 10 }, 10], [{ marginFailure: 40 }, 20]]) {
    assert.equal(await summary(makeRoll([{ ...dieTerm([20], { total }), options }]), total), null);
  }
  assert.equal(await summary(makeRoll([dieTerm([20], { total: 10 })]), 10), null);
  assert.equal(await summary(makeRoll([dieTerm([{ result: 1, active: true, count: 1, success: true }])]), 1), null);

  // Advantage keeps one die; the dropped 20 is not it.
  const kept = await summary(makeRoll([dieTerm([
    { result: 20, active: false, discarded: true },
    { result: 7, active: true }
  ])]), 12);
  assert.match(kept, /<strong>7</);
  assert.doesNotMatch(kept, natural);

  // Raised or lowered to a limit: shown as it counts, never as natural.
  for (const [result, count] of [[1, 10], [3, 20], [20, 18]]) {
    const limited = await summary(makeRoll([dieTerm([{ result, count, active: true, rerolled: true }])]), count + 2);
    assert.match(limited, new RegExp(`<strong>${count}<`));
    assert.doesNotMatch(limited, natural);
  }

  const blessed = await summary(makeRoll([dieTerm([20]), plus, dieTerm([4], { faces: 4 })]), 24);
  assert.match(blessed, /data-natural="max"/);
});

test("a formula without a d20 shows its total alone", async () => {
  const html = await ScContestCard.render(makeResult({
    initiator: { roll: makeRoll([dieTerm([4, 3], { faces: 6 })]), ability: null, config: { rollType: "custom", formula: "2d6 + 3" } }
  }));
  const initiator = sideOf(html, "initiator");
  assert.match(initiator, /2d6 \+ 3/);
  assert.doesNotMatch(initiator, /sc-ma-contest-duel-die/);
});

test("a fractional total is whole in the summary and exact in the details, with its dice", async () => {
  const roll = d20(14, { total: 14 + 10 / 3, formula: "1d20 + 10 / 3", render: async () => "<div>native breakdown</div>" });
  const html = await ScContestCard.render(makeResult({ initiator: { total: 14 + 10 / 3, roll } }));
  const [summary, details] = html.split("<details");

  assert.match(sideOf(summary, "initiator"), /duel-total">17</);
  assert.match(sideOf(summary, "initiator"), /\+ 3</);
  assert.doesNotMatch(summary, /\d\.\d|Margin/);
  assert.match(details, /native breakdown/);
  assert.match(details, /Anna <span>17\.3333</);
  assert.match(details, /Bruno <span>12</);
});

test("the details tell apart totals that read the same, also without the system's breakdown", async () => {
  const details = async (left, right) => (await ScContestCard.render(makeResult({
    initiator: { total: left, roll: d20(13, { total: left, formula: "a" }) },
    defender: { total: right, roll: d20(13, { total: right, formula: "b" }) }
  }))).split("<details")[1];

  const thirds = await details(20 / 3, 19 / 3);
  assert.match(thirds, /Anna <span>6\.6667</);
  assert.match(thirds, /Bruno <span>6\.3333</);
  assert.match(thirds, /class="dice-total">6\.666666/);
  assert.match(thirds, /13/);

  // Whatever the size of the difference, the two totals never read the same.
  for (const [left, right] of [
    [6.00001, 6.00002],
    [6.001, 6.002],
    [6.00000000000001, 6.00000000000002],
    [0.1 + 0.2, 0.3],
    [3, 2.9999999999999996],
    [1e-9, 0],
    [18.5, 15.5]
  ]) {
    const html = await details(left, right);
    const shown = [...html.matchAll(/duel-roller">\w+ <span>([^<]*)</g)].map((match) => match[1]);
    assert.equal(shown.length, 2);
    assert.notEqual(shown[0], shown[1]);
    assert.equal(Number(shown[0]) > Number(shown[1]), left > right);
    assert.equal(html.match(/ data-exact/g).length, 2);
  }

  assert.doesNotMatch(await details(19, 12), / data-exact|duel-roller">\w+ <span>/);
});

test("totals that read the same never claim a margin of zero or a tie", async () => {
  const html = await ScContestCard.render(makeResult({
    initiator: { total: 17.9, roll: null },
    defender: { total: 17.1, roll: null }
  }));
  assert.match(sideOf(html, "initiator"), /duel-total">17</);
  assert.match(sideOf(html, "defender"), /duel-total">17</);
  assert.match(html, /Anna wins!/);
  assert.match(html, /Margin: less than 1</);
});

test("a margin is only stated where it is true to the rolls and to the totals shown", async () => {
  for (const [left, right, totals, margin] of [
    [19, 12, [19, 12], "7"],
    [-1, -2, [-1, -2], "1"],
    [18.5, 15.5, [18, 15], "3"],
    [18.2, 15.2, [18, 15], "3"],
    [-0.5, -2.5, [-1, -3], "2"],
    [18, 17.99, [18, 17], null],
    [17.3333, 13.6667, [17, 13], null],
    [17.9, 17.1, [17, 17], "less than 1"],
    [0.1 + 0.2, 0.3, [0, 0], "less than 1"]
  ]) {
    const html = await ScContestCard.render(makeResult({
      initiator: { total: left, roll: null },
      defender: { total: right, roll: null }
    }));
    assert.deepEqual([...html.matchAll(/duel-total">([^<]*)</g)].map((match) => Number(match[1])), totals);
    assert.equal(html.match(/Margin: ([^<]*)</)?.[1] ?? null, margin);
    assert.match(html, /Anna wins!/);
  }
});

test("a whole total keeps the system's own breakdown", async () => {
  const roll = d20(14, { total: 19, formula: "1d20 + 5", render: async () => '<div class="dice-roll">native</div>' });
  assert.match(await ScContestCard.render(makeResult({ initiator: { total: 19, roll } })), /native/);
});

test("each side takes its user's colour, and anything but a colour is ignored", async () => {
  const html = await ScContestCard.render(makeResult({ initiator: { color: "#12aB9f" }, defender: { color: "#cc2829" } }));
  assert.match(html, /style="--sc-ma-duel-initiator: #12aB9f; --sc-ma-duel-defender: #cc2829"/);

  const bad = await ScContestCard.render(makeResult({
    initiator: { color: 'red" onclick="x' },
    defender: { color: null }
  }));
  assert.doesNotMatch(bad, /style=|onclick/);
});

test("a rerolled tie is noted", async () => {
  assert.match(await ScContestCard.render(makeResult({ attempt: 1 })), /Tie rerolled/);
  assert.doesNotMatch(await ScContestCard.render(makeResult()), /Tie rerolled/);
});

test("names, formulas, images and a relayed ability cannot inject markup", async () => {
  const evil = '"><script>x</script>';
  const html = await ScContestCard.render(makeResult({
    activity: { item: { name: evil, img: evil } },
    initiator: { name: evil, image: evil, ability: evil },
    defender: { name: evil, config: { rollType: "custom", formula: evil } }
  }));
  assert.doesNotMatch(html, /<script>/i);
});
