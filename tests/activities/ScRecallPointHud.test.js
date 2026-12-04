import test from "node:test";
import assert from "node:assert/strict";

const { ScRecallPointHud } = await import("../../scripts/activities/recall/ScRecallPointHud.js");

const MODULE = "sc-more-activities";
const HIDE_KEY = `${MODULE}.hideRecallPointHudButton`;

globalThis.HTMLElement ??= class {};
const listeners = new Map();
globalThis.Hooks = { on(event, fn) { listeners.set(event, fn); } };
ScRecallPointHud.registerHooks();
const renderHud = listeners.get("renderTokenHUD");

function column() {
  const children = [];
  return {
    children,
    querySelector(selector) {
      return selector === "[data-sc-ma-recall-point]"
        ? children.find((child) => Object.hasOwn(child.dataset, "scMaRecallPoint")) ?? null
        : null;
    },
    append(child) { children.push(child); }
  };
}

function render({ isGM = true, hide } = {}) {
  const settings = new Map();
  if (hide !== undefined) {
    settings.set(HIDE_KEY, {});
  }
  globalThis.game = {
    user: { isGM },
    i18n: { has: () => false, localize: (key) => key },
    settings: {
      settings,
      get: (module, key) => (module === MODULE && key === "hideRecallPointHudButton" ? hide : undefined)
    }
  };
  globalThis.document = {
    createElement: () => ({
      dataset: {},
      setAttribute() {},
      addEventListener() {}
    })
  };
  const left = column();
  const root = { querySelector: (selector) => (selector === ".col.left" ? left : null) };
  const token = { getFlag: () => undefined };
  renderHud({ document: token, render() {} }, [root]);
  return left.children;
}

test("the GM sees the recall point button by default", () => {
  assert.equal(render({ hide: false }).length, 1);
  // Before the setting is registered the button keeps showing.
  assert.equal(render().length, 1);
});

test("the world setting hides the recall point button", () => {
  assert.deepEqual(render({ hide: true }), []);
});

test("players never see the recall point button", () => {
  assert.deepEqual(render({ isGM: false, hide: false }), []);
});

function openHud({ hide, rendered = true } = {}) {
  const children = render({ hide: false });
  const left = column();
  left.children.push(...children);
  for (const child of left.children) {
    child.remove = () => left.children.splice(left.children.indexOf(child), 1);
  }
  const element = Object.assign(new HTMLElement(), {
    querySelector: (selector) => (selector === ".col.left" ? left : left.querySelector(selector))
  });
  let renders = 0;
  globalThis.canvas = {
    hud: { token: { rendered, element, document: { getFlag: () => undefined }, render() { renders += 1; } } }
  };
  globalThis.game.settings.get = (module, key) => (key === "hideRecallPointHudButton" ? hide : undefined);
  return { left, renders: () => renders };
}

test("turning the setting on removes the button from an open HUD without re-rendering it", () => {
  for (const event of ["createSetting", "updateSetting"]) {
    const hud = openHud({ hide: true });
    listeners.get(event)({ key: `${MODULE}.canvasResultCards` });
    assert.equal(hud.left.children.length, 1, `${event}: another setting leaves the button`);
    listeners.get(event)({ key: HIDE_KEY });
    assert.deepEqual(hud.left.children, [], event);
    assert.equal(hud.renders(), 0, event);
  }
});

test("turning the setting off adds the button back to an open HUD once", () => {
  const hud = openHud({ hide: false });
  hud.left.children.length = 0;
  listeners.get("updateSetting")({ key: HIDE_KEY });
  listeners.get("updateSetting")({ key: HIDE_KEY });
  assert.equal(hud.left.children.length, 1);
  assert.equal(hud.renders(), 0);
});

test("a closed Token HUD is left alone", () => {
  const hud = openHud({ hide: true, rendered: false });
  listeners.get("updateSetting")({ key: HIDE_KEY });
  assert.equal(hud.left.children.length, 1);
  assert.equal(hud.renders(), 0);
});
