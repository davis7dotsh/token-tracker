import { Command, Component, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Effect, Schema } from 'effect';
import {
  bucketSelection,
  deviceSuffixes,
  groupNames,
  periodOf,
  valueOf,
  viewBuckets,
  type Group,
} from '#lib/client/usage-workbench';
import { viewRankedLimit } from '#lib/shared/dashboard-view';
import { DashboardBucketBreakdown, DashboardView, Device } from '#lib/shared/domain';
import { Icon } from '../components/Icon';
import {
  FilterSelectionSchema,
  GroupColorsSchema,
  GroupSchema,
  LabelLookupSchema,
  makeLabeler,
  MetricSchema,
} from './shared';
import './breakdown.css';

const order = ['models', 'projects', 'devices', 'providers', 'harnesses'] as const;
const titles: Record<Group, string> = {
  models: 'Models',
  projects: 'Projects',
  devices: 'Devices',
  providers: 'Providers',
  harnesses: 'Harnesses',
};
const neutral = 'var(--wb-muted)';

const spark = (values: readonly number[], peak: number) =>
  values
    .map(
      (v, i) => `${((60 * i) / Math.max(1, values.length - 1)).toFixed(1)},${(17 - (16 * v) / (peak || 1)).toFixed(1)}`,
    )
    .join(' ');

export const BreakdownProps = Schema.Struct({
  data: DashboardView,
  devices: Schema.Array(Device),
  selectedBucket: Schema.NullOr(DashboardBucketBreakdown),
  bucketLoading: Schema.Boolean,
  metric: MetricSchema,
  selected: Schema.NullOr(Schema.String),
  colors: GroupColorsSchema,
  labels: LabelLookupSchema,
  filters: FilterSelectionSchema,
});
export type BreakdownProps = typeof BreakdownProps.Type;

export const BreakdownEvents = UiSchema.TaggedEnum({
  RequestedToggleFilter: { group: GroupSchema, name: Schema.String },
  RequestedOpenAll: { group: GroupSchema },
  RequestedWarmFilters: {},
  RequestedSelectBucket: { key: Schema.NullOr(Schema.String) },
});

const BreakdownMessage = UiSchema.TaggedEnum({
  ClickedTab: { group: GroupSchema },
  PressedTabNav: { group: GroupSchema, tabId: Schema.String },
  ClickedRow: { group: GroupSchema, name: Schema.String },
  ClickedOpenAll: { group: GroupSchema },
  WarmedFilters: {},
  ClickedSelectBucket: { key: Schema.NullOr(Schema.String) },
});

const FocusTabById = Command.make('FocusTabById', { args: { id: Schema.String } }, ({ id }) =>
  Effect.sync(() => {
    if (typeof document !== 'undefined') document.getElementById(id)?.focus();
    return Component.noop;
  }),
);

export const Breakdown = Html.component({
  name: 'Breakdown',
  props: BreakdownProps,
  model: Schema.Struct({ tab: GroupSchema }),
  message: BreakdownMessage,
  events: BreakdownEvents,
}).make({
  init: () => ({ tab: 'models' }),
  update: {
    ClickedTab: ($, { group }) => $.evolve({ tab: group }),
    PressedTabNav: ($, { group, tabId }) => $.evolve({ tab: group }).run(FocusTabById.make({ id: tabId })),
    ClickedRow: ($, { group, name }) => $.emit(BreakdownEvents.RequestedToggleFilter({ group, name })),
    ClickedOpenAll: ($, { group }) => $.emit(BreakdownEvents.RequestedOpenAll({ group })),
    WarmedFilters: ($) => $.emit(BreakdownEvents.RequestedWarmFilters()),
    ClickedSelectBucket: ($, { key }) => $.emit(BreakdownEvents.RequestedSelectBucket({ key })),
  },
  view: (h, model) => {
    const { data, devices, selectedBucket, bucketLoading, metric, selected, colors, labels, filters } = h.props;
    const label = makeLabeler(labels);
    const buckets = viewBuckets(data);
    const scope = bucketSelection(buckets, selected ?? undefined);
    const total = scope.bucket ?? data.totals;
    const suffixes = deviceSuffixes(
      devices.length ? devices.map((d) => ({ name: d.id })) : data.breakdown.devices.rows,
      label,
    );
    const measure = (v: number) => (total[metric] > 0 ? Math.min(100, (100 * v) / total[metric]) : 0);
    const percent = (v: number) =>
      total[metric] === 0 ? '—' : v > 0 && measure(v) < 1 ? '<1%' : `${Math.round(measure(v))}%`;

    const panels = order.map((g) => {
      const rangeDim = data.breakdown[g];
      const list = g !== 'providers' && g !== 'harnesses';
      const exactBucket =
        scope.bucket && selectedBucket?.key === scope.bucket.key ? selectedBucket.breakdown[g] : undefined;
      const sourceRows = exactBucket
        ? exactBucket.rows
        : scope.bucket
          ? rangeDim.rows
              .map((r) => ({
                ...r,
                tokens: r.t?.[scope.index] ?? 0,
                costUSD: r.c?.[scope.index] ?? 0,
                unpricedTokens: r.u?.[scope.index] ?? 0,
              }))
              .filter((r) => r.tokens > 0 || r.costUSD > 0)
          : rangeDim.rows;
      const totalCount = exactBucket
        ? exactBucket.totalCount
        : scope.bucket
          ? rangeDim.totalCount > rangeDim.rows.length
            ? Math.max(sourceRows.length, rangeDim.totalCount)
            : sourceRows.length
          : rangeDim.totalCount;
      const ranked = [...sourceRows].sort((a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name));
      const picked = list ? ranked.slice(0, viewRankedLimit) : ranked;
      const rows = picked.map((r) => ({
        name: r.name,
        tokens: r.tokens,
        costUSD: r.costUSD,
        unpricedTokens: r.unpricedTokens ?? 0,
        text: label(g, r.name),
        suffix: g === 'devices' ? suffixes.get(r.name) : undefined,
        color: Object.hasOwn(colors[g], r.name) ? colors[g][r.name]! : neutral,
        values: list ? ((metric === 'tokens' ? r.t : r.c) ?? []) : [],
      }));
      const sumTokens = rows.reduce((sum, r) => sum + r.tokens, 0);
      const hasOther =
        list &&
        (totalCount > rows.length ||
          (Boolean(scope.bucket) &&
            !exactBucket &&
            rangeDim.totalCount > rangeDim.rows.length &&
            total.tokens > sumTokens));
      const other = hasOther
        ? (() => {
            const sumCost = rows.reduce((sum, r) => sum + r.costUSD, 0);
            const sumUnpriced = rows.reduce((sum, r) => sum + r.unpricedTokens, 0);
            const exactOtherValues = exactBucket
              ? metric === 'tokens'
                ? exactBucket.otherT
                : exactBucket.otherC
              : undefined;
            return {
              tokens: Math.max(0, total.tokens - sumTokens),
              costUSD: Math.max(0, total.costUSD - sumCost),
              unpricedTokens: Math.max(0, total.unpricedTokens - sumUnpriced),
              text: 'Other',
              suffix: undefined as string | undefined,
              color: neutral,
              values:
                exactOtherValues ??
                buckets.map((b, i) => Math.max(0, b[metric] - rows.reduce((sum, r) => sum + (r.values[i] ?? 0), 0))),
            };
          })()
        : undefined;
      const peak = Math.max(0, ...rows.map((r) => Math.max(0, ...r.values)), ...(other?.values ?? []));
      return {
        g,
        list,
        rows,
        other,
        peak,
        available: data.filterCounts[g],
        hasHistory: true,
        sparkAvailable: buckets.length > 0,
      };
    });

    type Panel = (typeof panels)[number];
    type Row = Panel['rows'][number] | NonNullable<Panel['other']>;

    const nameOf = (r: Row) =>
      h.span.class('name').children(h.span(r.text), r.suffix !== undefined && h.small(`· ${r.suffix}`));

    const rankedRowContent = (r: Row, p: Panel) => [
      h.i.class('swatch').attr('aria-hidden', 'true'),
      h.span.class('identity').children(nameOf(r), h.i.class('share').style({ width: `${measure(r[metric])}%` })),
      h.span
        .class('sparkline')
        .attr('aria-hidden', 'true')
        .children(
          p.sparkAvailable &&
            h.svg.attrs({ viewBox: '0 0 60 18', preserveAspectRatio: 'none' }).children(
              h.polyline.attrs({
                points: spark(r.values, p.peak),
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': '1.4',
                'vector-effect': 'non-scaling-stroke',
              }),
            ),
        ),
      h.span.class('value').children(valueOf(r, metric)),
      h.span.class('pct').children(percent(r[metric])),
    ];

    return h.section
      .class('breakdown')
      .attrs({ 'aria-label': 'Usage breakdown', 'aria-busy': `${bucketLoading}` })
      .children(
        h.header.children(
          h.div
            .class('scope')
            .attrs({ 'aria-live': 'polite', 'aria-atomic': 'true' })
            .children(
              h.h2(scope.bucket?.label ?? periodOf(data)),
              h.span(`${valueOf(total, metric)}${metric === 'tokens' ? ' tokens' : ''}`),
            ),
          h.div.class('nav').children(
            h.button
              .class('prev')
              .attrs({ type: 'button', 'aria-label': 'Previous bucket', title: 'Previous bucket' })
              .disabled(!scope.previous)
              .on('click', BreakdownMessage.ClickedSelectBucket({ key: scope.previous ?? null }))
              .children(Icon(h, 'arrow', 15)),
            h.button
              .attrs({ type: 'button', 'aria-label': 'Next bucket', title: 'Next bucket' })
              .disabled(!scope.next)
              .on('click', BreakdownMessage.ClickedSelectBucket({ key: scope.next ?? null }))
              .children(Icon(h, 'arrow', 15)),
            h.button
              .class('clear')
              .attrs({
                type: 'button',
                'aria-label': 'Clear bucket selection',
                title: 'Clear bucket selection',
              })
              .disabled(!scope.bucket)
              .on('click', BreakdownMessage.ClickedSelectBucket({ key: null }))
              .children(Icon(h, 'close', 15)),
          ),
        ),
        h.div
          .class('tabs')
          .attrs({ role: 'tablist', 'aria-label': 'Breakdown dimension' })
          .children(
            order.map((g, i) =>
              h.button
                .key(g)
                .id(h.id('tab', g))
                .attrs({
                  type: 'button',
                  role: 'tab',
                  'aria-selected': `${model.tab === g}`,
                  'aria-controls': h.id('panel', g),
                  tabindex: model.tab === g ? '0' : '-1',
                })
                .on(
                  'keydown',
                  ({ key }) => {
                    const pos =
                      key === 'ArrowRight'
                        ? (i + 1) % order.length
                        : key === 'ArrowLeft'
                          ? (i + order.length - 1) % order.length
                          : key === 'Home'
                            ? 0
                            : key === 'End'
                              ? order.length - 1
                              : undefined;
                    if (pos === undefined) return undefined;
                    const target = order[pos]!;
                    return BreakdownMessage.PressedTabNav({ group: target, tabId: h.id('tab', target) });
                  },
                  { preventDefault: true },
                )
                .on('click', BreakdownMessage.ClickedTab({ group: g }))
                .children(groupNames[g]),
            ),
          ),
        h.div.class('layout').children(
          panels.map((p) =>
            h.section
              .key(p.g)
              .id(h.id('panel', p.g))
              .class('panel', !p.list && 'split', model.tab === p.g && 'visible')
              .style({ '--area': p.g })
              .attr('aria-label', titles[p.g])
              .children(
                h.h3(titles[p.g]),
                p.list
                  ? [
                      h.div.class('ranked').children(
                        p.rows.map((r) =>
                          h.button
                            .key(r.name)
                            .class('row')
                            .style({ '--ink': r.color })
                            .attrs({
                              type: 'button',
                              'aria-pressed': `${filters[p.g]?.includes(r.name) ?? false}`,
                              title: `${r.text}${r.suffix ? ` · ${r.suffix}` : ''}`,
                            })
                            .on('click', BreakdownMessage.ClickedRow({ group: p.g, name: r.name }))
                            .children(rankedRowContent(r, p)),
                        ),
                        !p.rows.length &&
                          h.span.class('empty').children(p.hasHistory ? 'No usage' : 'History unavailable'),
                      ),
                      h.div
                        .class('tail')
                        .children(
                          p.other !== undefined &&
                            h.div.class('row').style({ '--ink': neutral }).children(rankedRowContent(p.other, p)),
                        ),
                      h.button
                        .class('all')
                        .attrs({ type: 'button', 'aria-label': `All ${p.available} ${p.g}` })
                        .on('pointerenter', BreakdownMessage.WarmedFilters())
                        .on('focus', BreakdownMessage.WarmedFilters())
                        .on('click', BreakdownMessage.ClickedOpenAll({ group: p.g }))
                        .children(`All ${p.available} `, Icon(h, 'arrow', 12)),
                    ]
                  : h.div
                      .class('split-bars')
                      .attrs({ role: 'group', 'aria-label': `${titles[p.g]} share` })
                      .children(
                        p.rows.length
                          ? p.rows.map((r) =>
                              h.button
                                .key(r.name)
                                .class('bar-row')
                                .style({ '--ink': r.color })
                                .attrs({
                                  type: 'button',
                                  title: `${r.text} · ${valueOf(r, metric)} (${percent(r[metric])})`,
                                  'aria-pressed': `${filters[p.g]?.includes(r.name) ?? false}`,
                                })
                                .on('click', BreakdownMessage.ClickedRow({ group: p.g, name: r.name }))
                                .children(
                                  h.i.class('swatch').attr('aria-hidden', 'true'),
                                  nameOf(r),
                                  h.span
                                    .class('bar-track')
                                    .attr('aria-hidden', 'true')
                                    .children(
                                      r[metric] > 0 && h.i.class('bar-fill').style({ width: `${measure(r[metric])}%` }),
                                    ),
                                  h.span.class('value').children(valueOf(r, metric)),
                                  h.span.class('pct').children(percent(r[metric])),
                                ),
                            )
                          : h.span.class('empty').children(p.hasHistory ? 'No usage' : 'History unavailable'),
                      ),
              ),
          ),
        ),
      );
  },
});
