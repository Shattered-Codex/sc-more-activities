import test from "node:test";
import assert from "node:assert/strict";

const { ActivityAvailabilityWriter } = await import("../../scripts/availability/ActivityAvailabilityWriter.js");
const { SETTINGS_KEYS } = await import("../../scripts/constants/SettingsKeys.js");
const { SettingsWriteQueue } = await import("../../scripts/support/SettingsWriteQueue.js");

const DISABLED = SETTINGS_KEYS.DISABLED_ACTIVITY_TYPES;

/**
 * One client's view of the world. `server` is the stored map every client
 * writes to; `cache` is this client's copy, refreshed only by its own writes,
 * which is how two clients come to build on different maps.
 */
function installClient({ self, activeGM, generation = 14, server = { map: {} }, vetoNext = false } = {}) {
  const queries = [];
  let veto = vetoNext;
  const cache = { map: { ...server.map } };
  globalThis.game = {
    user: self,
    users: {
      activeGM,
      // Every user handed to this client is known until a test deletes it.
      known: new Map(),
      get(id) {
        return this.known.get(id);
      }
    },
    release: { generation },
    i18n: { localize: (key) => key, format: (key) => key },
    settings: {
      get: (_module, key) => (key === DISABLED ? { ...cache.map } : undefined),
      async set(_module, key, value) {
        await Promise.resolve();
        if (veto) {
          veto = false;
          return { ...server.map };
        }
        server.map = { ...value };
        cache.map = { ...value };
        return { ...value };
      }
    }
  };
  if (activeGM && activeGM !== self) {
    activeGM.query = async (name, data, options) => {
      queries.push({ name, data, options });
      return activeGM.answer ? activeGM.answer(data) : { ok: true, reason: null };
    };
  }
  for (const user of [self, activeGM, ...pendingUsers.splice(0)].filter(Boolean)) {
    game.users.known.set(user.id, user);
  }
  return { server, cache, queries };
}

const canModifySettings = (permission) => permission === "SETTINGS_MODIFY";
const gm = (id, extra = {}) => remember({ id, isGM: true, active: true, can: canModifySettings, ...extra });

/** Users created before `installClient` are registered when it runs; later ones at once. */
const pendingUsers = [];
function remember(user) {
  if (globalThis.game?.users?.known) {
    globalThis.game.users.known.set(user.id, user);
  } else {
    pendingUsers.push(user);
  }
  return user;
}
// An Assistant GM: isGM in Foundry, but the world may withhold SETTINGS_MODIFY.
const assistant = (id) => gm(id, { can: () => false });

test("the active GM applies each GM's change to the map as it stands, so neither is lost", async () => {
  const active = gm("active");
  const { server } = installClient({ self: active, activeGM: active, server: { map: {} } });

  // Two GMs, each on a client that has not seen the other's change, send
  // only what they switched; the active GM applies both in turn.
  const [first, second] = await Promise.all([
    ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: gm("a") }),
    ActivityAvailabilityWriter.handleQuery({ changes: { scGrant: true } }, { user: gm("b") })
  ]);

  assert.deepEqual([first.ok, second.ok], [true, true]);
  assert.deepEqual(server.map, { scTeleport: true, scGrant: true });
});

test("the active GM refuses a sender who is not a GM, or one it cannot identify", async () => {
  const active = gm("active");
  const { server } = installClient({ self: active, activeGM: active, server: { map: {} } });

  const player = await ActivityAvailabilityWriter.handleQuery(
    { changes: { scTeleport: true } },
    { user: { id: "p", isGM: false } }
  );
  const unknown = await ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, {});

  assert.equal(player.reason, "permission-denied");
  assert.equal(unknown.reason, "permission-denied", "a v13 query names no sender, so it is refused");
  assert.deepEqual(server.map, {});
});

test("the active GM refuses an Assistant GM who may not modify world settings", async () => {
  const active = gm("active");
  const { server } = installClient({ self: active, activeGM: active, server: { map: {} } });

  const answer = await ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: assistant("a") });

  assert.equal(answer.reason, "permission-denied");
  assert.deepEqual(server.map, {});
});

test("an Assistant GM without the permission cannot switch a type from their own client", async () => {
  const self = assistant("self");
  const { server, queries } = installClient({ self, activeGM: gm("active"), server: { map: {} } });

  const result = await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", false);

  assert.equal(result.reason, "permission-denied");
  assert.equal(queries.length, 0);
  assert.deepEqual(server.map, {});
});

test("a request queued while this client was the active GM is refused if it lost that role meanwhile", async () => {
  const self = gm("self");
  const { server } = installClient({ self, activeGM: self, server: { map: {} } });

  // Another write holds the queue while the request is accepted; the role
  // moves to another GM before that write lets go.
  let release;
  const busy = SettingsWriteQueue.enqueue(() => new Promise((resolve) => { release = resolve; }));
  const queued = ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: gm("a") });
  while (!release) {
    await Promise.resolve();
  }
  game.users.activeGM = gm("other");
  release();
  const [, answer] = await Promise.all([busy, queued]);

  assert.equal(answer.reason, "not-active-gm");
  assert.deepEqual(server.map, {}, "the former active GM must not write the queued change");
});

test("a request queued before the sender lost permission to modify settings is refused", async () => {
  const self = gm("self");
  const { server } = installClient({ self, activeGM: self, server: { map: {} } });
  const sender = gm("a");

  let release;
  const busy = SettingsWriteQueue.enqueue(() => new Promise((resolve) => { release = resolve; }));
  const queued = ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: sender });
  while (!release) {
    await Promise.resolve();
  }
  sender.can = () => false;
  release();
  const [, answer] = await Promise.all([busy, queued]);

  assert.equal(answer.reason, "permission-denied");
  assert.deepEqual(server.map, {});
});

test("a request queued before the sender's account was deleted is refused", async () => {
  const self = gm("self");
  const { server } = installClient({ self, activeGM: self, server: { map: {} } });
  const sender = gm("a");

  let release;
  const busy = SettingsWriteQueue.enqueue(() => new Promise((resolve) => { release = resolve; }));
  const queued = ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: sender });
  while (!release) {
    await Promise.resolve();
  }
  game.users.known.delete(sender.id);
  release();
  const [, answer] = await Promise.all([busy, queued]);

  assert.equal(answer.reason, "permission-denied");
  assert.deepEqual(server.map, {});
});

test("a request that waited past its sender's timeout is dropped, not written late", async () => {
  const self = gm("self");
  const { server } = installClient({ self, activeGM: self, server: { map: {} } });

  let release;
  const busy = SettingsWriteQueue.enqueue(() => new Promise((resolve) => { release = resolve; }));
  // The sender allowed less time than the margin, so by the time the queue
  // frees up it has already reported the change as failed.
  const queued = ActivityAvailabilityWriter.handleQuery(
    { changes: { scTeleport: true } },
    { user: gm("a"), timeout: ActivityAvailabilityWriter.EXPIRY_MARGIN_MS - 1 }
  );
  while (!release) {
    await Promise.resolve();
  }
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  release();
  const [, answer] = await Promise.all([busy, queued]);

  assert.equal(answer.reason, "expired");
  assert.deepEqual(server.map, {});
});

test("a GM that is not the active one refuses before queuing, so two GMs cannot wait on each other", async () => {
  const self = gm("self");
  const { server } = installClient({ self, activeGM: gm("other"), server: { map: {} } });

  // This client's queue is held, as it is while its own save waits on the
  // GM it believes is active.
  let release;
  const busy = SettingsWriteQueue.enqueue(() => new Promise((resolve) => { release = resolve; }));
  while (!release) {
    await Promise.resolve();
  }
  const answer = await ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: gm("a") });
  release();
  await busy;

  assert.equal(answer.reason, "not-active-gm", "answered at once, not after the held queue frees up");
  assert.deepEqual(server.map, {});
});

test("a GM who is no longer the active one refuses, and malformed changes are refused", async () => {
  const self = gm("self");
  installClient({ self, activeGM: gm("other") });
  const stale = await ActivityAvailabilityWriter.handleQuery({ changes: { scTeleport: true } }, { user: gm("a") });
  assert.equal(stale.reason, "not-active-gm");

  installClient({ self, activeGM: self });
  for (const changes of [null, [], {}, { scTeleport: "yes" }, { " ": true }]) {
    const answer = await ActivityAvailabilityWriter.handleQuery({ changes }, { user: gm("a") });
    assert.equal(answer.reason, "invalid-changes", JSON.stringify(changes));
  }
});

test("another GM sends the change to the active GM instead of writing a map built on its own copy", async () => {
  const self = gm("self");
  const active = gm("active");
  const { server, queries } = installClient({ self, activeGM: active, server: { map: { scGrant: true } } });

  const result = await ActivityAvailabilityWriter.applyChanges({ scTeleport: true });

  assert.equal(result.ok, true);
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].data, { changes: { scTeleport: true } }, "only the change travels, never the whole map");
  assert.deepEqual(server.map, { scGrant: true }, "nothing is written from this client");
});

test("when the active GM does not answer, the change fails instead of overwriting from a stale copy", async () => {
  const self = gm("self");
  const active = gm("active", {
    answer: () => {
      throw new Error("timed out");
    }
  });
  const { server, cache } = installClient({ self, activeGM: active, server: { map: {} } });
  // Another GM's change reached the server but not this client's copy.
  server.map = { scGrant: true };

  const result = await ActivityAvailabilityWriter.applyChanges({ scTeleport: true });

  assert.equal(result.ok, false);
  assert.deepEqual(cache.map, {});
  assert.deepEqual(server.map, { scGrant: true }, "the other GM's change must survive");
});

test("when the active GM changes mid-flight, the change goes to the new one", async () => {
  const self = gm("self");
  const former = gm("former");
  const current = gm("current");
  const { server, queries } = installClient({ self, activeGM: former, server: { map: {} } });
  current.query = async (name, data) => {
    queries.push({ name, data, to: "current" });
    return { ok: true, reason: null };
  };
  former.answer = () => {
    game.users.activeGM = current;
    return { ok: false, reason: "not-active-gm" };
  };

  const result = await ActivityAvailabilityWriter.applyChanges({ scTeleport: true });

  assert.equal(result.ok, true);
  assert.deepEqual(queries.map((query) => query.to ?? "former"), ["former", "current"]);
  assert.deepEqual(server.map, {}, "nothing is written from this client");
});

test("when the active GM changes to this client mid-flight, it applies the change itself", async () => {
  const self = gm("self");
  const former = gm("former", {
    answer: () => {
      game.users.activeGM = self;
      return { ok: false, reason: "not-active-gm" };
    }
  });
  const { server } = installClient({ self, activeGM: former, server: { map: {} } });

  const result = await ActivityAvailabilityWriter.applyChanges({ scTeleport: true });

  assert.equal(result.ok, true);
  assert.deepEqual(server.map, { scTeleport: true });
});

test("on Foundry v13 each GM writes for itself, since the active GM could not check who asks", async () => {
  const self = gm("self");
  const { server, queries } = installClient({ self, activeGM: gm("active"), generation: 13, server: { map: {} } });

  const result = await ActivityAvailabilityWriter.applyChanges({ scTeleport: true });

  assert.equal(result.ok, true);
  assert.equal(queries.length, 0);
  assert.deepEqual(server.map, { scTeleport: true });
});

test("a vetoed write is reported as failed, not as saved", async () => {
  const active = gm("active");
  installClient({ self: active, activeGM: active, server: { map: {} }, vetoNext: true });

  const result = await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", false);

  assert.equal(result.ok, false);
  assert.equal(result.reason, "write-rejected");
});

test("setTypeEnabled switches a type off and back on", async () => {
  const active = gm("active");
  const { server } = installClient({ self: active, activeGM: active, server: { map: {} } });

  const off = await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", false);
  assert.deepEqual([off.ok, off.disabled], [true, true]);
  assert.deepEqual(server.map, { scTeleport: true });

  const on = await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", true);
  assert.deepEqual([on.ok, on.enabled], [true, true]);
  assert.deepEqual(server.map, {});
});

test("a player cannot switch a type", async () => {
  const player = { id: "p", isGM: false, active: true };
  const { server } = installClient({ self: player, activeGM: gm("active"), server: { map: {} } });

  const result = await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", false);

  assert.equal(result.reason, "permission-denied");
  assert.deepEqual(server.map, {});
});
