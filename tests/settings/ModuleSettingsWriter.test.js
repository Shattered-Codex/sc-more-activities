import test from "node:test";
import assert from "node:assert/strict";

const { ModuleSettingsWriter } = await import("../../scripts/settings/ModuleSettingsWriter.js");
const { ActivityToggleList } = await import("../../scripts/settings/ActivityToggleList.js");
const { ActivityAvailabilityWriter } = await import("../../scripts/availability/ActivityAvailabilityWriter.js");
const { SETTINGS_KEYS } = await import("../../scripts/constants/SettingsKeys.js");

const HIDE = SETTINGS_KEYS.HIDE_RECALL_POINT_HUD_BUTTON;
const DEBUG = SETTINGS_KEYS.DEBUG_LOGGING;
const DISABLED = SETTINGS_KEYS.DISABLED_ACTIVITY_TYPES;

/**
 * An in-memory world settings store, on the active GM's client. `failOn` makes
 * the next write to a key throw once; `vetoOn` makes it come back unchanged,
 * as Foundry does when a hook cancels the update.
 */
function installSettings(initial = {}) {
  const store = { ...initial };
  const writes = [];
  const failOn = new Set();
  const vetoOn = new Set();
  const gm = { id: "gm", isGM: true, active: true, can: (permission) => permission === "SETTINGS_MODIFY" };
  globalThis.game = {
    user: gm,
    users: { activeGM: gm },
    release: { generation: 14 },
    i18n: { localize: (key) => key, format: (key) => key },
    settings: {
      get: (_module, key) => store[key],
      async set(_module, key, value) {
        // Yield first, as a real server round trip would.
        await Promise.resolve();
        if (failOn.delete(key)) {
          throw new Error(`write to ${key} failed`);
        }
        if (vetoOn.delete(key)) {
          return store[key];
        }
        writes.push(key);
        store[key] = value;
        return value;
      }
    }
  };
  return { store, writes, failOn, vetoOn };
}

function activityGroups() {
  return ActivityToggleList.groups({
    isGM: true,
    types: [
      { type: "scTeleport", label: "Teleport", category: "canvas" },
      { type: "scGrant", label: "Grant", category: "items" }
    ],
    availability: [{ type: "scTeleport", enabled: true }, { type: "scGrant", enabled: true }],
    flushed: [{ type: "scTeleport" }, { type: "scGrant" }]
  });
}

test("after a partial failure the baseline keeps the writes that landed", async () => {
  const { store, failOn } = installSettings({ [HIDE]: false, [DEBUG]: false });
  failOn.add(DEBUG);

  // The GM hides the recall point button and turns on debug logging; the
  // first write lands, the second fails.
  const first = await ModuleSettingsWriter.write(
    { [HIDE]: true, [DEBUG]: true },
    { baseline: { [HIDE]: false, [DEBUG]: false }, isGM: true }
  );
  assert.equal(first.ok, false);
  assert.equal(store[HIDE], true);
  assert.deepEqual(first.written, { [HIDE]: true }, "only the write that landed counts");

  // Unchecking the box again must reach the setting, not be skipped as unchanged.
  const second = await ModuleSettingsWriter.write(
    { [HIDE]: false, [DEBUG]: true },
    { baseline: { [HIDE]: false, [DEBUG]: false, ...first.written }, isGM: true }
  );
  assert.equal(second.ok, true);
  assert.equal(store[HIDE], false, "the button must show again when the box is unchecked");
  assert.equal(store[DEBUG], true, "the write that failed is retried");
});

test("a write a hook vetoed is not confirmed, so the next save sends it again", async () => {
  const { store, vetoOn } = installSettings({ [HIDE]: false });
  vetoOn.add(HIDE);

  const first = await ModuleSettingsWriter.write(
    { [HIDE]: true },
    { baseline: { [HIDE]: false }, isGM: true }
  );
  assert.equal(first.ok, false, "a vetoed write must not read as saved");
  assert.deepEqual(first.written, {});
  assert.equal(store[HIDE], false);

  const second = await ModuleSettingsWriter.write(
    { [HIDE]: true },
    { baseline: { [HIDE]: false, ...first.written }, isGM: true }
  );
  assert.equal(second.ok, true);
  assert.equal(store[HIDE], true);
});

test("a vetoed activity toggle is not confirmed either", async () => {
  const { store, vetoOn } = installSettings({ [DISABLED]: {} });
  vetoOn.add(DISABLED);
  const baseline = { scTeleport: true, scGrant: true };

  const result = await ModuleSettingsWriter.write(
    { scTeleport: false, scGrant: true },
    { baseline, isGM: true, activityGroups: activityGroups() }
  );

  assert.equal(result.ok, false);
  assert.deepEqual(result.written, {});
  assert.deepEqual(store[DISABLED], {});
});

test("a Catalog change that lands between Save and the save running is not undone", async () => {
  const { store } = installSettings({ [DISABLED]: {}, [DEBUG]: false });
  const groups = activityGroups();

  // At the click: Teleport on and untouched, debug logging switched on.
  const values = { scTeleport: true, scGrant: true, [DEBUG]: true };
  const baseline = { scTeleport: true, scGrant: true, [DEBUG]: false };
  // The Catalog's change lands first; the window's sync would move its live
  // baseline to Teleport off, but this save keeps what it read at the click.
  await ActivityAvailabilityWriter.setTypeEnabled("scTeleport", false);

  const result = await ModuleSettingsWriter.enqueue(
    () => ModuleSettingsWriter.write(values, { baseline, isGM: true, activityGroups: groups })
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.written, { [DEBUG]: true });
  assert.deepEqual(store[DISABLED], { scTeleport: true }, "the Catalog change must survive");
});

test("changes lists what a save will send, keyed as the form reads it", () => {
  installSettings();
  const groups = activityGroups();

  const changes = ModuleSettingsWriter.changes(
    { [HIDE]: true, [DEBUG]: false, scTeleport: false, scGrant: true },
    { baseline: { [HIDE]: false, [DEBUG]: false, scTeleport: true, scGrant: true }, isGM: true, activityGroups: groups }
  );

  assert.deepEqual(changes, { [HIDE]: true, scTeleport: false });
});

test("a switch turned back while an earlier save is pending is still sent", async () => {
  const { store } = installSettings({ [DISABLED]: {} });
  const groups = activityGroups();
  const stored = { scTeleport: true, scGrant: true };

  // Save 1: Teleport off. Before it lands, Teleport goes back on and Save 2
  // is clicked; it compares against the state save 1 is about to write.
  const first = { scTeleport: false, scGrant: true };
  const firstOptions = { baseline: stored, isGM: true, activityGroups: groups };
  const pending = ModuleSettingsWriter.changes(first, firstOptions);
  const second = { scTeleport: true, scGrant: true };
  const secondOptions = { baseline: { ...stored, ...pending }, isGM: true, activityGroups: groups };

  await Promise.all([
    ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(first, firstOptions)),
    ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(second, secondOptions))
  ]);

  assert.deepEqual(store[DISABLED], {}, "the GM's latest choice, Teleport on, must win");
});

test("a save that changes nothing writes nothing", async () => {
  const { writes } = installSettings({ [HIDE]: true });
  const groups = activityGroups();
  const baseline = { [HIDE]: true, scTeleport: true, scGrant: true };

  const result = await ModuleSettingsWriter.write({ ...baseline }, { baseline, isGM: true, activityGroups: groups });

  assert.equal(result.ok, true);
  assert.deepEqual(writes, []);
});

test("two windows on one client, both open on the same stale toggles, keep each other's change", async () => {
  const { store } = installSettings({ [DISABLED]: {} });
  const groups = activityGroups();
  const baseline = { scTeleport: true, scGrant: true };

  // Both saves are queued before either runs; each reads the stored map only
  // when its turn comes.
  await Promise.all([
    ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(
      { scTeleport: false, scGrant: true },
      { baseline, isGM: true, activityGroups: groups }
    )),
    ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(
      { scTeleport: true, scGrant: false },
      { baseline, isGM: true, activityGroups: groups }
    ))
  ]);

  assert.deepEqual(store[DISABLED], { scTeleport: true, scGrant: true });
});

test("a catalog toggle made during a settings save is not overwritten by it", async () => {
  const { store } = installSettings({ [DISABLED]: {} });
  const groups = activityGroups();

  // The settings save switches Teleport off while the Activity Catalog, on
  // the same client, switches Grant off; neither waits for the other.
  await Promise.all([
    ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(
      { scTeleport: false, scGrant: true },
      { baseline: { scTeleport: true, scGrant: true }, isGM: true, activityGroups: groups }
    )),
    ActivityAvailabilityWriter.setTypeEnabled("scGrant", false)
  ]);

  assert.deepEqual(store[DISABLED], { scTeleport: true, scGrant: true });
});

test("a catalog toggle clicked after a settings save wins, even while that save is still writing fields", async () => {
  const { store } = installSettings({ [DISABLED]: {}, [HIDE]: false });
  const groups = activityGroups();

  // Save is clicked first: it hides the recall point button (a field write
  // that takes a round trip) and switches Teleport off. The GM then switches
  // Teleport back on in the catalog before that save has finished.
  const save = ModuleSettingsWriter.enqueue(() => ModuleSettingsWriter.write(
    { [HIDE]: true, scTeleport: false, scGrant: true },
    { baseline: { [HIDE]: false, scTeleport: true, scGrant: true }, isGM: true, activityGroups: groups }
  ));
  const toggle = ActivityAvailabilityWriter.setTypeEnabled("scTeleport", true);
  await Promise.all([save, toggle]);

  assert.equal(store[HIDE], true);
  assert.deepEqual(store[DISABLED], {}, "the later catalog toggle must not be undone by the earlier save");
});

test("a failed save does not block the saves queued behind it", async () => {
  const order = [];
  const failed = ModuleSettingsWriter.enqueue(async () => {
    order.push("first");
    throw new Error("boom");
  });
  const next = ModuleSettingsWriter.enqueue(async () => {
    order.push("second");
    return "done";
  });

  await assert.rejects(failed);
  assert.equal(await next, "done");
  assert.deepEqual(order, ["first", "second"]);
});

test("a player save never writes activity toggles", async () => {
  const { writes } = installSettings({ [DISABLED]: {} });
  const groups = activityGroups();

  await ModuleSettingsWriter.write(
    { scTeleport: false },
    { baseline: { scTeleport: true }, isGM: false, activityGroups: groups }
  );

  assert.deepEqual(writes, []);
});
