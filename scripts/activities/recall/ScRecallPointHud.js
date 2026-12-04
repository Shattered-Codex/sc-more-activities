import { Constants } from "../../constants/Constants.js";
import { SETTINGS_KEYS } from "../../constants/SettingsKeys.js";
import { ModuleSettings } from "../../settings/ModuleSettings.js";
import { Logger } from "../../support/Logger.js";

const FLAG = "recallPoint";
const SETTING_ID = `${Constants.MODULE_ID}.${SETTINGS_KEYS.HIDE_RECALL_POINT_HUD_BUTTON}`;

/**
 * A GM-only Token HUD button that marks a token (usually an innkeeper NPC) as
 * a recall point characters can bind as their home. A world setting hides it
 * for tables that do not use recall points; existing marks are kept.
 */
export class ScRecallPointHud {
  static registerHooks() {
    Hooks.on("renderTokenHUD", ScRecallPointHud.#onRender);
    // A world setting is a Setting document: its first save creates it and
    // later saves update it, on every client.
    Hooks.on("createSetting", ScRecallPointHud.#onSettingChange);
    Hooks.on("updateSetting", ScRecallPointHud.#onSettingChange);
  }

  /**
   * Adds or removes the button on a Token HUD left open while the setting
   * changes. Only the button is touched: re-rendering the whole HUD would
   * throw away an elevation or resource value someone is still typing.
   */
  static #onSettingChange(setting) {
    if (setting?.key !== SETTING_ID) {
      return;
    }
    const hud = canvas?.hud?.token;
    if (!hud?.rendered) {
      return;
    }
    if (ScRecallPointHud.#isVisible()) {
      ScRecallPointHud.#onRender(hud, hud.element);
      return;
    }
    const root = ScRecallPointHud.#root(hud.element);
    root?.querySelector?.("[data-sc-ma-recall-point]")?.remove?.();
  }

  static #isVisible() {
    return game?.user?.isGM === true && ModuleSettings.isRecallPointHudButtonVisible();
  }

  static #root(html) {
    return html instanceof HTMLElement ? html : html?.[0];
  }

  static #onRender(hud, html) {
    const column = ScRecallPointHud.#root(html)?.querySelector?.(".col.left");
    const token = hud?.document ?? hud?.object?.document ?? null;
    if (!ScRecallPointHud.#isVisible() || !column || !token || column.querySelector("[data-sc-ma-recall-point]")) {
      return;
    }

    const marked = token.getFlag?.(Constants.MODULE_ID, FLAG) === true;
    const label = Constants.localize(
      `SCMOREACTIVITIES.Activities.ScRecall.Hud.${marked ? "Unmark" : "Mark"}`,
      marked ? "Remove recall point" : "Mark as recall point"
    );
    const button = document.createElement("button");
    button.type = "button";
    button.className = `control-icon sc-more-activities${marked ? " active" : ""}`;
    button.dataset.scMaRecallPoint = "";
    button.dataset.tooltip = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = '<i class="sc-ma-recall-icon sc-ma-recall-icon--bind" inert></i>';
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      try {
        if (marked) {
          await token.unsetFlag(Constants.MODULE_ID, FLAG);
        } else {
          await token.setFlag(Constants.MODULE_ID, FLAG, true);
        }
        hud.render?.();
      } catch (error) {
        Logger.error("Could not toggle the recall point.", error);
      }
    });
    column.append(button);
  }
}
