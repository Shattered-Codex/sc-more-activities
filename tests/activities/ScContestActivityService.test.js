import test from "node:test";
import assert from "node:assert/strict";

const notices = [];
globalThis.ui = {
  notifications: {
    info(message) { notices.push(["info", message]); },
    warn(message) { notices.push(["warn", message]); },
    error(message) { notices.push(["error", message]); }
  }
};
let nextId = 0;
globalThis.foundry = { utils: { randomID: () => `id${nextId += 1}` } };
globalThis.CONFIG = { queries: {} };
globalThis.canvas = { tokens: { controlled: [] }, scene: null };
globalThis.ChatMessage = {
  created: [],
  getSpeaker: ({ actor }) => ({ actor: actor?.id }),
  async create(data) { this.created.push({ ...data, author: game.user.id }); }
};
globalThis.Roll = class {
  constructor(total) { this.total = total; }
  toJSON() { return { total: this.total }; }
  static fromJSON(json) { return new Roll(JSON.parse(json).total); }
};

const { ScContestActivityService } = await import("../../scripts/activities/contest/ScContestActivityService.js");
const { ScContestSenderCheck } = await import("../../scripts/activities/contest/ScContestSenderCheck.js");
const { ScContestQuery } = await import("../../scripts/activities/contest/ScContestQuery.js");
const { ScContestRollRelay } = await import("../../scripts/activities/contest/ScContestRollRelay.js");
ScContestSenderCheck.HIDDEN_WAIT_MS = 5;
ScContestActivityService.registerQueries();

// The simulated clients share one module, while a real one only knows the requests it opened itself.
const openedBy = new Map();
const { open } = ScContestSenderCheck;
ScContestSenderCheck.open = (...args) => {
  const ticket = open(...args);
  openedBy.set(ticket.token, game.user.id);
  return ticket;
};

const QUERY_ID = "sc-more-activities.contestRoll";
const CONFIRM_ID = "sc-more-activities.contestConfirm";
const documents = new Map();
globalThis.fromUuid = async (uuid) => documents.get(uuid) ?? null;

let prompts = [];
let generation = 14;

/** A confirmation as the server passes it: no reply in time is an error. */
async function confirmLikeServer(id, sent, user, asker) {
  const timeout = new Promise((_resolve, reject) => { setTimeout(() => reject(new Error("timed out")), 10); });
  if (openedBy.get(sent.token) !== id) {
    return timeout;
  }
  game.user = user;
  const reply = CONFIG.queries[CONFIRM_ID](sent, {});
  game.user = asker;
  const value = await Promise.race([reply, timeout]);
  timeout.catch(() => {});
  return JSON.parse(JSON.stringify(value));
}

function makeUser(id, { isGM = false, active = true } = {}) {
  return {
    id,
    name: id,
    isGM,
    active,
    character: null,
    targets: new Set(),
    async query(name, payload, options) {
      const sender = game.user;
      const sent = JSON.parse(JSON.stringify(payload));
      if (name === CONFIRM_ID) {
        return confirmLikeServer(id, sent, this, sender);
      }
      game.user = this;
      try {
        return JSON.parse(JSON.stringify(await CONFIG.queries[name](
          sent,
          generation >= 14 ? { ...options, user: sender } : { ...options }
        )));
      } finally {
        game.user = sender;
      }
    }
  };
}

function makeActor(id, owners, totals) {
  const actor = {
    id,
    uuid: `Actor.${id}`,
    documentName: "Actor",
    name: id,
    img: `${id}.webp`,
    get isOwner() { return this.testUserPermission(game.user, "OWNER"); },
    testUserPermission: (user) => user.isGM || owners.includes(user.id),
    getActiveTokens: () => [],
    async rollAbilityCheck() {
      prompts.push([id, game.user.id]);
      const total = totals.shift();
      return total === null ? null : [new Roll(total)];
    }
  };
  documents.set(actor.uuid, actor);
  return actor;
}

function setup({ as, users, initiator, defender, contest = {} }) {
  prompts = [];
  generation = 14;
  notices.length = 0;
  ChatMessage.created.length = 0;
  documents.clear();

  const attacker = makeActor("attacker", initiator.owners, [...initiator.totals]);
  const target = makeActor("target", defender.owners, [...defender.totals]);
  const collection = new Map(users.map((user) => [user.id, user]));
  globalThis.game = {
    user: collection.get(as),
    release: { get generation() { return generation; } },
    users: {
      [Symbol.iterator]: () => users[Symbol.iterator](),
      get: (id) => collection.get(id),
      get activeGM() { return users.find((user) => user.isGM && user.active) ?? null; }
    }
  };
  const token = { name: "target", uuid: "Scene.s.Token.target", actor: target };
  documents.set(token.uuid, token);
  game.user.targets = new Set([token]);

  const activity = {
    id: "contest",
    uuid: "Actor.attacker.Item.i.Activity.contest",
    type: "sc-contest",
    actor: attacker,
    item: { actor: attacker },
    contest: {
      targetSource: "target",
      tiePolicy: "tie",
      initiator: { rollType: "ability-check", ability: "str" },
      defender: { rollType: "ability-check", ability: "dex" },
      ...contest
    }
  };
  documents.set(activity.uuid, activity);
  return { activity, attacker, target };
}

const party = () => [makeUser("gm", { isGM: true }), makeUser("anna"), makeUser("bruno")];

test("two player characters are each prompted on their own client", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [18] },
    defender: { owners: ["bruno"], totals: [12] }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
  assert.equal(result.outcome.winner, "initiator");
  assert.equal(result.initiator.roll.total, 18);
  assert.equal(result.defender.roll.total, 12);
  assert.equal(result.defender.actor.uuid, "Actor.target");
  assert.deepEqual(ChatMessage.created.map((message) => message.author), ["anna"]);
});

test("a player against an NPC keeps their own prompt and the GM rolls the NPC", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [9] },
    defender: { owners: [], totals: [15] }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "gm"]]);
  assert.equal(result.outcome.winner, "defender");
});

test("a contest started by the GM prompts the connected owners", async () => {
  const { activity } = setup({
    as: "gm",
    users: party(),
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
});

test("the GM rolls for a player who is disconnected", async () => {
  const users = party();
  users[2].active = false;
  const { activity } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "gm"]]);
});

test("the assigned player rolls before another owner of a shared actor", async () => {
  const users = party();
  const { activity, target } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["anna", "bruno"], totals: [11] }
  });
  users[2].character = target;
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
});

for (const linked of [true, false]) {
  test(`the assigned player rolls for ${linked ? "a linked" : "an unlinked"} token, with the token's own actor`, async () => {
    const users = party();
    const { activity, target } = setup({
      as: "gm",
      users,
      initiator: { owners: [], totals: [10] },
      defender: { owners: ["anna", "bruno"], totals: [11] }
    });
    const character = { uuid: "Actor.target" };
    users[2].character = character;
    if (!linked) {
      target.uuid = "Scene.s.Token.target.Actor.target";
      target.token = { baseActor: character };
    }
    const result = await ScContestActivityService.execute(activity);

    assert.deepEqual(prompts, [["attacker", "gm"], ["target", "bruno"]]);
    assert.equal(result.defender.actor, target);
  });
}

test("an unlinked token whose base actor is gone still reaches an owner", async () => {
  const { activity, target } = setup({
    as: "gm",
    users: party(),
    initiator: { owners: [], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  target.uuid = "Scene.s.Token.target.Actor.target";
  target.token = { baseActor: null };
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "gm"], ["target", "bruno"]]);
});

test("an assigned player who does not own the token is not prompted", async () => {
  const users = party();
  const { activity, target } = setup({
    as: "gm",
    users,
    initiator: { owners: [], totals: [10] },
    defender: { owners: ["anna"], totals: [11] }
  });
  const character = { uuid: "Actor.target" };
  users[2].character = character;
  target.uuid = "Scene.s.Token.target.Actor.target";
  target.token = { baseActor: character };
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "gm"], ["target", "anna"]]);
});

test("a player who owns both unassigned participants rolls them locally", async () => {
  const { activity } = setup({
    as: "bruno",
    users: party(),
    initiator: { owners: ["anna", "bruno"], totals: [10] },
    defender: { owners: ["anna", "bruno"], totals: [11] }
  });
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "bruno"], ["target", "bruno"]]);
});

test("nobody rolls when a participant has no connected user", async () => {
  const users = party();
  users[0].active = false;
  const { activity } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: [], totals: [11] }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.equal(result.canceled, true);
  assert.deepEqual(prompts, []);
  assert.deepEqual(notices, [["warn", "No connected user can roll for target."]]);
});

test("a canceled remote prompt cancels the contest without a card", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [null] }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.equal(result.canceled, true);
  assert.equal(ChatMessage.created.length, 0);
});

test("a failed request reports the actor and cancels the contest", async () => {
  const users = party();
  users[2].query = async () => { throw new Error("timed out"); };
  const { activity } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.equal(result.canceled, true);
  assert.ok(notices.some(([level, text]) => level === "warn" && text.includes("target: timed out")));
  assert.equal(ChatMessage.created.length, 0);
});

test("a contest is decided on the exact totals, whatever the tie rule favours", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [17.9] },
    defender: { owners: ["bruno"], totals: [17.1] },
    contest: { tiePolicy: "defender" }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual([result.initiator.total, result.defender.total], [17.9, 17.1]);
  assert.deepEqual([result.outcome.winner, result.outcome.tied], ["initiator", false]);
});

for (const [name, { offline = [], owners, assigned = null }, expected] of [
  ["the player who owns it", { owners: ["bruno"] }, "bruno"],
  ["the GM, for an actor no player owns", { owners: [] }, "gm"],
  ["its player even while disconnected", { owners: ["bruno"], offline: ["bruno"] }, "bruno"],
  ["the assigned player before another owner", { owners: ["anna", "bruno"], assigned: "bruno" }, "bruno"],
  ["the assigned player even while disconnected", { owners: ["anna", "bruno"], assigned: "bruno", offline: ["bruno"] }, "bruno"],
  ["a connected owner before a disconnected one", { owners: ["anna", "bruno"], offline: ["anna"] }, "bruno"]
]) {
  test(`a side is coloured by ${name}`, async () => {
    const users = party();
    const { activity, target } = setup({
      as: "gm",
      users,
      initiator: { owners: [], totals: [10] },
      defender: { owners, totals: [11] }
    });
    for (const user of users) {
      user.color = { css: `#${user.id}` };
      user.active = !offline.includes(user.id);
      user.character = user.id === assigned ? target : null;
    }
    const result = await ScContestActivityService.execute(activity);

    assert.equal(result.defender.color, `#${expected}`);
    assert.equal(result.initiator.color, "#gm");
  });
}

test("a reroll prompts the same clients again", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [10, 14] },
    defender: { owners: ["bruno"], totals: [10, 12] },
    contest: { tiePolicy: "reroll" }
  });
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual(prompts.map(([, user]) => user), ["anna", "bruno", "anna", "bruno"]);
  assert.equal(result.attempt, 1);
  assert.equal(result.outcome.winner, "initiator");
});

test("the GM rolls when the defender's player leaves during the initiator's roll", async () => {
  const users = party();
  const { activity, attacker } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  const roll = attacker.rollAbilityCheck;
  attacker.rollAbilityCheck = async function () {
    users[2].active = false;
    return roll.call(this);
  };
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "gm"]]);
  assert.equal(result.outcome.winner, "defender");
});

test("a reroll goes to whoever is connected by then", async () => {
  const users = party();
  const { activity, target } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10, 14] },
    defender: { owners: ["bruno"], totals: [10, 12] },
    contest: { tiePolicy: "reroll" }
  });
  const roll = target.rollAbilityCheck;
  target.rollAbilityCheck = async function () {
    users[2].active = false;
    return roll.call(this);
  };
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts.map(([, user]) => user), ["anna", "bruno", "anna", "gm"]);
});

test("a contest is canceled, without a card, when nobody is left to roll", async () => {
  const users = party();
  users[0].active = false;
  const { activity, attacker } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  const roll = attacker.rollAbilityCheck;
  attacker.rollAbilityCheck = async function () {
    users[2].active = false;
    return roll.call(this);
  };
  const result = await ScContestActivityService.execute(activity);

  assert.equal(result.canceled, true);
  assert.equal(ChatMessage.created.length, 0);
  assert.deepEqual(notices, [["warn", "No connected user can roll for target."]]);
});

test("a self contest rolls both sides for the initiator", async () => {
  const { activity } = setup({
    as: "gm",
    users: party(),
    initiator: { owners: ["anna"], totals: [10, 12] },
    defender: { owners: ["bruno"], totals: [] },
    contest: { targetSource: "self" }
  });
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts, [["attacker", "anna"], ["attacker", "anna"]]);
});

test("a contest reaches the other client after its item is gone", async () => {
  const { activity, attacker } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  // Spent by its own use, by a chain or by a simultaneous use: no client can load it any more.
  attacker.items = new Map();
  documents.delete(activity.uuid);
  const result = await ScContestActivityService.execute(activity);

  assert.equal(result.outcome.winner, "defender");
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
});

const request = (overrides = {}) => ({
  initiatorUuid: "Actor.attacker",
  defenderUuid: "Scene.s.Token.target",
  role: "defender",
  participant: { rollType: "ability-check", ability: "dex" },
  ...overrides
});

function receiving(totals = [11]) {
  const users = [...party(), makeUser("carla")];
  setup({
    as: "bruno",
    users,
    initiator: { owners: ["anna"], totals: [] },
    defender: { owners: ["bruno"], totals }
  });
  const [gm, anna, , carla] = users;
  return { gm, anna, carla };
}

const refused = (payload, context) => assert.rejects(
  CONFIG.queries[QUERY_ID](payload, context),
  /not valid/
);

test("a request is refused unless its sender owns the initiator", async () => {
  const { gm, anna, carla } = receiving([11, 12]);

  await refused(request(), { user: carla });
  await refused(request({ initiatorUuid: "Actor.missing" }), { user: anna });
  await refused(request({ initiatorUuid: null }), { user: gm });
  assert.deepEqual(prompts, []);

  for (const [user, total] of [[anna, 11], [gm, 12]]) {
    const reply = await CONFIG.queries[QUERY_ID](request(), { user });
    assert.equal(JSON.parse(reply.roll).total, total);
  }
});

test("a request is refused unless this client may roll for the actor", async () => {
  const { anna } = receiving();

  await refused(request({ role: "initiator" }), { user: anna });
  await refused(request({ role: "constructor" }), { user: anna });
  await refused(request({ defenderUuid: "Scene.s.Token.missing" }), { user: anna });
  await refused(undefined, { user: anna });
  assert.deepEqual(prompts, []);
});

/** Records what each user is queried with, as the server passes it. */
function recordQueries(users) {
  const sent = [];
  for (const user of users) {
    const { query } = user;
    user.query = async function (name, payload, options) {
      const entry = { to: this.id, name, payload };
      sent.push(entry);
      entry.reply = await query.call(this, name, payload, options);
      return entry.reply;
    };
  }
  return sent;
}

test("on Foundry v13 a contest still reaches each player, who asks the sender to confirm it", async () => {
  for (const [as, expected] of [
    ["anna", [["bruno", QUERY_ID], ["anna", CONFIRM_ID]]],
    ["gm", [["anna", QUERY_ID], ["gm", CONFIRM_ID], ["bruno", QUERY_ID], ["gm", CONFIRM_ID]]]
  ]) {
    const users = party();
    const { activity } = setup({
      as,
      users,
      initiator: { owners: ["anna"], totals: [10] },
      defender: { owners: ["bruno"], totals: [11] }
    });
    generation = 13;
    const sent = recordQueries(users);
    const result = await ScContestActivityService.execute(activity);

    assert.equal(result.outcome.winner, "defender");
    assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
    assert.deepEqual(sent.map(({ to, name }) => [to, name]), expected);
    for (const { name, payload } of sent) {
      assert.deepEqual(Object.keys(payload).sort(), name === QUERY_ID ? ["requestUserId", "token"] : ["token"]);
    }
  }
});

test("on Foundry v13 a canceled prompt cancels the contest", async () => {
  const { activity } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [15] },
    defender: { owners: ["bruno"], totals: [null] }
  });
  generation = 13;
  assert.equal((await ScContestActivityService.execute(activity)).canceled, true);
  assert.equal(ChatMessage.created.length, 0);
});

/** Runs `during` on Bruno's client while Anna's request to him is open, with the ticket he received. */
async function whileOpen(during, { fail = false } = {}) {
  const users = [...party(), makeUser("carla")];
  const { activity } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [11, 12] }
  });
  generation = 13;
  const bruno = users[2];
  const { query } = bruno;
  let ticket = null;
  let failure = null;
  bruno.query = async function (name, payload, options) {
    ticket = payload;
    game.user = bruno;
    // The service handles a failed query, so a failed assertion is kept for after it.
    await during(payload, users).catch((error) => { failure = error; });
    game.user = users[1];
    if (fail) throw new Error("has disconnected");
    return query.call(this, name, payload, options);
  };
  const result = await ScContestActivityService.execute(activity);
  if (failure) throw failure;
  return { result, ticket, users };
}

/** The query gets no reply, and opens no prompt. */
async function ignored(payload) {
  const before = prompts.length;
  const pending = Symbol("pending");
  const later = new Promise((resolve) => { setTimeout(() => resolve(pending), 40); });
  assert.equal(await Promise.race([CONFIG.queries[QUERY_ID](payload, {}), later]), pending);
  assert.equal(prompts.length, before);
}

const asks = (payload) => CONFIG.queries[QUERY_ID](payload, {});

test("on Foundry v13 nobody can act on another's request, not even while it is open", async () => {
  const { result } = await whileOpen(async (ticket) => {
    // Claiming to be its sender or the GM, with a full request and any token but the real one.
    for (const requestUserId of ["anna", "gm"]) {
      for (const token of ["guess", "constructor", "", undefined, null, {}]) {
        await ignored({ ...request(), requestUserId, token });
      }
      await ignored({ ...request(), requestUserId });
    }
    // The real token under another name, though only Anna and Bruno ever see it.
    await ignored({ ...ticket, requestUserId: "carla" });
    await ignored({ ...ticket, requestUserId: "gm" });
    await ignored({ ...ticket, requestUserId: "missing" });
    await ignored(undefined);
    assert.deepEqual(prompts, [["attacker", "anna"]]);
  });
  assert.equal(result.defender.total, 11);
});

test("on Foundry v13 a request confirmed for one user is refused by another", async () => {
  await whileOpen(async (ticket, users) => {
    game.user = users[0];
    await ignored(ticket);
    assert.deepEqual(prompts, [["attacker", "anna"]]);
  }, { fail: true });
});

test("on Foundry v13 what is carried out is what the sender confirms, not what the query says", async () => {
  await whileOpen(async (ticket) => {
    const reply = await asks({ ...ticket, ...request({ role: "initiator", participant: { rollType: "nope" } }) });
    assert.equal(JSON.parse(reply.roll).total, 11);
  }, { fail: true });
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
});

test("on Foundry v13 two tabs of the player who rolls open one prompt, and the other keeps quiet", async () => {
  await whileOpen(async (ticket) => {
    const replies = [asks(ticket), asks(ticket)].map((reply) => reply.then((value) => JSON.parse(value.roll).total));
    const quiet = new Promise((resolve) => { setTimeout(() => resolve("quiet"), 60); });
    const settled = await Promise.all(replies.map((reply) => Promise.race([reply, quiet])));
    assert.deepEqual(settled.map(String).sort(), ["11", "quiet"]);
    // What the server takes, the first reply, is the roll.
    assert.equal(await Promise.race(replies), 11);
  }, { fail: true });
  assert.deepEqual(prompts, [["attacker", "anna"], ["target", "bruno"]]);
});

test("on Foundry v13 a hidden tab leaves the prompt to a visible one", async () => {
  await whileOpen(async (ticket) => {
    globalThis.document = { hidden: true };
    const hidden = asks(ticket).then(() => "hidden");
    globalThis.document = { hidden: false };
    try {
      assert.equal(await Promise.race([hidden, asks(ticket).then(() => "visible")]), "visible");
    } finally {
      delete globalThis.document;
    }
  }, { fail: true });
  assert.equal(prompts.length, 2);
});

test("on Foundry v13 a hidden tab alone still prompts", async () => {
  globalThis.document = { hidden: true };
  try {
    const { result } = await whileOpen(async () => {});
    assert.equal(result.defender.total, 11);
  } finally {
    delete globalThis.document;
  }
});

/** Runs with deadlines short enough to wait for. */
async function withShortDeadlines(run) {
  const saved = [ScContestRollRelay.QUERY_TIMEOUT, ScContestSenderCheck.CONFIRM_TIMEOUT, ScContestQuery.GRACE_MS];
  [ScContestRollRelay.QUERY_TIMEOUT, ScContestSenderCheck.CONFIRM_TIMEOUT, ScContestQuery.GRACE_MS] = [15, 15, 5];
  try {
    return await run();
  } finally {
    [ScContestRollRelay.QUERY_TIMEOUT, ScContestSenderCheck.CONFIRM_TIMEOUT, ScContestQuery.GRACE_MS] = saved;
  }
}

for (const version of [13, 14]) {
  test(`on Foundry v${version} a contest whose roller loses their connection comes to an end`, async () => {
    await withShortDeadlines(async () => {
      const users = party();
      const { activity } = setup({
        as: "anna",
        users,
        initiator: { owners: ["anna"], totals: [10] },
        defender: { owners: ["bruno"], totals: [11] }
      });
      generation = version;
      let ticket = null;
      users[2].query = (_name, payload) => {
        ticket = payload;
        return new Promise(() => {});
      };
      const result = await ScContestActivityService.execute(activity);

      assert.equal(result.canceled, true);
      assert.equal(ChatMessage.created.length, 0);
      assert.ok(notices.some(([level, text]) => level === "warn" && text.includes("No answer arrived in time")));
      if (version === 13) {
        // The request went with it: nothing is left to hand out.
        const quiet = new Promise((resolve) => { setTimeout(() => resolve("quiet"), 20); });
        assert.equal(await Promise.race([CONFIG.queries[CONFIRM_ID]({ token: ticket.token }), quiet]), "quiet");
      }
    });
  });
}

test("on Foundry v13 a confirmation that is never answered opens no prompt", async () => {
  await withShortDeadlines(async () => {
    const { anna } = receiving();
    generation = 13;
    anna.query = () => new Promise(() => {});
    assert.equal(await ScContestSenderCheck.verify({ requestUserId: "anna", token: "token" }), null);
    assert.deepEqual(prompts, []);
  });
});

test("a query that is answered leaves no timer behind", async () => {
  const before = process.getActiveResourcesInfo().filter((type) => type === "Timeout").length;
  assert.equal(await ScContestQuery.send({ query: async () => "reply" }, "name", {}, 60000), "reply");
  await assert.rejects(ScContestQuery.send({ query: async () => { throw new Error("no"); } }, "name", {}, 60000), /no/);
  assert.equal(process.getActiveResourcesInfo().filter((type) => type === "Timeout").length, before);
});

const denied = () => false;

for (const [name, { as, owners, deny, version }, expected] of [
  ["the GM rolls for a player who could not confirm it", { as: "gm", owners: ["bruno"], deny: ["bruno"], version: 13 }, "gm"],
  ["the GM is asked when a player contests such a player", { as: "anna", owners: ["bruno"], deny: ["bruno"], version: 13 }, "gm"],
  ["another owner rolls before the GM", { as: "gm", owners: ["anna", "bruno"], deny: ["anna"], version: 13 }, "bruno"],
  ["a player still rolls for themselves", { as: "bruno", owners: ["bruno"], deny: ["bruno"], version: 13 }, "bruno"],
  ["a player needs no permission to be asked on v14", { as: "gm", owners: ["bruno"], deny: ["bruno"], version: 14 }, "bruno"]
]) {
  test(`without QUERY_USER, ${name}`, async () => {
    const users = party();
    const { activity } = setup({
      as,
      users,
      initiator: { owners: [as], totals: [10] },
      defender: { owners, totals: [11] }
    });
    generation = version;
    for (const user of users.filter(({ id }) => deny.includes(id))) {
      user.hasPermission = denied;
    }
    const result = await ScContestActivityService.execute(activity);

    assert.deepEqual(prompts.at(-1), ["target", expected]);
    assert.equal(result.outcome.winner, "defender");
  });
}

for (const [name, { as = "anna", gms, version = 13 }, expected] of [
  ["a GM who could not confirm is passed over for one who can", { gms: { gm: false, assistant: true } }, "assistant"],
  ["the active GM is preferred when both can", { gms: { gm: true, assistant: true } }, "gm"],
  ["a disconnected GM is never the one passed to", { gms: { gm: false, assistant: null } }, null],
  ["nobody is asked when no GM could confirm", { gms: { gm: false, assistant: false } }, null],
  ["a GM who started the contest rolls without the permission", { as: "gm", gms: { gm: false, assistant: true } }, "gm"],
  ["on v14 the active GM is asked whatever their permission", { gms: { gm: false, assistant: true }, version: 14 }, "gm"]
]) {
  test(`for an NPC, ${name}`, async () => {
    const users = [...party(), makeUser("assistant", { isGM: true })];
    const { activity } = setup({
      as,
      users,
      initiator: { owners: as === "anna" ? ["anna"] : [], totals: [10] },
      defender: { owners: [], totals: [11] }
    });
    generation = version;
    for (const user of users) {
      user.color = { css: `#${user.id}` };
      if (user.id in gms) {
        user.active = gms[user.id] !== null;
        user.hasPermission = () => gms[user.id] === true;
      }
    }
    const result = await ScContestActivityService.execute(activity);

    if (expected) {
      assert.deepEqual(prompts.at(-1), ["target", expected]);
      // Whose colour a side takes has nothing to do with who may be queried.
      assert.equal(result.defender.color, "#gm");
    } else {
      assert.equal(result.canceled, true);
      assert.deepEqual(prompts, []);
      assert.deepEqual(notices, [["warn", "No connected user can roll for target."]]);
    }
  });
}

test("for an NPC, the world's active GM is asked before another GM listed first", async () => {
  const users = [makeUser("assistant", { isGM: true }), ...party()];
  const { activity } = setup({
    as: "anna",
    users,
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: [], totals: [11] }
  });
  Object.defineProperty(game.users, "activeGM", { value: users[1] });
  await ScContestActivityService.execute(activity);
  assert.deepEqual(prompts.at(-1), ["target", "gm"]);
});

for (const version of [13, 14]) {
  for (const [name, { as, allowed, owners }, expected] of [
    ["a player without QUERY_USER rolls both sides they own, though one is assigned to another", { as: "anna", allowed: false, owners: ["anna", "bruno"] }, "anna"],
    ["a player with it leaves that side to the assigned player", { as: "anna", allowed: true, owners: ["anna", "bruno"] }, "bruno"],
    ["a GM without it rolls what players own", { as: "gm", allowed: false, owners: ["bruno"] }, "gm"]
  ]) {
    test(`on Foundry v${version} ${name}`, async () => {
      const users = party();
      const { activity, target } = setup({
        as,
        users,
        initiator: { owners: [as], totals: [10] },
        defender: { owners, totals: [11] }
      });
      generation = version;
      users[2].character = target;
      game.user.hasPermission = () => allowed;
      const result = await ScContestActivityService.execute(activity);

      assert.deepEqual(prompts, [["attacker", as], ["target", expected]]);
      assert.equal(result.outcome.winner, "defender");
    });
  }
}

test("a player who may not query others is told before anyone rolls", async () => {
  for (const version of [13, 14]) {
    const users = party();
    const { activity } = setup({
      as: "anna",
      users,
      initiator: { owners: ["anna"], totals: [10] },
      defender: { owners: ["bruno"], totals: [11] }
    });
    generation = version;
    users[1].hasPermission = denied;
    const result = await ScContestActivityService.execute(activity);

    assert.equal(result.canceled, true);
    assert.deepEqual(prompts, []);
    assert.deepEqual(notices, [["warn", "You need the Query User permission to contest someone else's actor."]]);
  }
});

test("on Foundry v13 a player whose permission goes meanwhile says so at once", async () => {
  const { result } = await whileOpen(async (_ticket, users) => {
    users[2].hasPermission = () => false;
    users[1].query = async () => { throw new Error("no permission to query users"); };
  });
  assert.equal(result.canceled, true);
  assert.ok(notices.some(([level, text]) => level === "warn" && text.includes("no permission to query users")));
});

test("on Foundry v13 a request is closed once answered or failed", async () => {
  for (const fail of [false, true]) {
    const { ticket, users } = await whileOpen(async () => {}, { fail });
    const before = prompts.length;
    game.user = users[2];
    await ignored(ticket);
    assert.equal(prompts.length, before);
  }
});

test("on Foundry v13 a sender who does not own the initiator is refused, though confirmed", async () => {
  const users = [...party(), makeUser("carla")];
  setup({
    as: "carla",
    users,
    initiator: { owners: ["anna"], totals: [] },
    defender: { owners: ["bruno"], totals: [11] }
  });
  generation = 13;
  const ticket = ScContestSenderCheck.open(request(), "bruno");
  game.user = users[2];
  await refused(ticket);
  assert.deepEqual(prompts, []);
  ScContestSenderCheck.close(ticket);
});

test("on Foundry v13 a disconnected sender is refused without asking them", async () => {
  const { anna } = receiving();
  generation = 13;
  anna.active = false;
  anna.query = () => assert.fail("queried");
  await ignored({ requestUserId: "anna", token: "token" });
});

test("on Foundry v13 another tab of the sender never answers for the one that asked", async () => {
  receiving();
  const quiet = new Promise((resolve) => { setTimeout(() => resolve("quiet"), 40); });
  assert.equal(await Promise.race([CONFIG.queries[CONFIRM_ID]({ token: "elsewhere" }), quiet]), "quiet");
  assert.equal(await Promise.race([CONFIG.queries[CONFIRM_ID](), quiet]), "quiet");
});

test("on Foundry v14 the authenticated sender decides, whatever the request claims", async () => {
  const { carla } = receiving();
  await refused(request({ requestUserId: "gm" }), { user: carla });
  assert.deepEqual(prompts, []);
});

test("a malformed roll setup falls back to a supported roll", async () => {
  const { anna } = receiving();
  const reply = await CONFIG.queries[QUERY_ID](
    request({ participant: { rollType: "nope", ability: {} } }),
    { user: anna }
  );
  assert.equal(JSON.parse(reply.roll).total, 11);
});

test("the roll setup configured for each side reaches the client that rolls", async () => {
  const { activity, target } = setup({
    as: "anna",
    users: party(),
    initiator: { owners: ["anna"], totals: [10] },
    defender: { owners: ["bruno"], totals: [] },
    contest: { defender: { rollType: "skill", skill: "acr" } }
  });
  let rolled = null;
  target.rollSkill = async ({ skill }) => {
    rolled = [skill, game.user.id];
    // The player picked another ability for the skill in their dialog.
    return [Object.assign(new Roll(20), { data: { abilityId: "cha" } })];
  };
  const result = await ScContestActivityService.execute(activity);

  assert.deepEqual(rolled, ["acr", "bruno"]);
  assert.equal(result.defender.ability, "cha");
  assert.equal(result.defender.config.skill, "acr");
});

test("the query is registered under its existing id", () => {
  assert.equal(typeof CONFIG.queries[QUERY_ID], "function");
});
