import test from "node:test";
import assert from "node:assert/strict";

const { ScTilePosition } = await import("../../scripts/support/ScTilePosition.js");

function asGeneration(generation, callback) {
  const previous = globalThis.game;
  globalThis.game = generation === undefined ? undefined : { release: { generation } };
  try {
    return callback();
  } finally {
    globalThis.game = previous;
  }
}

test("Foundry v14 places the tile by its centered anchor", () => {
  assert.deepEqual(
    asGeneration(14, () => ScTilePosition.centeredOn({ x: 250.4, y: 99.6 }, 100, 60)),
    { x: 250, y: 100, texture: { anchorX: 0.5, anchorY: 0.5 } }
  );
});

test("Foundry v13 places the tile by its top-left corner", () => {
  assert.deepEqual(
    asGeneration(13, () => ScTilePosition.centeredOn({ x: 250, y: 100 }, 100, 60)),
    { x: 200, y: 70, texture: {} }
  );
});

test("an unknown release uses the v14 placement", () => {
  assert.deepEqual(
    asGeneration(undefined, () => ScTilePosition.centeredOn({ x: 10, y: 20 }, 4, 4)),
    { x: 10, y: 20, texture: { anchorX: 0.5, anchorY: 0.5 } }
  );
});
