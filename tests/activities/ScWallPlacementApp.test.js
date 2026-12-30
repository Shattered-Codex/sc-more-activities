import test from "node:test";
import assert from "node:assert/strict";

const BUTTONS = [
  ".sc-ma-wall-place",
  ".sc-ma-wall-facing",
  ".sc-ma-wall-next",
  ".sc-ma-wall-finish",
  ".sc-ma-wall-clear",
  ".sc-ma-wall-cancel"
];

class ApplicationV2 {
  constructor() {
    this.buttonHandlers = new Map();
    this.renders = 0;
    this.closed = false;
    this.element = {
      querySelector: (selector) => (BUTTONS.includes(selector) ? this.#control(selector) : null),
      querySelectorAll: () => []
    };
  }

  #control(selector) {
    return {
      addEventListener: (name, handler) => {
        this.buttonHandlers.set(`${selector}:${name}`, handler);
      }
    };
  }

  async _onRender() {}

  render() {
    this.renders += 1;
    return this;
  }

  async close() {
    this.closed = true;
  }
}

globalThis.foundry = {
  applications: {
    api: {
      ApplicationV2,
      HandlebarsApplicationMixin: (Base) => Base
    },
    instances: new Map()
  }
};

globalThis.game = {
  i18n: {
    localize(key) {
      return key;
    }
  }
};

globalThis.ui = {
  notifications: {
    warn() {},
    info() {}
  },
  windows: {}
};

const { ScCanvasActivityService } = await import("../../scripts/activities/canvas/ScCanvasActivityService.js");
const { ScWallPlacementApp } = await import("../../scripts/activities/wall/ScWallPlacementApp.js");

test("minimizes open document windows during wall placement and restores them on close", async(t) => {
  class DocumentSheetV2 {}
  class FakeWindow {
    constructor() {
      this.minimized = false;
      this.rendered = true;
    }

    minimize() {
      this.minimized = true;
    }

    maximize() {
      this.minimized = false;
    }
  }
  class FakeSheet extends DocumentSheetV2 {
    constructor() {
      super();
      this.minimized = false;
      this.rendered = true;
    }

    minimize() {
      this.minimized = true;
    }

    maximize() {
      this.minimized = false;
    }
  }

  const legacy = new FakeWindow();
  const sheet = new FakeSheet();
  const coreUi = new FakeWindow();
  const origin = { id: "origin-token" };
  const scene = { id: "scene-1", grid: { size: 100, distance: 5 } };
  const originals = {
    documentSheet: foundry.applications.api.DocumentSheetV2,
    instances: foundry.applications.instances,
    windows: ui.windows,
    getOriginTokenDocument: ScCanvasActivityService.getOriginTokenDocument,
    getOriginTokenObject: ScCanvasActivityService.getOriginTokenObject
  };

  foundry.applications.api.DocumentSheetV2 = DocumentSheetV2;
  foundry.applications.instances = new Map([["sheet", sheet], ["core", coreUi]]);
  ui.windows = { legacy };
  globalThis.canvas = { scene };
  ScCanvasActivityService.getOriginTokenDocument = () => origin;
  ScCanvasActivityService.getOriginTokenObject = () => origin;

  t.after(() => {
    foundry.applications.api.DocumentSheetV2 = originals.documentSheet;
    foundry.applications.instances = originals.instances;
    ui.windows = originals.windows;
    ScCanvasActivityService.getOriginTokenDocument = originals.getOriginTokenDocument;
    ScCanvasActivityService.getOriginTokenObject = originals.getOriginTokenObject;
    delete globalThis.canvas;
  });

  const app = new ScWallPlacementApp({
    wall: {
      maxWalls: "1",
      wallType: "continuous",
      facing: "both",
      panelSize: "5",
      panelSpacing: "0",
      maxPanels: "",
      referenceRange: "0",
      maxLength: "60"
    }
  });

  await app._onRender({}, {});

  assert.equal(legacy.minimized, true);
  assert.equal(sheet.minimized, true);
  assert.equal(coreUi.minimized, false);

  await app.close();

  assert.equal(legacy.minimized, false);
  assert.equal(sheet.minimized, false);
  assert.equal(coreUi.minimized, false);
  assert.equal(app.closed, true);
});

const WALL_CONFIG = {
  maxWalls: "1",
  wallType: "continuous",
  facing: "both",
  panelSize: "5",
  panelSpacing: "0",
  maxPanels: "",
  referenceRange: "0",
  maxLength: "60"
};

function installPlacementGlobals(t) {
  const stageHandlers = new Map();
  const viewHandlers = new Map();

  globalThis.canvas = {
    scene: { id: "scene-1", grid: { size: 100, distance: 5 } },
    grid: { size: 100, getCenterPoint: (point) => point },
    stage: {
      on(name, handler) {
        stageHandlers.set(name, handler);
      },
      off(name, handler) {
        if (stageHandlers.get(name) === handler) {
          stageHandlers.delete(name);
        }
      }
    },
    app: {
      view: {
        addEventListener(name, handler) {
          viewHandlers.set(name, handler);
        },
        removeEventListener(name, handler) {
          if (viewHandlers.get(name) === handler) {
            viewHandlers.delete(name);
          }
        }
      }
    },
    canvasCoordinatesFromClient: (event) => ({ x: event.clientX, y: event.clientY })
  };

  const origin = { id: "origin-token", name: "Origin" };
  const originals = {
    getOriginTokenDocument: ScCanvasActivityService.getOriginTokenDocument,
    getOriginTokenObject: ScCanvasActivityService.getOriginTokenObject,
    getTokenCenter: ScCanvasActivityService.getTokenCenter
  };

  ScCanvasActivityService.getOriginTokenDocument = () => origin;
  ScCanvasActivityService.getOriginTokenObject = () => origin;
  ScCanvasActivityService.getTokenCenter = () => ({ x: 0, y: 0 });

  const warnings = [];
  const previousWarn = ui.notifications.warn;
  ui.notifications.warn = (message) => warnings.push(message);

  t.after(() => {
    for (const [key, value] of Object.entries(originals)) {
      ScCanvasActivityService[key] = value;
    }
    ui.notifications.warn = previousWarn;
    delete globalThis.canvas;
  });

  return { stageHandlers, viewHandlers, warnings };
}

function stageClick({ x, y }) {
  return {
    data: {
      originalEvent: {
        button: 0,
        clientX: x,
        clientY: y,
        preventDefault() {},
        stopPropagation() {}
      }
    }
  };
}

async function placeTwoPointWall(app, stageHandlers) {
  await app._onRender({}, {});
  await app.buttonHandlers.get(".sc-ma-wall-place:click")();
  await stageHandlers.get("mouseup")(stageClick({ x: 0, y: 0 }));
  await stageHandlers.get("mouseup")(stageClick({ x: 100, y: 0 }));
  assert.equal(app.placementPoints.length, 2);
}

test("closes the window and rejects the use when submission throws", async(t) => {
  const { stageHandlers } = installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  const result = app.place(async() => { throw new Error("wall creation failed"); });
  const rejected = assert.rejects(result, /wall creation failed/);

  await placeTwoPointWall(app, stageHandlers);
  await app.buttonHandlers.get(".sc-ma-wall-finish:click")();
  await rejected;
  assert.equal(app.closed, true);
});

test("closes the window and returns the refusal", async(t) => {
  const { stageHandlers } = installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  const refusal = { ok: false };
  const result = app.place(async() => refusal);

  await placeTwoPointWall(app, stageHandlers);
  await app.buttonHandlers.get(".sc-ma-wall-finish:click")();
  assert.equal(await result, refusal);
  assert.equal(app.closed, true);
});

test("commits a short path in up-to panel mode and retains the fixed default", async(t) => {
  const { stageHandlers, warnings } = installPlacementGlobals(t);
  const wall = { ...WALL_CONFIG, wallType: "panels", panelSize: "10" };
  const fixed = new ScWallPlacementApp({ wall });
  const fixedResult = fixed.place(async() => ({ ok: true }));
  await placeTwoPointWall(fixed, stageHandlers);
  await fixed.buttonHandlers.get(".sc-ma-wall-finish:click")();
  assert.equal(fixed.allWalls.length, 0);
  assert.ok(warnings.includes("No valid wall segments could be created."));
  await fixed.close();
  assert.equal(await fixedResult, null);

  const flexible = new ScWallPlacementApp({ wall: { ...wall, panelLengthMode: "upTo" } });
  const flexibleResult = flexible.place(async() => ({ ok: true }));
  await placeTwoPointWall(flexible, stageHandlers);
  await flexible.buttonHandlers.get(".sc-ma-wall-finish:click")();
  assert.deepEqual(flexible.allWalls[0].segments, [{ x1: 0, y1: 0, x2: 100, y2: 0 }]);
  assert.equal((await flexible._prepareContext()).panelLengthMode, "upTo");
  assert.deepEqual(await flexibleResult, { ok: true });
});

test("warns instead of swallowing a placement click that maps to no position", async(t) => {
  const { stageHandlers, warnings } = installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  await app._onRender({}, {});
  await app.buttonHandlers.get(".sc-ma-wall-place:click")();

  globalThis.canvas.canvasCoordinatesFromClient = () => ({ x: NaN, y: NaN });
  await stageHandlers.get("mouseup")(stageClick({ x: 10, y: 10 }));

  assert.deepEqual(warnings, ["The requested canvas position is invalid."]);
  assert.deepEqual(app.placementPoints, []);
  // Placement stays armed so the next click can still land.
  assert.equal(app.isPlacing, true);
});

async function placeSnappedPoint(t, snapMode, { gridless = false } = {}) {
  const { stageHandlers } = installPlacementGlobals(t);
  globalThis.canvas.grid.getCenterPoint = () => ({ x: 50, y: 50 });
  globalThis.canvas.grid.isGridless = gridless;
  globalThis.canvas.grid.getSnappedPoint = (_point, { mode }) => (mode === 0xF0 ? { x: 100, y: 0 } : { x: -1, y: -1 });

  const wall = { ...WALL_CONFIG };
  if (snapMode !== undefined) {
    wall.snapMode = snapMode;
  }
  const app = new ScWallPlacementApp({ wall });
  await app._onRender({}, {});
  await app.buttonHandlers.get(".sc-ma-wall-place:click")();
  await stageHandlers.get("mouseup")(stageClick({ x: 83.6, y: 41.2 }));
  return app.placementPoints[0];
}

test("keeps snapping wall points to grid centers when the activity has no snap mode", async(t) => {
  // Activities saved before the option existed must keep placing points exactly as before.
  assert.deepEqual(await placeSnappedPoint(t, undefined), { x: 50, y: 50 });
});

test("snaps wall points only to grid vertices in grid mode", async(t) => {
  assert.deepEqual(await placeSnappedPoint(t, "grid"), { x: 100, y: 0 });
});

test("places wall points freely in grid mode on a gridless scene", async(t) => {
  assert.deepEqual(await placeSnappedPoint(t, "grid", { gridless: true }), { x: 84, y: 41 });
});

test("places wall points where the user clicks in free mode", async(t) => {
  assert.deepEqual(await placeSnappedPoint(t, "free"), { x: 84, y: 41 });
});

test("minimizes the placement window while placing and restores it when placing stops", async(t) => {
  const { stageHandlers, viewHandlers } = installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  app.minimized = false;
  app.minimize = async() => {
    app.minimized = true;
  };
  app.maximize = async() => {
    app.minimized = false;
  };
  await app._onRender({}, {});

  await app.buttonHandlers.get(".sc-ma-wall-place:click")();
  assert.equal(app.minimized, true);

  await stageHandlers.get("mouseup")(stageClick({ x: 0, y: 0 }));
  assert.equal(app.minimized, true);

  await viewHandlers.get("contextmenu")({ preventDefault() {}, stopPropagation() {} });
  assert.equal(app.isPlacing, false);
  assert.equal(app.minimized, false);
});

for (const ok of [true, false]) {
  test(`closing during a submission waits for its outcome (${ok ? "placed" : "refused"})`, async(t) => {
    const { stageHandlers } = installPlacementGlobals(t);
    const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
    let answer;
    let settled = false;
    const result = app.place(() => new Promise((resolve) => { answer = resolve; }));
    result.then(() => { settled = true; });
    await placeTwoPointWall(app, stageHandlers);

    const finishing = app.buttonHandlers.get(".sc-ma-wall-finish:click")();
    await Promise.all([app.close(), app.close()]);
    assert.equal(settled, false, "the walls may still be created");

    answer({ ok, count: 1 });
    await finishing;
    assert.deepEqual(await result, { ok, count: 1 });
  });
}

test("closing a draft settles without submitting, even if Finish is already queued", async(t) => {
  const { stageHandlers } = installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  const submit = t.mock.fn(async() => ({ ok: true }));
  const result = app.place(submit);
  await placeTwoPointWall(app, stageHandlers);

  await Promise.all([app.close(), app.buttonHandlers.get(".sc-ma-wall-finish:click")()]);
  assert.equal(await result, null);
  await app.buttonHandlers.get(".sc-ma-wall-place:click")();
  assert.equal(stageHandlers.size, 0);
  assert.equal(submit.mock.callCount(), 0);
});

test("cancel does not settle the use before the Foundry window finishes closing", async(t) => {
  installPlacementGlobals(t);
  const app = new ScWallPlacementApp({ wall: { ...WALL_CONFIG } });
  let finishClose;
  t.mock.method(ApplicationV2.prototype, "close", () => new Promise((resolve) => {
    finishClose = resolve;
  }));
  const result = app.place(async() => ({ ok: true }));
  const closing = app.close();
  let settled = false;
  result.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);

  finishClose();
  await closing;
  assert.equal(await result, null);
});
