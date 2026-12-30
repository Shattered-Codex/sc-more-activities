import test from "node:test";
import assert from "node:assert/strict";

const preDelete = [];
globalThis.Hooks = { on(event, fn) { if (event === "preDeleteItem") preDelete.push(fn); } };
globalThis.game = { i18n: { localize: (key) => key } };
globalThis.ui = { notifications: { warn() {}, error() {} } };
globalThis.canvas = {};

class ApplicationV2 {}
globalThis.foundry = {
  applications: { api: { ApplicationV2, HandlebarsApplicationMixin: (Base) => class extends Base {} } },
  utils: {
    mergeObject: (a, b) => ({ ...a, ...b }),
    getProperty: (object, path) => path.split(".").reduce((value, key) => value?.[key], object)
  }
};

function consumption(message) {
  return message.system?.deltas ?? message.flags?.dnd5e?.use?.consumed;
}

/** dnd5e builds the refund record during consumption and creates the card afterward. */
class FakeActivity {
  static LOCALIZATION_PREFIXES = [];
  static metadata = {};

  constructor(actor) {
    this.actor = actor;
    this.item = { id: "orb", actor, uuid: `${actor.uuid}.Item.orb`, _stats: { modifiedTime: 1 } };
  }

  async use(usage, _dialog, message) {
    if (usage.fail) throw new Error("use failed");
    const messageConfig = { data: {}, ...message };
    if (usage.stop || await this.consume(structuredClone(usage), messageConfig) === false) {
      return undefined;
    }
    if (usage.concentrate) this.actor.concentration.push({ itemId: this.item.id });
    return { message: message.create === false ? undefined : messageConfig.data };
  }

  async consume(usage, messageConfig) {
    if (usage.consume === false) return {};
    const data = this.actor.items.get("orb").toObject();
    const last = data.system.quantity === 1;
    const deltas = last
      ? { deleted: [structuredClone(data)] }
      : { item: { orb: [{ keyPath: "system.quantity", delta: -1 }] } };
    if (usage.legacy) {
      messageConfig.data.flags = { dnd5e: { use: { consumed: deltas } } };
    } else {
      messageConfig.data.system = { deltas };
    }
    if (last) {
      await this.actor.deleteEmbeddedDocuments("Item", ["orb"]);
    } else if (!usage.vetoItemUpdate) {
      this.actor.items.get("orb").system.quantity -= 1;
    }
    if (usage.resource) {
      this.actor.mana -= 1;
      deltas.actor = [{ keyPath: "flags.sc-resources.mana", delta: -1 }];
      if (usage.resource === "player") this.actor.items.delete("orb");
      else return false;
    }
    if (usage.vetoAfterConsumption) return false;
    return {};
  }

  async refund(consumed) {
    if (consumed.actor?.length) {
      if (!this.actor.items.has("orb")) throw new Error("permission");
      this.actor.mana += 1;
    }
    for (const data of consumed.deleted ?? []) {
      if (!this.actor.items.has(data._id)) {
        this.actor.items.set(data._id, makeItem(this.actor, structuredClone(data)));
      }
    }
    for (const [id, changes] of Object.entries(consumed.item ?? {})) {
      for (const { delta } of changes) this.actor.items.get(id).system.quantity -= delta;
    }
  }
}

globalThis.dnd5e = {
  documents: { activity: { ActivityMixin: () => FakeActivity } },
  dataModels: { activity: { BaseActivityData: class {} } },
  applications: { activity: { ActivitySheet: class { static PARTS = { effect: { templates: [] } }; } } }
};

const { ScDeferredItemDestroy } = await import("../../scripts/activities/ScDeferredItemDestroy.js");
const { ScCanvasActivityService } = await import("../../scripts/activities/canvas/ScCanvasActivityService.js");
const { ScWallPlacementApp } = await import("../../scripts/activities/wall/ScWallPlacementApp.js");
const { ScWallActivity } = await import("../../scripts/activities/wall/ScWallActivity.js");
ScDeferredItemDestroy.registerHooks();

function makeItem(actor, data) {
  return {
    parent: actor,
    ...data,
    toObject() {
      const { parent, toObject, ...source } = this;
      return structuredClone(source);
    }
  };
}

function setup(t, quantity, { hasOrigin = true, place = async() => ({ ok: true, count: 1 }) } = {}) {
  const items = new Map();
  const actor = {
    concentration: [],
    uuid: "Actor.hero",
    items,
    async updateEmbeddedDocuments(_type, [changes]) {
      const item = items.get(changes._id);
      item.system.quantity = changes["system.quantity"];
      item.flags["sc-more-activities"] = { spentByUse: changes["flags.sc-more-activities.spentByUse"] };
    },
    async deleteEmbeddedDocuments(_type, [id]) {
      if (preDelete.every((fn) => fn(items.get(id)) !== false)) {
        items.delete(id);
        actor.concentration = actor.concentration.filter((e) => e.itemId !== id);
      }
    }
  };
  items.set("orb", makeItem(actor, {
    _id: "orb", id: "orb", system: { quantity }, flags: {}, isOwner: true,
    _stats: { modifiedTime: 1 }
  }));
  t.mock.method(ScCanvasActivityService, "getOriginTokenObject", () => hasOrigin ? {} : null);
  t.mock.method(ScCanvasActivityService, "getOriginTokenDocument", () => null);
  const execute = t.mock.method(ScCanvasActivityService, "executeWallPlacement", place);
  let window;
  t.mock.method(ScWallPlacementApp.prototype, "place", (submit) => new Promise((resolve) => {
    window = { finish: () => resolve(submit({})), cancel: () => resolve(null) };
  }));
  return { items, actor, activity: new ScWallActivity(actor), execute, window: () => window };
}

const quantity = (items) => items.get("orb")?.system.quantity;

for (const copies of [1, 2]) {
  test(`a placed wall consumes exactly one of ${copies} copies`, async(t) => {
    const fixture = setup(t, copies, {
      place: async() => {
        assert.ok(fixture.items.has("orb"), "the GM still has to resolve the activity");
        assert.equal(quantity(fixture.items), copies - 1);
        return { ok: true, count: 1 };
      }
    });
    const { activity, items, execute, window } = fixture;
    const use = activity.use();
    assert.equal(quantity(items), copies, "a draft has not consumed any items");
    window().finish();
    assert.ok(consumption((await use).message));
    assert.equal(quantity(items), copies === 1 ? undefined : 1);
    assert.equal(execute.mock.callCount(), 1);
  });

  test(`a canceled preview leaves the quantity at ${copies} and creates no wall or chat card`, async(t) => {
    const { activity, items, execute, window } = setup(t, copies);
    const use = activity.use();
    assert.equal(quantity(items), copies);
    window().cancel();

    assert.equal(await use, undefined);
    assert.equal(quantity(items), copies);
    assert.equal(execute.mock.callCount(), 0);
  });

  for (const legacy of [true, false]) {
    test(`a refusal restores quantity ${copies} even without chat (${legacy ? "legacy deltas" : "system deltas"})`, async(t) => {
      const { activity, items, execute, window } = setup(t, copies, {
        place: async() => ({ ok: false })
      });
      const use = activity.use({ legacy }, {}, { create: false });
      window().finish();

      assert.equal(await use, undefined);
      assert.equal(quantity(items), copies);
      assert.deepEqual(items.get("orb").flags, {});
      assert.equal(execute.mock.callCount(), 1);
    });
  }
}

test("does not open placement or consume without an origin token", async(t) => {
  const { activity, items, window } = setup(t, 1, { hasOrigin: false });
  assert.equal(await activity.use(), undefined);
  assert.equal(window(), undefined);
  assert.equal(quantity(items), 1);
});

test("one placement per item until canceled, failed or completed", async(t) => {
  const { activity, items, window } = setup(t, 2);
  assert.equal(await activity.use({ stop: true }), undefined);
  await assert.rejects(() => activity.use({ fail: true }), /use failed/);
  const firstUse = activity.use();
  assert.equal(await activity.use(), undefined);
  assert.equal(quantity(items), 2);
  window().cancel();
  assert.equal(await firstUse, undefined);

  const secondUse = activity.use();
  window().finish();
  assert.ok(await secondUse);
  const thirdUse = activity.use();
  window().cancel();
  assert.equal(await thirdUse, undefined);
});

test("restocking an item during preview prevents consumption from the stale dnd5e clone", async(t) => {
  const { activity, items, execute, window } = setup(t, 1);
  const use = activity.use();
  const item = items.get("orb");
  item.system.quantity = 2;
  item._stats.modifiedTime = 2;
  window().finish();

  assert.equal(await use, undefined);
  assert.equal(quantity(items), 2);
  assert.equal(execute.mock.callCount(), 0);
});

test("a dnd5e post-consumption veto restores the last copy without submitting a wall", async(t) => {
  const { activity, items, execute, window } = setup(t, 1);
  const use = activity.use({ vetoAfterConsumption: true });
  window().finish();

  assert.equal(await use, undefined);
  assert.equal(quantity(items), 1);
  assert.equal(execute.mock.callCount(), 0);
});

test("a thrown submission refunds the last copy and releases the item for another use", async(t) => {
  const { activity, items, window } = setup(t, 1, {
    place: async() => { throw new Error("placement failed"); }
  });
  const use = activity.use();
  window().finish();
  await assert.rejects(use, /placement failed/);
  assert.equal(quantity(items), 1);

  const retry = activity.use();
  window().cancel();
  assert.equal(await retry, undefined);
});

test("native chat consumption still bypasses the preview", async(t) => {
  const { activity, items, window } = setup(t, 2);
  await activity.consume({}, { data: {} });
  assert.equal(quantity(items), 1);
  assert.equal(window(), undefined);
});

test("a refusal never refunds consumption passed in from an earlier use", async(t) => {
  const { activity, items, window } = setup(t, 1, {
    place: async() => ({ ok: false })
  });
  const data = { system: { deltas: { item: { orb: [{ keyPath: "system.quantity", delta: -1 }] } } } };
  const use = activity.use({ consume: false }, {}, { data });
  window().finish();

  assert.equal(await use, undefined);
  assert.equal(quantity(items), 1);
});

test("a vetoed decrement of a stack neither submits a wall nor refunds an unspent copy", async(t) => {
  const { activity, items, execute, window } = setup(t, 2, {
    place: async() => ({ ok: false })
  });
  const use = activity.use({ vetoItemUpdate: true });
  window().finish();

  assert.equal(await use, undefined);
  assert.equal(quantity(items), 2);
  assert.equal(execute.mock.callCount(), 0);
});

test("restocking a retained copy while confirmation runs leaves the new copy after success", async(t) => {
  const { activity, actor, items, execute, window } = setup(t, 1);
  const update = actor.updateEmbeddedDocuments.bind(actor);
  t.mock.method(actor, "updateEmbeddedDocuments", async(type, [changes]) => {
    await update(type, [changes]);
    if (changes["flags.sc-more-activities.spentByUse"]) {
      items.get("orb").system.quantity = 1;
    }
  });
  const use = activity.use();
  window().finish();

  assert.ok(await use);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(quantity(items), 1);
});

for (const copies of [1, 2]) {
  test(`concentration begun by the use survives placing with ${copies} copies`, async(t) => {
    const { activity, actor, items, window } = setup(t, copies);
    const use = activity.use({ concentrate: true });
    window().finish();
    assert.ok(await use);
    assert.equal(quantity(items), copies === 1 ? undefined : 1);
    assert.equal(actor.concentration.length, 1);
  });
}

for (const who of ["gm", "player"]) test(`a refused last copy gives back an SC resource cost too (${who})`, async(t) => {
  const { activity, actor, items, window } = setup(t, 1, { place: async() => ({ ok: false }) });
  actor.mana = 3;
  const use = activity.use({ resource: who });
  window().finish();
  await use.catch(() => {});
  assert.deepEqual([quantity(items), actor.mana], [1, 3]);
});
