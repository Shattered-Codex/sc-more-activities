import { ScRangeShape } from "../canvas/ScRangeShape.js";

export class ScWallActivityData extends dnd5e.dataModels.activity.BaseActivityData {
  static defineSchema() {
    const fields = foundry.data.fields;
    const schema = super.defineSchema();
    if (schema.target?.fields?.prompt?.options) {
      schema.target.fields.prompt.options.initial = false;
    }

    return {
      ...schema,
      wall: new fields.SchemaField({
        maxWalls: new fields.StringField({
          required: false,
          initial: "1"
        }),
        wallType: new fields.StringField({
          required: false,
          initial: "continuous",
          choices: ["continuous", "circular", "panels"]
        }),
        facing: new fields.StringField({
          required: false,
          initial: "both",
          choices: ["both", "towards", "away", "any"]
        }),
        snapMode: new fields.StringField({
          required: false,
          initial: "center",
          choices: ["center", "grid", "free"]
        }),
        panelLengthMode: new fields.StringField({
          required: false,
          initial: "fixed",
          choices: ["fixed", "upTo"]
        }),
        panelSize: new fields.StringField({
          required: false,
          initial: "5"
        }),
        panelSpacing: new fields.StringField({
          required: false,
          initial: "0"
        }),
        maxPanels: new fields.StringField({
          required: false,
          initial: ""
        }),
        referenceRange: new fields.StringField({
          required: false,
          initial: "0"
        }),
        rangeShape: ScRangeShape.field(fields),
        maxLength: new fields.StringField({
          required: false,
          initial: "60"
        }),
        blocksMovement: new fields.BooleanField({
          required: false,
          initial: true
        }),
        blocksSight: new fields.BooleanField({
          required: false,
          initial: true
        }),
        blocksSound: new fields.BooleanField({
          required: false,
          initial: false
        }),
        allowPlayerRequests: new fields.BooleanField({
          required: false,
          initial: false
        }),
        lineVisibility: new fields.StringField({
          required: false,
          initial: "none",
          choices: ["none", "all", "gm"]
        }),
        lineColor: new fields.StringField({
          required: false,
          initial: "#7fd4ff"
        }),
        lineWidth: new fields.StringField({
          required: false,
          initial: "6"
        }),
        tileImage: new fields.StringField({
          required: false,
          initial: ""
        }),
        tileThickness: new fields.StringField({
          required: false,
          initial: "5"
        }),
        tileExtension: new fields.StringField({
          required: false,
          initial: "0"
        })
      })
    };
  }
}
