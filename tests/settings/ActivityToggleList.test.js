import test from "node:test";
import assert from "node:assert/strict";

const { ActivityToggleList, ACTIVITY_GROUP_BY } = await import("../../scripts/settings/ActivityToggleList.js");

globalThis.game = { i18n: { localize: (key) => key, format: (key) => key, lang: "en" } };

function fixture({ isGM = true } = {}) {
  return ActivityToggleList.groups({
    isGM,
    types: [
      { type: "scTeleport", label: "Teleport", category: "canvas", moduleId: "sc-more-activities", icon: "fa-solid fa-bolt" },
      { type: "scMovement", label: "Movement", category: "canvas", moduleId: "sc-more-activities", icon: "fa-solid fa-arrows-up-down-left-right" },
      { type: "scGrant", label: "Grant", category: "items", moduleId: "sc-more-activities", icon: "fa-solid fa-gift" },
      { type: "scNeverFlushed", label: "Half Registered", category: "items", moduleId: "sc-more-activities" },
      { type: "scBroken", label: "Broken", category: "items", moduleId: "other-module" }
    ],
    availability: [
      { type: "scTeleport", enabled: true },
      { type: "scMovement", enabled: false },
      { type: "scGrant", enabled: true },
      { type: "scBroken", unavailable: true }
    ],
    // scNeverFlushed registered but never reached dnd5e.
    flushed: [{ type: "scTeleport" }, { type: "scMovement" }, { type: "scGrant" }, { type: "scBroken" }]
  });
}

test("rows are grouped by category and sorted inside each group", () => {
  const groups = fixture();

  assert.deepEqual(groups.map((group) => group.category), ["canvas", "items"]);
  assert.deepEqual(groups[0].rows.map((row) => row.label), ["Movement", "Teleport"]);
  assert.deepEqual(groups[1].rows.map((row) => row.label), ["Broken", "Grant", "Half Registered"]);
});

test("each group counts how many of its types are on", () => {
  const groups = fixture();

  assert.equal(groups[0].total, 2);
  assert.equal(groups[0].enabledCount, 1, "Movement is disabled, Teleport is not");
  assert.equal(groups[1].enabledCount, 1, "only Grant is active among the item types");
});

test("availability drives the enabled state and the badge", () => {
  const rows = Object.fromEntries(ActivityToggleList.rows(fixture()).map((row) => [row.type, row]));

  assert.equal(rows.scTeleport.enabled, true);
  assert.equal(rows.scTeleport.state, "active");
  assert.equal(rows.scMovement.enabled, false);
  assert.equal(rows.scMovement.state, "disabled");
  assert.equal(rows.scBroken.state, "unavailable");
  assert.equal(rows.scNeverFlushed.state, "unavailable", "a type that never flushed cannot be active");
});

test("only a GM may switch a flushed, available type", () => {
  const rows = Object.fromEntries(ActivityToggleList.rows(fixture()).map((row) => [row.type, row]));

  assert.equal(rows.scTeleport.canToggle, true);
  assert.equal(rows.scMovement.canToggle, true, "a disabled type can still be switched back on");
  assert.equal(rows.scBroken.canToggle, false, "an unavailable type is read-only");
  assert.equal(rows.scNeverFlushed.canToggle, false, "a type that never flushed is read-only");

  const playerRows = ActivityToggleList.rows(fixture({ isGM: false }));
  assert.ok(playerRows.every((row) => row.canToggle === false), "a player may switch nothing");
});

test("a row falls back to a puzzle icon and detects image paths", () => {
  const groups = ActivityToggleList.groups({
    isGM: true,
    types: [
      { type: "a", label: "A", category: "x" },
      { type: "b", label: "B", category: "x", icon: "icons/svg/dice-target.svg" }
    ],
    availability: [],
    flushed: []
  });
  const [a, b] = groups[0].rows;

  assert.equal(a.icon, "fa-solid fa-puzzle-piece");
  assert.equal(a.iconIsPath, false);
  assert.equal(b.iconIsPath, true);
});

test("the disabled map keeps types that have no row on screen", () => {
  const groups = fixture();
  const stored = { scMovement: true, typeFromAnUninstalledModule: true };

  const next = ActivityToggleList.mergeDisabledMap(stored, groups, {
    scTeleport: true,
    scMovement: true,
    scGrant: true
  });

  assert.equal(next.scMovement, undefined, "switching Movement back on clears its entry");
  assert.equal(
    next.typeFromAnUninstalledModule,
    true,
    "a stored preference with no row must survive the save"
  );
});

test("switching a type off writes it into the disabled map", () => {
  const groups = fixture();

  const next = ActivityToggleList.mergeDisabledMap({}, groups, {
    scTeleport: false,
    scMovement: true,
    scGrant: true
  });

  assert.deepEqual(next, { scTeleport: true });
});

test("a read-only row is never written, whatever the form claims", () => {
  const groups = fixture();

  const next = ActivityToggleList.mergeDisabledMap({}, groups, {
    scBroken: false,
    scNeverFlushed: false,
    scTeleport: true,
    scMovement: true,
    scGrant: true
  });

  assert.deepEqual(next, {}, "unavailable types must not reach the setting");
});

test("a missing control keeps the row's current state", () => {
  const groups = fixture();

  // Nothing submitted at all: the stored states must be reproduced as-is.
  const next = ActivityToggleList.mergeDisabledMap({}, groups, {});
  assert.deepEqual(next, { scMovement: true });
});

test("with a baseline only the toggles switched in this window are written", () => {
  const groups = fixture();
  // This window loaded Teleport on and Grant on. Another GM has since turned
  // Grant off; here only Teleport is switched off.
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };
  const stored = { scMovement: true, scGrant: true };

  const next = ActivityToggleList.mergeDisabledMap(stored, groups, {
    scTeleport: false,
    scMovement: false,
    scGrant: true
  }, { baseline });

  assert.deepEqual(next, { scMovement: true, scGrant: true, scTeleport: true },
    "the other GM's Grant change must survive");
});

test("changedRows ignores untouched, missing, and read-only rows", () => {
  const groups = fixture();
  const baseline = { scTeleport: true, scMovement: false, scGrant: true, scBroken: true };

  assert.deepEqual(ActivityToggleList.changedRows(groups, { ...baseline }, baseline), []);
  assert.deepEqual(ActivityToggleList.changedRows(groups, {}, baseline), []);
  assert.deepEqual(ActivityToggleList.changedRows(groups, { scBroken: false }, baseline), []);
  assert.deepEqual(
    ActivityToggleList.changedRows(groups, { ...baseline, scMovement: true }, baseline).map((row) => row.type),
    ["scMovement"]
  );
});

test("a switch the GM has not touched follows availability changed elsewhere", () => {
  const groups = fixture();
  // Loaded with Teleport on; the catalog then switched it off.
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };

  const { baseline: next, updates } = ActivityToggleList.followStored({
    groups,
    values: { ...baseline },
    baseline,
    disabledTypes: ["scTeleport", "scMovement"]
  });

  assert.deepEqual(updates, { scTeleport: false });
  assert.deepEqual(next, { scTeleport: false, scMovement: false, scGrant: true });

  // Restore defaults turns it back on, which now reads as a change to save.
  const restored = { ...next, scTeleport: true };
  assert.deepEqual(Object.keys(ActivityToggleList.disabledChanges(groups, restored, next)), ["scTeleport"]);
});

test("a switch the GM edited keeps their choice, against the newly stored baseline", () => {
  const groups = fixture();
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };

  // The GM turned Grant off here; the catalog turned Teleport and Grant off.
  const { baseline: next, updates } = ActivityToggleList.followStored({
    groups,
    values: { ...baseline, scGrant: false },
    baseline,
    disabledTypes: ["scTeleport", "scMovement", "scGrant"]
  });

  assert.deepEqual(updates, { scTeleport: false }, "the edited Grant switch is left alone");
  assert.equal(next.scGrant, false, "the baseline still follows what is stored");

  // And when the GM's edit differs from what was stored, it stays a change.
  const other = ActivityToggleList.followStored({
    groups,
    values: { ...baseline, scGrant: false },
    baseline,
    disabledTypes: ["scMovement"]
  });
  assert.deepEqual(other.updates, {});
  assert.equal(other.baseline.scGrant, true);
});

test("a switch turned back while a save is in flight is not moved when that save lands", () => {
  const groups = fixture();
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };

  // Save clicked with Teleport off; the GM then turned it back on. The save
  // lands and the stored state now says off.
  const { baseline: next, updates } = ActivityToggleList.followStored({
    groups,
    values: { ...baseline },
    baseline,
    pendingTypes: ["scTeleport"],
    disabledTypes: ["scTeleport", "scMovement"]
  });

  assert.deepEqual(updates, {}, "the newer toggle in the form must stay on");
  assert.equal(next.scTeleport, false, "the baseline follows what is stored, so the switch reads as unsaved");
});

test("two saves in a row: the earlier one landing leaves the later choice on screen, and it ends clean", () => {
  const groups = fixture();
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };
  // Save 1 switched Teleport off, save 2 switched it back on; both pending.
  const values = { ...baseline };

  const afterFirst = ActivityToggleList.followStored({
    groups, values, baseline, pendingTypes: ["scTeleport"], disabledTypes: ["scTeleport", "scMovement"]
  });
  assert.deepEqual(afterFirst.updates, {}, "save 1 landing must not uncheck the switch save 2 is about to write");

  // Save 2 lands while its own entry is still pending.
  const afterSecond = ActivityToggleList.followStored({
    groups, values, baseline: afterFirst.baseline, pendingTypes: ["scTeleport"], disabledTypes: ["scMovement"]
  });
  assert.deepEqual(afterSecond.updates, {});
  assert.equal(afterSecond.baseline.scTeleport, true);
  assert.equal(ActivityToggleList.snapshot(groups, values), ActivityToggleList.snapshot(groups, afterSecond.baseline),
    "the form ends matching the world, with nothing left to save");
});

test("once a save lands, a switch the Catalog moved meanwhile follows what is stored", () => {
  const groups = fixture();
  // The save wrote Teleport off and folded it into the baseline, but the
  // Catalog switched Teleport back on while the save waited for its answer.
  const baseline = { scTeleport: false, scMovement: false, scGrant: true };

  const { baseline: next, updates } = ActivityToggleList.followStored({
    groups,
    values: { ...baseline },
    baseline,
    pendingTypes: [],
    disabledTypes: ["scMovement"]
  });

  assert.deepEqual(updates, { scTeleport: true }, "the switch must show the stored state, not the stale one");
  assert.equal(next.scTeleport, true);
});

test("an unrelated change does not flip a switch whose save is pending", () => {
  const groups = fixture();
  const baseline = { scTeleport: true, scMovement: false, scGrant: true };
  // Teleport switched off and saved; before it lands, the Catalog changes Grant.
  const { updates } = ActivityToggleList.followStored({
    groups,
    values: { ...baseline, scTeleport: false },
    baseline,
    pendingTypes: ["scTeleport"],
    disabledTypes: ["scMovement", "scGrant"]
  });

  assert.deepEqual(updates, { scGrant: false }, "only the untouched Grant switch follows");
});

test("indicators count enabled rows from the form and name each switch's next action", () => {
  const groups = fixture();

  const { counts, labels } = ActivityToggleList.indicators(groups, { scTeleport: false, scMovement: false, scGrant: true });

  assert.deepEqual(counts, { canvas: 0, items: 1 });
  assert.equal(labels.scTeleport, "Enable Teleport");
  assert.equal(labels.scGrant, "Disable Grant");
  assert.equal(labels.scBroken, undefined, "a read-only row has no switch to label");
});

test("indicators describe the stored state, not the unsaved form", () => {
  const groups = fixture();

  // Teleport disabled in the Catalog; Grant switched off here but not saved.
  const { hints } = ActivityToggleList.indicators(
    groups,
    { scTeleport: false, scMovement: false, scGrant: false },
    { disabledTypes: ["scTeleport", "scMovement"] }
  );

  assert.equal(hints.scTeleport, "Blocked from activity creation and use.");
  assert.equal(hints.scGrant, "Available for activity creation and use.");
  assert.equal(hints.scBroken, undefined, "a read-only row keeps its own state hint");
});

test("read-only rows and rows the form never had are not followed", () => {
  const groups = fixture();
  const { baseline, updates } = ActivityToggleList.followStored({
    groups,
    values: { scBroken: true },
    baseline: { scBroken: true },
    disabledTypes: ["scBroken", "scTeleport"]
  });

  assert.deepEqual(updates, {});
  assert.deepEqual(baseline, { scBroken: true });
});

test("the snapshot changes only when a toggle changes", () => {
  const groups = fixture();
  const baseline = ActivityToggleList.snapshot(groups, {});

  assert.equal(ActivityToggleList.snapshot(groups, { scTeleport: true }), baseline, "same value is not dirty");
  assert.notEqual(ActivityToggleList.snapshot(groups, { scTeleport: false }), baseline);
});

test("the snapshot is order independent", () => {
  const groups = fixture();
  const reversed = ActivityToggleList.groups({
    isGM: true,
    types: [
      { type: "scGrant", label: "Grant", category: "items" },
      { type: "scTeleport", label: "Teleport", category: "canvas" }
    ],
    availability: [{ type: "scGrant", enabled: true }, { type: "scTeleport", enabled: true }],
    flushed: [{ type: "scGrant" }, { type: "scTeleport" }]
  });

  const values = { scGrant: true, scTeleport: true };
  assert.equal(
    ActivityToggleList.snapshot(reversed, values),
    JSON.stringify([["scGrant", true], ["scTeleport", true]])
  );
  assert.ok(ActivityToggleList.snapshot(groups, values).length > 0);
});

test("an empty registry produces no groups instead of throwing", () => {
  assert.deepEqual(ActivityToggleList.groups(), []);
  assert.deepEqual(ActivityToggleList.groups({ types: [], availability: [], flushed: [] }), []);
  assert.deepEqual(ActivityToggleList.rows([]), []);
  assert.deepEqual(ActivityToggleList.mergeDisabledMap(null, [], {}), {});
});

test("a type without an id is skipped", () => {
  const groups = ActivityToggleList.groups({
    isGM: true,
    types: [{ label: "Nameless", category: "x" }, { type: "ok", label: "Ok", category: "x" }],
    availability: [],
    flushed: [{ type: "ok" }]
  });

  assert.deepEqual(ActivityToggleList.rows(groups).map((row) => row.type), ["ok"]);
});


function grouped(groupBy, extra = {}) {
  return ActivityToggleList.groups({
    isGM: true,
    groupBy,
    moduleTitle: (id) => ({ "sc-more-activities": "SC - More Activities", "sc-token-activities": "SC - Token Activities" })[id] ?? id,
    ownModuleId: "sc-more-activities",
    types: [
      { type: "scTeleport", label: "Teleport", category: "canvas", moduleId: "sc-more-activities" },
      { type: "scGrant", label: "Grant", category: "items", moduleId: "sc-more-activities" },
      { type: "scTokenSize", label: "Token Size", category: "legacy", moduleId: "sc-token-activities" },
      { type: "tokenAppearance", label: "Token Appearance", category: "misc", moduleId: "sc-token-activities" },
      { type: "orphan", label: "Orphan", category: "misc", moduleId: "" }
    ],
    availability: [
      { type: "scTeleport", enabled: true }, { type: "scGrant", enabled: true },
      { type: "scTokenSize", enabled: true }, { type: "tokenAppearance", enabled: true },
      { type: "orphan", enabled: true }
    ],
    flushed: [
      { type: "scTeleport" }, { type: "scGrant" }, { type: "scTokenSize" },
      { type: "tokenAppearance" }, { type: "orphan" }
    ],
    ...extra
  });
}

test("grouping by module uses module titles and leads with this module", () => {
  const groups = grouped(ACTIVITY_GROUP_BY.MODULE);

  assert.equal(groups[0].categoryLabel, "SC - More Activities", "own module leads");
  assert.equal(groups[0].isOwnModule, true);
  assert.deepEqual(groups[0].rows.map((row) => row.type), ["scGrant", "scTeleport"]);
  assert.deepEqual(
    groups.slice(1).map((group) => group.categoryLabel),
    ["SC - Token Activities", "Unknown module"]
  );
  // The third-party group holds its non-legacy type only.
  assert.deepEqual(groups[1].rows.map((row) => row.type), ["tokenAppearance"]);
});

test("grouping by category ignores the module entirely", () => {
  const labels = grouped(ACTIVITY_GROUP_BY.CATEGORY).map((group) => group.categoryLabel);
  assert.deepEqual(labels, ["Canvas", "Items", "Misc"]);
});

test("an unknown grouping falls back to category", () => {
  assert.equal(ActivityToggleList.normalizeGroupBy("module"), "module");
  assert.equal(ActivityToggleList.normalizeGroupBy("nope"), "category");
  assert.equal(ActivityToggleList.normalizeGroupBy(undefined), "category");
  assert.deepEqual(
    grouped("nope").map((group) => group.categoryLabel),
    grouped(ACTIVITY_GROUP_BY.CATEGORY).map((group) => group.categoryLabel)
  );
});

test("unsaved edits survive a regroup through overrides", () => {
  const before = ActivityToggleList.rows(grouped(ACTIVITY_GROUP_BY.CATEGORY))
    .find((row) => row.type === "scTeleport");
  assert.equal(before.enabled, true);

  const after = ActivityToggleList.rows(grouped(ACTIVITY_GROUP_BY.MODULE, { overrides: { scTeleport: false } }))
    .find((row) => row.type === "scTeleport");
  assert.equal(after.enabled, false, "the pending switch-off must carry over");
  assert.equal(after.state, "active", "the stored state itself is untouched");
});

test("a row carries a lower-cased search haystack", () => {
  const row = ActivityToggleList.rows(grouped(ACTIVITY_GROUP_BY.CATEGORY))
    .find((entry) => entry.type === "tokenAppearance");

  assert.ok(row.searchText.includes("token appearance"));
  assert.ok(row.searchText.includes("sc-token-activities"));
  assert.ok(row.searchText.includes("misc"));
  assert.equal(row.searchText, row.searchText.toLowerCase());
});

test("warnings are counted per type", () => {
  const groups = ActivityToggleList.groups({
    isGM: true,
    types: [{ type: "a", label: "A", category: "x" }, { type: "b", label: "B", category: "x" }],
    availability: [{ type: "a", enabled: true }, { type: "b", enabled: true }],
    flushed: [{ type: "a" }, { type: "b" }],
    warnings: [{ type: "a" }, { type: "a" }, { type: "zzz" }]
  });
  const rows = Object.fromEntries(ActivityToggleList.rows(groups).map((row) => [row.type, row]));

  assert.equal(rows.a.warningCount, 2);
  assert.equal(rows.a.hasWarnings, true);
  assert.equal(rows.b.warningCount, 0);
  assert.equal(rows.b.hasWarnings, false);
});

test("issues summarize warnings and rejections for the tab banner", () => {
  assert.deepEqual(
    ActivityToggleList.issues({ warnings: [{}, {}], rejected: [{}] }),
    { warningCount: 2, rejectedCount: 1, hasIssues: true }
  );
  assert.deepEqual(
    ActivityToggleList.issues(),
    { warningCount: 0, rejectedCount: 0, hasIssues: false }
  );
});

test("legacy types are left out of the list entirely", () => {
  const groups = grouped(ACTIVITY_GROUP_BY.CATEGORY);
  const labels = groups.map((group) => group.categoryLabel);
  const types = ActivityToggleList.rows(groups).map((row) => row.type);

  assert.ok(!labels.includes("Legacy"), "the legacy group must not be rendered");
  assert.ok(!types.includes("scTokenSize"), "a legacy type must not get a row");
  assert.deepEqual(labels, ["Canvas", "Items", "Misc"]);
});

test("legacy types are hidden when grouping by module too", () => {
  const labels = grouped(ACTIVITY_GROUP_BY.MODULE).map((group) => group.categoryLabel);
  assert.ok(labels.includes("SC - Token Activities"), "the module keeps its non-legacy types");
  const types = ActivityToggleList.rows(grouped(ACTIVITY_GROUP_BY.MODULE)).map((row) => row.type);
  assert.ok(!types.includes("scTokenSize"), "its legacy type is still left out");
});

test("the hidden count reports what the list left out", () => {
  const types = [
    { type: "a", label: "A", category: "canvas" },
    { type: "b", label: "B", category: "legacy" },
    { type: "c", label: "C", category: "legacy" },
    { label: "no id", category: "legacy" }
  ];

  assert.equal(ActivityToggleList.hiddenCount(types), 2, "only real types count");
  assert.equal(ActivityToggleList.hiddenCount([]), 0);
  assert.deepEqual(ActivityToggleList.hiddenCategories(), ["legacy"]);
});

test("hiding is by category, and the caller can widen it", () => {
  const types = [
    { type: "a", label: "A", category: "canvas" },
    { type: "b", label: "B", category: "legacy" }
  ];
  const kept = ActivityToggleList.groups({
    isGM: true, types, availability: [], flushed: [],
    hiddenCategories: []
  });

  assert.equal(ActivityToggleList.rows(kept).length, 2, "an empty hidden list keeps everything");
  assert.equal(ActivityToggleList.isHidden({ category: "legacy" }), true);
  assert.equal(ActivityToggleList.isHidden({ category: "canvas" }), false);
  assert.equal(ActivityToggleList.isHidden({}), false);
});

test("a hidden legacy type keeps its stored state through a save", () => {
  const groups = grouped(ACTIVITY_GROUP_BY.CATEGORY);
  const stored = { scTokenSize: true };

  // The legacy type has no row, so the form cannot speak for it either way.
  const next = ActivityToggleList.mergeDisabledMap(stored, groups, { scTokenSize: false, scTeleport: true });
  assert.equal(next.scTokenSize, true, "hidden must not mean silently re-enabled");
});
