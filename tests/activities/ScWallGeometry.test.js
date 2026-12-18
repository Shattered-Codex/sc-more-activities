import test from "node:test";
import assert from "node:assert/strict";

globalThis.canvas = null;

const { ScWallGeometry } = await import("../../scripts/activities/wall/ScWallGeometry.js");
const { ScWallConfig } = await import("../../scripts/activities/wall/ScWallConfig.js");

const SCENE = { grid: { size: 100, distance: 5 } };

function panels(points, options = {}) {
  return ScWallGeometry.calculateSegments(points, "panels", {
    scene: SCENE,
    panelSize: 10,
    ...options
  });
}

function straightPath(length) {
  return [{ x: 0, y: 0 }, { x: length * 20, y: 0 }];
}

function horizontalPanelBounds(segments) {
  return segments.map(({ x1, x2 }) => [x1 / 20, x2 / 20]);
}

test("existing activities and unknown length modes retain fixed panel sizes", () => {
  for (const panelLengthMode of [undefined, "fixed", "unknown"]) {
    const config = ScWallConfig.fromActivity({ wall: { panelSize: "10", panelLengthMode } });
    assert.equal(config.panelLengthMode, "fixed");
    assert.deepEqual(panels(straightPath(5), config), []);
    assert.deepEqual(horizontalPanelBounds(panels(straightPath(15), config)), [[0, 10]]);
  }
});

test("up-to panel mode creates partial panels in short and long paths", () => {
  const config = ScWallConfig.fromActivity({ wall: { panelSize: "10", panelLengthMode: "upTo" } });
  assert.equal(config.panelLengthMode, "upTo");
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(5), config)), [[0, 5]]);
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(10), config)), [[0, 10]]);
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(15), config)), [[0, 10], [10, 15]]);
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(23), config)), [[0, 10], [10, 20], [20, 23]]);
});

test("partial panels start after the configured spacing and never occupy an unfinished gap", () => {
  const options = { panelLengthMode: "upTo", panelSpacing: 3 };
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(12), options)), [[0, 10]]);
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(13), options)), [[0, 10]]);
  assert.deepEqual(horizontalPanelBounds(panels(straightPath(15), options)), [[0, 10], [13, 15]]);
});

test("flexible panels preserve spacing between shorter panels on consecutive path sections", () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }];
  const options = { panelLengthMode: "upTo", panelSpacing: 3 };
  assert.deepEqual(horizontalPanelBounds(panels(points, options)), [[0, 5], [8, 10]]);
  assert.deepEqual(horizontalPanelBounds(panels(points, { ...options, maxPanels: 1 })), [[0, 5]]);
});

test("flexible spacing follows the path around corners", () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(panels(points, { panelLengthMode: "upTo", panelSpacing: 3 }), [
    { x1: 0, y1: 0, x2: 100, y2: 0 },
    { x1: 100, y1: 60, x2: 100, y2: 100 }
  ]);
});

test("an unfinished spacing gap continues across multiple path sections", () => {
  const points = [{ x: 0, y: 0 }, { x: 240, y: 0 }, { x: 250, y: 0 }, { x: 300, y: 0 }];
  assert.deepEqual(horizontalPanelBounds(panels(points, {
    panelLengthMode: "upTo",
    panelSpacing: 3
  })), [[0, 10], [13, 15]]);
});

test("fixed mode retains its original spacing behavior at path points", () => {
  const points = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 400, y: 0 }];
  assert.deepEqual(horizontalPanelBounds(panels(points, {
    panelLengthMode: "fixed",
    panelSpacing: 3
  })), [[0, 10], [10, 20]]);
});

test("a partial panel counts toward the maximum across the entire wall path", () => {
  const points = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }];
  const options = { panelLengthMode: "upTo", maxPanels: 3 };
  assert.deepEqual(panels(points, options), [
    { x1: 0, y1: 0, x2: 200, y2: 0 },
    { x1: 200, y1: 0, x2: 300, y2: 0 },
    { x1: 300, y1: 0, x2: 300, y2: 200 }
  ]);
  assert.deepEqual(panels(points, { ...options, maxPanels: 0 }), []);
});

test("a diagonal short panel reaches the chosen endpoint", () => {
  assert.deepEqual(panels([{ x: 200, y: 200 }, { x: 140, y: 120 }], { panelLengthMode: "upTo" }), [
    { x1: 200, y1: 200, x2: 140, y2: 120 }
  ]);
});

test("a partial panel does not extend beyond a scene boundary due to rounding", () => {
  const segments = panels([{ x: 3, y: 268 }, { x: 0, y: 0 }], { panelLengthMode: "upTo" });
  assert.equal(segments.length, 2);
  assert.equal(segments[1].x2, 0);
  assert.equal(segments[1].y2, 0);
});

test("a tiny remainder that would round to a zero-length Foundry wall is skipped", () => {
  const segments = panels([{ x: 100, y: 100 }, { x: 300, y: 101 }], { panelLengthMode: "upTo" });
  assert.equal(segments.length, 1);
  assert.equal(Math.round(segments[0].x2), 300);
  assert.equal(Math.round(segments[0].y2), 101);
});

test("zero panel size and zero-length paths create no panels in either mode", () => {
  for (const panelLengthMode of ["fixed", "upTo"]) {
    assert.deepEqual(panels(straightPath(15), { panelLengthMode, panelSize: 0 }), []);
    assert.deepEqual(panels(straightPath(0), { panelLengthMode }), []);
  }
});
