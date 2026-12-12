import { Constants } from "../constants/Constants.js";
import { HOOKS } from "../constants/Hooks.js";
import { ActivityAvailability } from "../availability/ActivityAvailability.js";
import { Logger } from "../support/Logger.js";
import { SETTINGS_KEYS } from "../constants/SettingsKeys.js";
import { ACTIVITY_GROUP_BY, ActivityToggleList } from "./ActivityToggleList.js";
import { ActivityCatalogApp } from "../applications/ActivityCatalogApp.js";
import { ModuleSettingsCatalog, SETTING_FIELD_TYPES } from "./ModuleSettingsCatalog.js";
import { ModuleSettingsWriter } from "./ModuleSettingsWriter.js";

const api = foundry?.applications?.api ?? {};
const { ApplicationV2, HandlebarsApplicationMixin } = api;
if (!ApplicationV2 || !HandlebarsApplicationMixin) {
  throw new Error(`${Constants.MODULE_ID}: ApplicationV2 and HandlebarsApplicationMixin are required to render ModuleSettingsApp.`);
}

const MODULE_SETTINGS_MENU_KEY = `${Constants.MODULE_ID}.${SETTINGS_KEYS.MODULE_SETTINGS_MENU}`;
const FORM_ID = `${Constants.MODULE_ID}-module-settings`;

/**
 * The module's configuration window: an icon rail on the left, one scrollable
 * panel per section, and a footer carrying an unsaved-changes pill next to the
 * actions.
 *
 * Saving keeps the window open. A GM usually adjusts more than one tab in a
 * sitting, and closing on save would hide the confirmation it just earned.
 */
export class ModuleSettingsApp extends HandlebarsApplicationMixin(ApplicationV2) {
  #root = null;
  #activeTab = null;
  #baselines = {};
  #baselineValues = {};
  #availabilityHookId = null;
  #pendingSaves = new Map();
  #nextSaveId = 0;
  #saved = false;
  #inputListener;
  #keydownListener;
  #activityGroups = [];
  #pendingValues = null;
  #preserveBaselines = false;
  #search = "";

  static DEFAULT_OPTIONS = {
    id: FORM_ID,
    classes: ["sc-more-activities", "sc-ma-config-theme"],
    tag: "form",
    position: {
      width: 880,
      height: 620
    },
    window: {
      contentClasses: ["sc-ma-config-theme"],
      icon: "fa-solid fa-sliders",
      resizable: true,
      title: Constants.localize("SCMOREACTIVITIES.Settings.Window.Title", "More Activities — Configuration")
    }
  };

  static PARTS = {
    body: {
      template: `modules/${Constants.MODULE_ID}/templates/applications/module-settings.hbs`
    }
  };

  constructor(options = {}) {
    super(options);
    this.#inputListener = () => this.#refreshDirtyUI();
    this.#keydownListener = (event) => this.#handleTabKeydown(event);
  }

  static open(options = {}) {
    const app = new ModuleSettingsApp(options);
    app.render(true);
    return app;
  }

  /** Marks the settings-list button so it picks up the module's styling. */
  static bindSettingsButton(html) {
    const root = ModuleSettingsApp.#resolveRoot(html);
    if (!root) {
      return;
    }

    const candidates = root.querySelectorAll([
      `[data-setting-id="${MODULE_SETTINGS_MENU_KEY}"]`,
      `[data-menu-id="${MODULE_SETTINGS_MENU_KEY}"]`,
      `[data-key="${MODULE_SETTINGS_MENU_KEY}"]`,
      `[data-setting="${MODULE_SETTINGS_MENU_KEY}"]`
    ].join(","));

    for (const candidate of candidates) {
      const button = candidate instanceof HTMLButtonElement
        ? candidate
        : candidate.querySelector("button");
      if (button) {
        button.classList.add("sc-ma-module-settings-button");
      }
    }
  }

  async _prepareContext() {
    const isGM = this.#isGM();
    const groupBy = this.#groupBy();
    // Edits made but not saved, carried across a regroup: switching the
    // grouping re-renders the list, and losing pending work to a view change
    // would be indefensible.
    const pending = this.#pendingValues;

    // Snapshotted per render: the rows must match the DOM the dirty tracker
    // then reads back, even if a module registers a type while this is open.
    const activities = isGM
      ? ActivityToggleList.read({ isGM: true, groupBy, overrides: pending ?? {} })
      : { groups: [], hiddenCount: 0, issues: null };
    this.#activityGroups = activities.groups;

    const context = ModuleSettingsCatalog.buildContext({
      isGM,
      readSetting: (key) => (pending && Object.hasOwn(pending, key)
        ? pending[key]
        : ModuleSettingsApp.#readSetting(key)),
      activeTab: this.#activeTab,
      formId: FORM_ID,
      activityGroups: this.#activityGroups,
      activityGroupBy: groupBy,
      activityIssues: activities.issues,
      activityHiddenCount: activities.hiddenCount
    });

    this.#pendingValues = null;
    return context;
  }

  async _onRender(context, options) {
    await super._onRender(context, options);

    this.#unbindRoot();
    this.#root = this.element;
    this.#activeTab = context?.activeTab ?? this.#activeTab;

    this.#availabilityHookId ??= Hooks.on(
      HOOKS.ACTIVITY_AVAILABILITY_CHANGED,
      (payload) => this.#followStoredAvailability(payload)
    );

    this.#root.addEventListener("click", (event) => this.#handleClick(event));
    this.#root.addEventListener("input", (event) => {
      if (event.target?.matches?.("[data-activity-search]")) {
        this.#search = String(event.target.value ?? "");
        this.#applySearch();
        return;
      }
      this.#inputListener();
    });
    this.#root.addEventListener("change", this.#inputListener);
    this.#root.addEventListener("keydown", this.#keydownListener);
    // A form tag without a submit handler would reload the page on Enter.
    this.#root.addEventListener("submit", (event) => event.preventDefault());

    // A regroup keeps the baselines it re-rendered from, so a pending edit
    // still reads as dirty afterwards.
    if (this.#preserveBaselines) {
      this.#preserveBaselines = false;
    } else {
      this.#captureBaselines();
      this.#saved = false;
    }
    this.#applySearch();
    this.#refreshDirtyUI();
  }

  _onClose(options) {
    if (this.#availabilityHookId !== null) {
      Hooks.off(HOOKS.ACTIVITY_AVAILABILITY_CHANGED, this.#availabilityHookId);
      this.#availabilityHookId = null;
    }
    this.#unbindRoot();
    this.#root = null;
    super._onClose?.(options);
  }

  // ---------------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------------

  selectTab(tabId) {
    const resolved = ModuleSettingsCatalog.resolveTab(tabId, this.#isGM());
    if (!resolved || resolved !== tabId) {
      return;
    }
    this.#activeTab = resolved;

    const root = this.#root;
    if (!root) {
      return;
    }

    for (const button of root.querySelectorAll("[data-tab-target]")) {
      const active = button.dataset.tabTarget === resolved;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.setAttribute("tabindex", active ? "0" : "-1");
    }
    for (const panel of root.querySelectorAll("[data-tab-panel]")) {
      panel.hidden = panel.dataset.tabPanel !== resolved;
    }
  }

  #handleTabKeydown(event) {
    const tab = event.target instanceof HTMLElement ? event.target.closest('[role="tab"]') : null;
    const tablist = tab?.closest?.('[role="tablist"]');
    if (!tab || !tablist) {
      return;
    }

    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]:not([disabled])'));
    const index = tabs.indexOf(tab);
    if (index < 0) {
      return;
    }

    let nextIndex = null;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        nextIndex = (index + 1) % tabs.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        nextIndex = (index - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = tabs.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const next = tabs[nextIndex];
    next?.focus?.();
    next?.click?.();
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  #handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    switch (target.dataset.action) {
      case "switchTab":
        event.preventDefault();
        this.selectTab(target.dataset.tabTarget);
        break;
      case "setGrouping":
        event.preventDefault();
        void this.#setGrouping(target.dataset.groupBy);
        break;
      case "openCatalog":
        event.preventDefault();
        ActivityCatalogApp.open();
        break;
      case "resetActiveTab":
        event.preventDefault();
        this.resetActiveTab();
        break;
      case "save":
        event.preventDefault();
        void this.#save();
        break;
      case "close":
        event.preventDefault();
        void this.close();
        break;
      default:
        break;
    }
  }

  /**
   * Restores the visible tab's controls to their declared defaults. Nothing is
   * written until the user saves, so a reset stays cancellable.
   */
  resetActiveTab() {
    const panel = this.#root?.querySelector?.(`[data-tab-panel="${this.#activeTab}"]`);
    if (!panel) {
      return;
    }

    for (const input of panel.querySelectorAll("input[type='number'][data-default-value]")) {
      input.value = input.dataset.defaultValue;
    }
    for (const input of panel.querySelectorAll("input[type='checkbox'][data-default-checked]")) {
      input.checked = input.dataset.defaultChecked === "true";
    }

    this.#refreshDirtyUI();
  }

  /**
   * The edits are worked out when Save is clicked, against the stored
   * baseline plus whatever this window's earlier saves are still about to
   * write. So a save sends exactly the edits the GM had made then: a Catalog
   * change landing before it runs is not undone, and a switch turned back
   * while an earlier save is pending is still sent.
   */
  #save() {
    const values = this.#readForm();
    const options = {
      baseline: this.#expectedBaseline(),
      isGM: this.#isGM(),
      activityGroups: this.#activityGroups
    };
    const id = ++this.#nextSaveId;
    this.#pendingSaves.set(id, ModuleSettingsWriter.changes(values, options));

    return ModuleSettingsWriter.enqueue(async () => {
      let result;
      try {
        result = await ModuleSettingsWriter.write(values, options);
      } finally {
        this.#pendingSaves.delete(id);
      }

      // Only what was confirmed written joins the current baseline, which
      // the Catalog sync may have moved meanwhile: an edit made while the
      // writes were in flight stays dirty, and after a partial failure the
      // rest is sent again by the next save.
      this.#captureBaselines({ ...this.#baselineValues, ...result.written });
      // The availability may have moved again while this save waited for its
      // answer; the sync then left its switches alone. Now that they are no
      // longer pending, untouched ones follow what is stored, so the window
      // never reads "Saved" over a state the world no longer has.
      if (this.#isGM()) {
        this.#followStoredAvailability({ disabledTypes: Object.keys(ActivityAvailability.getDisabledMap()) });
      }
      this.#saved = result.ok;
      this.#refreshDirtyUI();

      if (!result.ok) {
        const message = result.error?.message ?? String(result.error);
        ui.notifications?.error?.(Constants.format(
          "SCMOREACTIVITIES.Settings.Window.SaveFailed",
          { error: message },
          `Could not save settings: ${message}`
        ));
      }
    });
  }

  /** Every key a save of this window is still about to write. */
  #pendingActivityTypes() {
    const types = new Set();
    for (const changes of this.#pendingSaves.values()) {
      for (const key of Object.keys(changes)) {
        types.add(key);
      }
    }
    return types;
  }

  /** The stored baseline as it will be once this window's queued saves land. */
  #expectedBaseline() {
    const expected = { ...this.#baselineValues };
    for (const changes of this.#pendingSaves.values()) {
      Object.assign(expected, changes);
    }
    return expected;
  }

  // ---------------------------------------------------------------------------
  // Dirty tracking
  // ---------------------------------------------------------------------------

  /** Reads the controls back as raw values; the catalog does the normalizing. */
  #readForm() {
    const values = {};
    for (const field of ModuleSettingsCatalog.fields()) {
      const control = this.#root?.querySelector?.(`[name="${field.key}"]`);
      if (!control) {
        continue;
      }
      values[field.key] = field.type === SETTING_FIELD_TYPES.CHECKBOX ? control.checked : control.value;
    }
    for (const row of ActivityToggleList.rows(this.#activityGroups)) {
      const control = this.#root?.querySelector?.(`[data-activity-type="${row.type}"]`);
      if (control) {
        values[row.type] = control.checked;
      }
    }
    return values;
  }

  /**
   * Availability changed elsewhere while this window was open, usually in the
   * Activity Catalog. Untouched switches follow it and every baseline moves to
   * it, so the window neither shows a stale state nor reads it as saved.
   */
  #followStoredAvailability({ disabledTypes = [] } = {}) {
    const root = this.#root;
    if (!root) {
      return;
    }
    const { baseline, updates } = ActivityToggleList.followStored({
      groups: this.#activityGroups,
      values: this.#readForm(),
      baseline: this.#baselineValues,
      pendingTypes: this.#pendingActivityTypes(),
      disabledTypes
    });
    for (const [type, checked] of Object.entries(updates)) {
      const control = root.querySelector(`[data-activity-type="${type}"]`);
      if (control) {
        control.checked = checked;
      }
    }
    this.#captureBaselines(baseline);
    this.#refreshDirtyUI();
  }

  #captureBaselines(values = this.#readForm()) {
    this.#baselineValues = { ...values };
    this.#baselines = {};
    for (const tabId of ModuleSettingsCatalog.tabIds(this.#isGM())) {
      this.#baselines[tabId] = ModuleSettingsCatalog.snapshot(tabId, values, {
        activitySnapshot: ActivityToggleList.snapshot(this.#activityGroups, values)
      });
    }
  }

  #refreshDirtyUI() {
    const root = this.#root;
    if (!root) {
      return;
    }

    const values = this.#readForm();
    let anyDirty = false;
    for (const tabId of ModuleSettingsCatalog.tabIds(this.#isGM())) {
      const dirty = ModuleSettingsCatalog.snapshot(tabId, values, {
        activitySnapshot: ActivityToggleList.snapshot(this.#activityGroups, values)
      }) !== this.#baselines[tabId];
      anyDirty ||= dirty;
      const dot = root.querySelector(`[data-tab-dot="${tabId}"]`);
      if (dot) {
        dot.hidden = !dirty;
      }
    }
    if (anyDirty) {
      this.#saved = false;
    }

    this.#refreshActivityIndicators(values);

    const saveButton = root.querySelector("[data-save-button]");
    saveButton?.classList?.toggle("is-dirty", anyDirty);

    const pill = root.querySelector("[data-status-pill]");
    const label = root.querySelector("[data-status-pill-label]");
    if (!pill || !label) {
      return;
    }

    pill.classList.remove("sc-ma-config-pill--unsaved", "sc-ma-config-pill--saved");
    if (anyDirty) {
      pill.hidden = false;
      pill.classList.add("sc-ma-config-pill--unsaved");
      label.textContent = Constants.localize("SCMOREACTIVITIES.Settings.Window.Unsaved", "Unsaved changes");
    } else if (this.#saved) {
      pill.hidden = false;
      pill.classList.add("sc-ma-config-pill--saved");
      label.textContent = Constants.localize("SCMOREACTIVITIES.Settings.Window.SavedPill", "Saved");
    } else {
      pill.hidden = true;
      label.textContent = "";
    }
  }

  /** Keeps each group's counter and each switch's spoken label in step with the form. */
  #refreshActivityIndicators(values) {
    const root = this.#root;
    const { counts, labels, hints } = ActivityToggleList.indicators(this.#activityGroups, values, {
      disabledTypes: Object.keys(ActivityAvailability.getDisabledMap())
    });
    for (const element of root.querySelectorAll("[data-activity-group-count]")) {
      const category = element.dataset.activityGroupCount;
      const total = element.dataset.activityGroupTotal;
      if (Object.hasOwn(counts, category)) {
        element.textContent = `${counts[category]}/${total}`;
      }
    }
    for (const [type, label] of Object.entries(labels)) {
      root.querySelector(`[data-activity-type="${type}"]`)?.setAttribute("aria-label", label);
    }
    // Only where the row shows the state hint: an activity's own description
    // stays as it is.
    for (const element of root.querySelectorAll("[data-activity-state-hint]")) {
      const hint = hints[element.dataset.activityStateHint];
      if (hint === undefined) {
        continue;
      }
      if (element.hasAttribute("data-tooltip")) {
        if (element.dataset.tooltip === hint) {
          continue;
        }
        element.dataset.tooltip = hint;
        // A tooltip already open on this icon keeps the text it was opened
        // with, so its text is swapped in place. Calling `activate` instead
        // would cancel a close already under way after the pointer left, and
        // leave the tooltip stuck open.
        const tooltip = globalThis.game?.tooltip;
        if (tooltip?.element === element && tooltip.tooltip) {
          tooltip.tooltip.textContent = hint;
        }
      } else {
        element.textContent = hint;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  #unbindRoot() {
    if (!this.#root) {
      return;
    }
    this.#root.removeEventListener("input", this.#inputListener);
    this.#root.removeEventListener("change", this.#inputListener);
    this.#root.removeEventListener("keydown", this.#keydownListener);
  }

  #isGM() {
    return game?.user?.isGM === true;
  }

  // ---------------------------------------------------------------------------
  // Activities tab
  // ---------------------------------------------------------------------------

  #groupBy() {
    return ActivityToggleList.normalizeGroupBy(
      ModuleSettingsApp.#readSetting(SETTINGS_KEYS.ACTIVITY_GROUP_BY) ?? ACTIVITY_GROUP_BY.CATEGORY
    );
  }

  async #setGrouping(next) {
    const resolved = ActivityToggleList.normalizeGroupBy(next);
    if (resolved !== next || resolved === this.#groupBy()) {
      return;
    }

    this.#pendingValues = this.#readForm();
    this.#preserveBaselines = true;
    try {
      await game.settings.set(Constants.MODULE_ID, SETTINGS_KEYS.ACTIVITY_GROUP_BY, resolved);
    } catch (error) {
      Logger.warn("Could not store the activity grouping preference.", error);
    }
    await this.render();
  }

  /** Filters the rendered rows; groups with nothing left are hidden too. */
  #applySearch() {
    const root = this.#root;
    if (!root) {
      return;
    }

    const term = this.#search.trim().toLowerCase();
    const input = root.querySelector("[data-activity-search]");
    if (input && input.value !== this.#search) {
      input.value = this.#search;
    }

    let visible = 0;
    for (const group of root.querySelectorAll("[data-activity-group]")) {
      let groupVisible = 0;
      for (const row of group.querySelectorAll("[data-activity-row]")) {
        const match = !term || String(row.dataset.search ?? "").includes(term);
        row.hidden = !match;
        if (match) {
          groupVisible += 1;
        }
      }
      group.hidden = groupVisible === 0;
      visible += groupVisible;
    }

    const empty = root.querySelector("[data-activity-no-results]");
    if (empty) {
      empty.hidden = !(term && visible === 0);
    }
  }

  static #readSetting(key) {
    try {
      if (!game?.settings?.settings?.has?.(`${Constants.MODULE_ID}.${key}`)) {
        return undefined;
      }
      return game.settings.get(Constants.MODULE_ID, key);
    } catch {
      return undefined;
    }
  }

  static #resolveRoot(html) {
    if (!html) {
      return null;
    }
    if (html.jquery || typeof html.get === "function") {
      return html[0] ?? html.get(0) ?? null;
    }
    if (html instanceof Element || html?.querySelector) {
      return html;
    }
    return null;
  }
}
