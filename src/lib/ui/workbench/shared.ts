import { Schema } from 'effect';
import { projectLabel } from '#lib/client/session-links';
import { groups, type Group } from '#lib/client/usage-workbench';
import { categoryNames, modelLabel } from '#lib/client/visuals';

export const GroupSchema = Schema.Literals(groups);
export const MetricSchema = Schema.Literals(['tokens', 'costUSD']);
export const ChartKindSchema = Schema.Literals(['bar', 'line']);

export const LabelLookupSchema = Schema.Struct({
  machine: Schema.String,
  deviceNames: Schema.Record(Schema.String, Schema.String),
  projectLabels: Schema.Record(Schema.String, Schema.String),
});
export type LabelLookup = typeof LabelLookupSchema.Type;

export const makeLabeler =
  (lookup: LabelLookup) =>
  (g: Group, id: string): string =>
    g === 'devices'
      ? (lookup.deviceNames[id] ?? (id === 'local' ? lookup.machine || 'This machine' : id))
      : g === 'projects'
        ? (lookup.projectLabels[id] ?? projectLabel(id))
        : g === 'models'
          ? modelLabel(id)
          : (categoryNames[id] ?? id);

export const FilterSelectionSchema = Schema.Struct({
  devices: Schema.optionalKey(Schema.Array(Schema.String)),
  models: Schema.optionalKey(Schema.Array(Schema.String)),
  projects: Schema.optionalKey(Schema.Array(Schema.String)),
  providers: Schema.optionalKey(Schema.Array(Schema.String)),
  harnesses: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type FilterSelection = typeof FilterSelectionSchema.Type;

export const ColorMapSchema = Schema.Record(Schema.String, Schema.String);
export const GroupColorsSchema = Schema.Struct({
  devices: ColorMapSchema,
  models: ColorMapSchema,
  projects: ColorMapSchema,
  providers: ColorMapSchema,
  harnesses: ColorMapSchema,
});
export type GroupColors = typeof GroupColorsSchema.Type;
