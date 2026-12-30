import { ActivityAvailability } from "../../availability/ActivityAvailability.js";
import { ACTIVITY_TYPES } from "../ActivityTypes.js";
import { ScActivityResultTracker } from "../ScActivityResultTracker.js";
import { ScDeferredItemDestroy } from "../ScDeferredItemDestroy.js";
import { ScCanvasActivityService } from "../canvas/ScCanvasActivityService.js";
import { ScWallActivityData } from "./ScWallActivityData.js";
import { ScWallPlacementApp } from "./ScWallPlacementApp.js";
import { ScWallActivitySheet } from "./ScWallActivitySheet.js";

const PLACEMENT_KEY = "scMoreActivitiesWallPlacement";

export class ScWallActivity extends dnd5e.documents.activity.ActivityMixin(ScWallActivityData) {
  /** An item can only have one pending wall use on this client. */
  static #placing = new Set();

  static LOCALIZATION_PREFIXES = [...super.LOCALIZATION_PREFIXES, "SCMOREACTIVITIES.Activities.ScWall"];

  static metadata = Object.freeze(
    foundry.utils.mergeObject(super.metadata, {
      type: ACTIVITY_TYPES.WALL,
      img: "modules/sc-more-activities/assets/icons/game-icons-net/sc-wall.svg",
      title: "SCMOREACTIVITIES.Activities.ScWall.Title",
      hint: "SCMOREACTIVITIES.Activities.ScWall.Hint",
      sheetClass: ScWallActivitySheet
    }, { inplace: false })
  );

  static defineSchema() {
    return ScWallActivityData.defineSchema();
  }

  async use(usage = {}, dialog = {}, message = {}) {
    if (!ActivityAvailability.canUseType(ACTIVITY_TYPES.WALL, "SCMOREACTIVITIES.Activities.ScWall.Title")) {
      return undefined;
    }

    const itemUuid = this.item.uuid;
    if (ScWallActivity.#placing.has(itemUuid)) {
      ui.notifications?.warn?.(game.i18n.localize("SCMOREACTIVITIES.Activities.ScWall.Warning.AlreadyPlacing"));
      return undefined;
    }
    ScWallActivity.#placing.add(itemUuid);

    const config = ScDeferredItemDestroy.usage({
      ...usage,
      [PLACEMENT_KEY]: { modifiedTime: this.item._stats?.modifiedTime },
      create: { ...usage.create, measuredTemplate: false }
    });
    try {
      return await super.use(config, dialog, message);
    } finally {
      try {
        await ScDeferredItemDestroy.release(config);
      } finally {
        ScWallActivity.#placing.delete(itemUuid);
      }
    }
  }

  async consume(usageConfig, messageConfig) {
    const placement = usageConfig[PLACEMENT_KEY];
    if (!placement) {
      // Native consumption from an existing chat card does not open a placement.
      return super.consume(usageConfig, messageConfig);
    }

    if (!ScCanvasActivityService.getOriginTokenObject(this)) {
      ui.notifications?.warn?.(game.i18n.localize(
        "SCMOREACTIVITIES.Activities.Canvas.Warning.MissingOrigin"
      ));
      return false;
    }

    // dnd5e has configured the activation. Keep the preview free of writes and
    // wait for Finish before consuming, so closing or reloading needs no refund.
    let updates;
    const result = await new ScWallPlacementApp(this).place(async(request) => {
      const item = this.actor.items.get(this.item.id);
      if (!item?.isOwner || item._stats?.modifiedTime !== placement.modifiedTime) {
        ui.notifications?.warn?.(game.i18n.localize("SCMOREACTIVITIES.Activities.ScWall.Warning.ItemChanged"));
        return null;
      }

      const before = item.toObject();
      const previousConsumption = ScWallActivity.#consumption(messageConfig);
      let consumed;
      let debitRefused;
      let placed = false;
      try {
        try {
          updates = await ScDeferredItemDestroy.consume(this, usageConfig, () => super.consume(usageConfig, messageConfig));
        } finally {
          const planned = ScWallActivity.#consumption(messageConfig);
          if (planned && planned !== previousConsumption) {
            const held = ScDeferredItemDestroy.isHolding(usageConfig);
            ({ consumed, debitRefused } = this.#checkItemDebit(item.id, before, planned, held));
          }
        }
        if (debitRefused) {
          ui.notifications?.warn?.(game.i18n.localize("SCMOREACTIVITIES.Activities.ScWall.Warning.ConsumptionRejected"));
          return null;
        }
        if (updates === false) {
          return null;
        }
        const result = await ScCanvasActivityService.executeWallPlacement(this, request);
        placed = result?.ok === true;
        return result;
      } finally {
        if (!placed && consumed) {
          await this.refund(consumed);
        }
        // Before dnd5e begins concentration, which deleting its item would end.
        await ScDeferredItemDestroy.release(usageConfig);
      }
    });

    if (!result?.ok) {
      return false;
    }
    ScActivityResultTracker.recordActivityResult(usageConfig, {
      canceled: false,
      activity: { canceled: false, wallCount: result.count ?? 0, skipped: result.skipped ?? [] }
    });
    return updates;
  }

  /** dnd5e records the deltas before posting the card, including for silent uses. */
  static #consumption({ data }) {
    return data?.system?.deltas ?? data?.flags?.dnd5e?.use?.consumed;
  }

  /** dnd5e records planned changes even when Foundry vetoes an Item write. */
  #checkItemDebit(id, before, consumed, held) {
    const item = this.actor.items.get(id);
    const changes = consumed.item?.[id] ?? [];
    const after = item?.toObject();
    const applied = changes.filter(({ keyPath }) => {
      const value = foundry.utils.getProperty(before, keyPath);
      return after && (value === undefined || value !== foundry.utils.getProperty(after, keyPath));
    });
    // An item retained for this use counts as consumed until placement ends.
    const deletionRefused = item && !held && consumed.deleted?.some(data => data._id === id);
    const debitRefused = applied.length !== changes.length || deletionRefused;
    if (!debitRefused) {
      return { consumed, debitRefused: false };
    }
    return {
      debitRefused: true,
      consumed: {
        ...consumed,
        item: { ...consumed.item, [id]: applied },
        deleted: consumed.deleted?.filter(data => data._id !== id || !deletionRefused)
      }
    };
  }

  async refund(consumed) {
    const { actor, ...items } = await ScDeferredItemDestroy.prepareRefund(this.actor, consumed);
    // SC Resources refunds an actor's cost only while the item exists: bring it back first.
    await super.refund(items);
    if (actor?.length) {
      await super.refund({ actor });
    }
  }
}
