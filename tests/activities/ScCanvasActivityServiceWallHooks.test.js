import test from "node:test";
import assert from "node:assert/strict";

const { ScCanvasActivityService } = await import("../../scripts/activities/canvas/ScCanvasActivityService.js");
const { WALL_TARGET_SOURCES } = await import("../../scripts/activities/canvas/ScCanvasActivityConstants.js");
const { HOOKS } = await import("../../scripts/constants/Hooks.js");

function makeToken({ id, x, y, actor = null }) {
  return {
    id,
    name: id,
    x,
    y,
    width: 1,
    height: 1,
    actor
  };
}

function installWallGlobals(t) {
  const actor = { id: "actor-1", uuid: "Actor.actor-1" };
  const origin = makeToken({ id: "origin-token", x: 100, y: 100, actor });
  const target = makeToken({ id: "target-token", x: 300, y: 100 });
  // Core hands TokenDocuments back from getActiveTokens(_, true), not the
  // placeable wrappers: mocking the placeable shape hid a broken fallback.
  actor.getActiveTokens = () => [origin];
  const tokens = new Map([[origin.id, origin], [target.id, target]]);
  tokens.contents = [origin, target];

  const created = [];
  const scene = {
    id: "scene-1",
    dimensions: { width: 2000, height: 2000 },
    grid: { size: 100, distance: 5 },
    tokens,
    async createEmbeddedDocuments(documentName, documents, options) {
      created.push({ documentName, documents, options });
      return documents;
    }
  };
  const user = {
    id: "user-1",
    isGM: true,
    targets: new Set([{ document: target }])
  };
  const activity = {
    uuid: "Activity.wall",
    actor,
    wall: {
      allowPlayerRequests: false,
      blocksMovement: true,
      blocksSight: true,
      blocksSound: false,
      maxLength: 60,
      maxWalls: 2,
      referenceRange: 0,
      targetSource: WALL_TARGET_SOURCES.TARGETS,
      wallType: "continuous"
    }
  };
  const hookCalls = [];

  globalThis.game = {
    i18n: { localize: (key) => key, format: (key) => key },
    scenes: { get: (id) => id === scene.id ? scene : null },
    user,
    users: { get: (id) => id === user.id ? user : null }
  };
  globalThis.canvas = {
    scene,
    grid: { size: 100 },
    tokens: { controlled: [], get: (id) => tokens.get(id) }
  };
  globalThis.Hooks = {
    callAll(name, payload) {
      hookCalls.push({ name, payload });
      for (const wall of payload.walls) {
        wall.flags["test-integration"] = { decorated: true };
      }
    }
  };
  globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
  globalThis.fromUuid = async(uuid) => uuid === activity.uuid ? activity : null;

  t.after(() => {
    delete globalThis.canvas;
    delete globalThis.fromUuid;
    delete globalThis.game;
    delete globalThis.Hooks;
    delete globalThis.ui;
  });

  return { activity, created, hookCalls, origin, scene, user };
}

function assertDecoratedCreation(fixture) {
  assert.equal(fixture.hookCalls.length, 1);
  assert.equal(fixture.hookCalls[0].name, HOOKS.PREPARE_WALL_DOCUMENTS);
  assert.equal(fixture.hookCalls[0].payload.activity, fixture.activity);
  assert.equal(fixture.hookCalls[0].payload.scene, fixture.scene);
  assert.equal(fixture.hookCalls[0].payload.user, fixture.user);
  assert.equal(fixture.created.length, 1);
  assert.equal(fixture.created[0].documentName, "Wall");
  assert.equal(fixture.created[0].documents, fixture.hookCalls[0].payload.walls);
  assert.deepEqual(fixture.created[0].documents[0].flags["test-integration"], { decorated: true });
  assert.deepEqual(fixture.created[0].documents[0].flags["sc-more-activities"], {
    activityUuid: fixture.activity.uuid,
    source: "sc-wall"
  });
  assert.deepEqual(fixture.created[0].options, { isUndo: true });
}

test("target-based wall creation exposes mutable Wall data before document creation", async(t) => {
  const fixture = installWallGlobals(t);

  const result = await ScCanvasActivityService.executeWall(fixture.activity);

  assert.equal(result.ok, true);
  assertDecoratedCreation(fixture);
});

test("wall placement denied by player request settings emits no hook and creates no documents", async(t) => {
  const fixture = installWallGlobals(t);
  t.mock.method(console, "error", () => {});
  fixture.user.isGM = false;

  const result = await ScCanvasActivityService.executeWallPlacement(fixture.activity, {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 150, y: 150 }, { x: 350, y: 150 }] }]
  });

  assert.equal(result.ok, false);
  assert.equal(fixture.hookCalls.length, 0);
  assert.equal(fixture.created.length, 0);
});

test("placed wall creation exposes mutable Wall data before document creation", async(t) => {
  const fixture = installWallGlobals(t);

  const result = await ScCanvasActivityService.executeWallPlacement(fixture.activity, {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 150, y: 150 }, { x: 350, y: 150 }] }]
  });

  assert.equal(result.ok, true);
  assertDecoratedCreation(fixture);
});

test("wall placement uses the activity length mode to create partial panels", async(t) => {
  const fixture = installWallGlobals(t);
  Object.assign(fixture.activity.wall, {
    wallType: "panels",
    panelSize: "10",
    tileImage: "stone.webp"
  });
  const placement = {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 150, y: 150 }, { x: 250, y: 150 }] }]
  };

  const fixed = await ScCanvasActivityService.executeWallPlacement(fixture.activity, placement);
  assert.equal(fixed.ok, false);
  assert.equal(fixture.created.length, 0);

  fixture.activity.wall.panelLengthMode = "upTo";
  const flexible = await ScCanvasActivityService.executeWallPlacement(fixture.activity, placement);
  assert.equal(flexible.ok, true);
  assert.equal(fixture.hookCalls.length, 1);
  assert.equal(fixture.created.length, 1);
  const [wall] = fixture.created[0].documents;
  assert.deepEqual(wall.c, [150, 150, 250, 150]);
  assert.equal(wall.flags["sc-more-activities"].visual.tile.src, "stone.webp");
});

test("wall placement respects spacing between shorter panels across path points", async(t) => {
  const fixture = installWallGlobals(t);
  Object.assign(fixture.activity.wall, {
    wallType: "panels",
    panelLengthMode: "upTo",
    panelSize: "10",
    panelSpacing: "3"
  });

  const result = await ScCanvasActivityService.executeWallPlacement(fixture.activity, {
    originTokenId: fixture.origin.id,
    walls: [{
      points: [{ x: 150, y: 150 }, { x: 250, y: 150 }, { x: 350, y: 150 }]
    }]
  });

  assert.equal(result.ok, true);
  assert.equal(fixture.created.length, 1);
  assert.deepEqual(fixture.created[0].documents.map((wall) => wall.c), [
    [150, 150, 250, 150],
    [310, 150, 350, 150]
  ]);
});

test("wall placement accepts a diagonal corner only for square range", async(t) => {
  const fixture = installWallGlobals(t);
  fixture.activity.wall.referenceRange = 30;
  const placement = {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 750, y: 750 }, { x: 750, y: 650 }] }]
  };

  fixture.activity.wall.rangeShape = "circle";
  const circular = await ScCanvasActivityService.executeWallPlacement(fixture.activity, placement);
  assert.equal(circular.ok, false);
  assert.equal(fixture.created.length, 0);

  fixture.activity.wall.rangeShape = "square";
  const square = await ScCanvasActivityService.executeWallPlacement(fixture.activity, placement);
  assert.equal(square.ok, true);
  assert.equal(fixture.created.length, 1);
});

test("placed wall creation stores the configured visuals on the walls before the hook", async(t) => {
  const fixture = installWallGlobals(t);
  Object.assign(fixture.activity.wall, { lineVisibility: "gm", lineColor: "#123456", tileImage: "stone.webp" });

  const result = await ScCanvasActivityService.executeWallPlacement(fixture.activity, {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 150, y: 150 }, { x: 350, y: 150 }] }]
  });

  assert.equal(result.ok, true);
  // The Drawing and Tile come from the createWall hook, not from this operation.
  assert.deepEqual(fixture.created.map((entry) => entry.documentName), ["Wall"]);
  const visual = fixture.hookCalls[0].payload.walls[0].flags["sc-more-activities"].visual;
  assert.equal(visual.index, 0);
  assert.equal(typeof visual.group, "string");
  assert.deepEqual(visual.line, { color: "#123456", hidden: true, width: 6 });
  assert.deepEqual(visual.tile, { src: "stone.webp", ring: false, thickness: 100, extension: 0 });
});

test("a vetoed creation returning no walls is refused", async(t) => {
  const fixture = installWallGlobals(t);
  t.mock.method(fixture.scene, "createEmbeddedDocuments", async() => []);

  const result = await ScCanvasActivityService.executeWallPlacement(fixture.activity, {
    originTokenId: fixture.origin.id,
    walls: [{ points: [{ x: 150, y: 150 }, { x: 350, y: 150 }] }]
  });

  assert.equal(result.ok, false);
  assert.equal(result.message, "No walls were created.");
});

for (const late of [false, true]) {
  test(`a player's request ${late ? "answered after its deadline creates no walls" : "in time creates the walls"}`, async(t) => {
    const fixture = installWallGlobals(t);
    t.mock.method(console, "error", () => {});
    const { user: gm, activity, origin } = fixture;
    const player = { id: "player-1", isGM: false };
    activity.wall.allowPlayerRequests = true;
    activity.actor.testUserPermission = () => true;
    const previousQueries = globalThis.CONFIG;
    globalThis.CONFIG = { queries: {} };
    t.after(() => { globalThis.CONFIG = previousQueries; });
    ScCanvasActivityService.registerQueries();
    game.time = { serverTime: 1000 };
    game.users = { get: (id) => [gm, player].find((user) => user.id === id), find: (check) => [gm, player].find(check) };
    gm.active = true;
    gm.query = async(id, payload, { timeout }) => {
      // Refused while the sender still waits, so a late answer cannot follow a refund.
      assert.ok(timeout >= 30000);
      game.time.serverTime += late ? 20001 : 19999;
      game.user = gm;
      return CONFIG.queries[id](JSON.parse(JSON.stringify(payload)));
    };
    game.user = player;

    const result = await ScCanvasActivityService.executeWallPlacement(activity, {
      originTokenId: origin.id,
      walls: [{ points: [{ x: 150, y: 150 }, { x: 350, y: 150 }] }]
    });

    assert.equal(result.ok, !late);
    assert.equal(fixture.created.length, late ? 0 : 1);
  });
}
