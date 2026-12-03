import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui';
import { Html, HtmlSubscription } from '@effect/ui/html';
import { area, curveMonotoneX, easeCubicInOut, easeCubicOut, interpolateNumberArray, line } from 'd3';
import { Effect, Queue, Schema, Stream } from 'effect';
import {
  axisValue,
  bucketSelection,
  deviceSuffixes,
  groupNames,
  groups,
  nicePeak,
  valueOf,
  viewBuckets,
  type Group,
} from '#lib/client/usage-workbench';
import { viewRankedLimit } from '#lib/shared/dashboard-view';
import { DashboardView, Device } from '#lib/shared/domain';
import { Icon } from '../components/Icon';
import { ChartKindSchema, ColorMapSchema, GroupSchema, LabelLookupSchema, makeLabeler, MetricSchema } from './shared';
import './trend.css';

const kinds = [
  ['bar', 'bars', 'Bar chart'],
  ['line', 'line', 'Line chart'],
] as const;

const neutral = 'var(--wb-muted)';
const HEIGHTS_DURATION_MS = 520;
const MIX_DURATION_MS = 420;

const readReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const ticks = (length: number, count: number) =>
  length <= count
    ? Array.from({ length }, (_, i) => i)
    : Array.from({ length: count }, (_, i) => Math.round((i * (length - 1)) / (count - 1)));

const TipPlacement = Schema.Literals(['above', 'below', 'clamped']);
type TipPlacement = typeof TipPlacement.Type;

export const TrendProps = Schema.Struct({
  data: DashboardView,
  devices: Schema.Array(Device),
  group: GroupSchema,
  metric: MetricSchema,
  colors: ColorMapSchema,
  labels: LabelLookupSchema,
  selected: Schema.NullOr(Schema.String),
  chart: ChartKindSchema,
});
export type TrendProps = typeof TrendProps.Type;

export const TrendEvents = UiSchema.TaggedEnum({
  RequestedSelectBucket: { key: Schema.NullOr(Schema.String) },
  RequestedGroup: { group: GroupSchema },
  RequestedChart: { chart: ChartKindSchema },
});

const TrendMessage = UiSchema.TaggedEnum({
  HoveredBucket: { key: Schema.NullOr(Schema.String) },
  FocusedBucket: { key: Schema.String },
  ClickedBucket: { key: Schema.String },
  ClickedGroup: { group: GroupSchema },
  ClickedChart: { chart: ChartKindSchema },
  PressedBucketNav: { index: Schema.Number, containerId: Schema.String },
  PressedEscape: {},
  ScrolledWindow: {},
  MeasuredTip: { placement: TipPlacement, top: Schema.Number },
  ChangedReducedMotion: { reduced: Schema.Boolean },
  SyncedTarget: {
    shape: Schema.String,
    target: Schema.Array(Schema.Number),
    lines: Schema.Boolean,
    sig: Schema.String,
  },
  TickedAnimation: { delta: Schema.Number },
});

const TrendModel = Schema.Struct({
  hovered: Schema.NullOr(Schema.String),
  focused: Schema.NullOr(Schema.String),
  tipPlacement: TipPlacement,
  tipTop: Schema.Number,
  reducedMotion: Schema.Boolean,
  drawnShape: Schema.String,
  drawnSig: Schema.String,
  heightsFrom: Schema.Array(Schema.Number),
  heightsTarget: Schema.Array(Schema.Number),
  heightsCurrent: Schema.Array(Schema.Number),
  heightsElapsed: Schema.Number,
  mixFrom: Schema.Number,
  mixTarget: Schema.Number,
  mixCurrent: Schema.Number,
  mixElapsed: Schema.Number,
});

const FocusBucketByIndex = Command.make(
  'FocusBucketByIndex',
  { args: { containerId: Schema.String, index: Schema.Number } },
  ({ containerId, index }) =>
    Effect.sync(() => {
      if (typeof document !== 'undefined') {
        const buttons = document.getElementById(containerId)?.querySelectorAll<HTMLButtonElement>('button');
        buttons?.[index]?.focus({ preventScroll: true });
      }
      return Component.noop;
    }),
);

const MeasureTipStream = Mount.makeStream(
  'MeasureTipStream',
  { args: { tipKey: Schema.String, rowCount: Schema.Number } },
  (tipEl: HTMLDivElement, _args, changes) =>
    changes.pipe(
      Stream.map(() => {
        const plotEl = tipEl.parentElement;
        if (!plotEl) return { placement: 'above' as TipPlacement, top: 0 };
        const plotRect = plotEl.getBoundingClientRect();
        const tipHeight = tipEl.offsetHeight;
        const gap = 6;
        const margin = 8;
        if (plotRect.top >= tipHeight + gap + margin) {
          return { placement: 'above' as TipPlacement, top: 0 };
        }
        if (window.innerHeight - plotRect.bottom >= tipHeight + gap + margin) {
          return { placement: 'below' as TipPlacement, top: 0 };
        }
        const maxTop = Math.max(margin, window.innerHeight - tipHeight - margin);
        return {
          placement: 'clamped' as TipPlacement,
          top: Math.min(maxTop, Math.max(margin, plotRect.top)) - plotRect.top,
        };
      }),
    ),
);

const windowScrollSubscription = <Msg>(onScroll: () => Msg) =>
  Subscription.make(
    'trend/window-scroll',
    Stream.callback<Msg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === 'undefined') return () => {};
          const listener = () => {
            Queue.offerUnsafe(queue, onScroll());
          };
          window.addEventListener('scroll', listener, { passive: true });
          return () => window.removeEventListener('scroll', listener);
        }),
        (cleanup) => Effect.sync(cleanup),
      ),
    ),
  );

const computeTrendUncached = (props: TrendProps) => {
  const { data, devices, group, metric, colors, labels, selected, chart } = props;
  const label = makeLabeler(labels);
  const lines = chart === 'line';
  const buckets = viewBuckets(data);
  const active = bucketSelection(buckets, selected ?? undefined).bucket;
  const stackPeak = nicePeak(buckets.reduce((max, b) => Math.max(max, b[metric]), 0));
  const dimension = data.breakdown[group];
  const ranked = [...dimension.rows].sort((a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name));
  const suffixes =
    group === 'devices'
      ? deviceSuffixes(devices.length ? devices.map((d) => ({ name: d.id })) : data.breakdown.devices.rows, label)
      : undefined;
  const top = ranked.slice(0, viewRankedLimit).map((row) => ({
    name: row.name,
    row,
    text: label(group, row.name) + (suffixes?.has(row.name) ? ` · ${suffixes.get(row.name)}` : ''),
    color: Object.hasOwn(colors, row.name) ? colors[row.name]! : neutral,
  }));
  const other = { name: null as string | null, row: undefined, text: 'Other', color: neutral };
  const series = dimension.totalCount > top.length ? [...top, other] : top;
  const stacks = buckets.map((b, i) => {
    const parts = top.map((s) => ({
      tokens: s.row.t?.[i] ?? 0,
      costUSD: s.row.c?.[i] ?? 0,
      unpricedTokens: s.row.u?.[i] ?? 0,
    }));
    if (series.length > parts.length) {
      const tail = { tokens: b.tokens, costUSD: b.costUSD, unpricedTokens: b.unpricedTokens };
      for (const p of parts) {
        tail.tokens -= p.tokens;
        tail.costUSD -= p.costUSD;
        tail.unpricedTokens -= p.unpricedTokens;
      }
      parts.push({
        tokens: Math.max(0, tail.tokens),
        costUSD: Math.max(0, tail.costUSD),
        unpricedTokens: Math.max(0, tail.unpricedTokens),
      });
    }
    return parts;
  });
  const orders = stacks.map((parts) =>
    parts.map((_, j) => j).sort((a, b) => parts[b]![metric] - parts[a]![metric] || a - b),
  );
  const peak = lines
    ? nicePeak(stacks.reduce((max, parts) => parts.reduce((m, p) => Math.max(m, p[metric]), max), 0))
    : stackPeak;
  const target = stacks.flatMap((parts) => parts.map((p) => Math.max(0, p[metric]) / peak));
  const shape = JSON.stringify([group, data.range, buckets.map((b) => b.key), series.map((s) => s.name)]);
  // Exact target signature so interior bucket swaps or shifts always trigger updates.
  const sig = `${shape}|${lines ? 1 : 0}|${target.map((v) => v.toFixed(6)).join(',')}`;
  const note = !data.totals.tokens
    ? 'No usage in this scope.'
    : metric === 'costUSD' && data.totals.tokens === data.totals.unpricedTokens
      ? 'No priced usage in this scope.'
      : '';
  const tickIndices = ticks(buckets.length, 8);
  const narrowTicks = new Set(ticks(tickIndices.length, 4));
  return {
    lines,
    buckets,
    active,
    series,
    stacks,
    orders,
    peak,
    target,
    shape,
    sig,
    note,
    tickIndices,
    narrowTicks,
  };
};

type ComputedTrend = ReturnType<typeof computeTrendUncached>;
// Keyed weakly by the DashboardView object so leaving the workbench releases the view and chart arrays.
const trendCache = new WeakMap<DashboardView, { readonly props: TrendProps; readonly result: ComputedTrend }>();

const sameTrendProps = (a: TrendProps, b: TrendProps) =>
  a.data === b.data &&
  a.devices === b.devices &&
  a.group === b.group &&
  a.metric === b.metric &&
  a.colors === b.colors &&
  a.labels === b.labels &&
  a.selected === b.selected &&
  a.chart === b.chart;

// Memoize across subscriptions + view + 60fps animation frames when props are unchanged.
const computeTrend = (props: TrendProps): ComputedTrend => {
  const cached = trendCache.get(props.data);
  if (cached && sameTrendProps(cached.props, props)) {
    return cached.result;
  }
  const result = computeTrendUncached(props);
  trendCache.set(props.data, { props, result });
  return result;
};

const isAnimating = (model: typeof TrendModel.Type) =>
  !model.reducedMotion && (model.heightsElapsed < HEIGHTS_DURATION_MS || model.mixElapsed < MIX_DURATION_MS);

export const Trend = Html.component({
  name: 'Trend',
  props: TrendProps,
  model: TrendModel,
  message: TrendMessage,
  events: TrendEvents,
  restore: false,
}).make({
  init: ({ props }) => {
    const reduced = readReducedMotion();
    const initial = computeTrend(props);
    const initialMix = initial.lines ? 1 : 0;
    return {
      hovered: null,
      focused: null,
      tipPlacement: 'above',
      tipTop: 0,
      reducedMotion: reduced,
      drawnShape: initial.shape,
      drawnSig: initial.sig,
      heightsFrom: reduced ? initial.target : initial.target.map(() => 0),
      heightsTarget: initial.target,
      heightsCurrent: reduced ? initial.target : initial.target.map(() => 0),
      heightsElapsed: reduced ? HEIGHTS_DURATION_MS : 0,
      mixFrom: initialMix,
      mixTarget: initialMix,
      mixCurrent: initialMix,
      mixElapsed: MIX_DURATION_MS,
    };
  },
  update: {
    HoveredBucket: ($, { key }) =>
      $.evolve({
        hovered: key,
        ...(key === null ? { tipPlacement: 'above' as const, tipTop: 0 } : {}),
      }),
    FocusedBucket: ($, { key }) => $.evolve({ focused: key }),
    ClickedBucket: ($, { key }) => {
      const next = $.props.selected === key ? null : key;
      return $.emit(TrendEvents.RequestedSelectBucket({ key: next }));
    },
    ClickedGroup: ($, { group }) => ($.props.group === group ? $.model : $.emit(TrendEvents.RequestedGroup({ group }))),
    ClickedChart: ($, { chart }) => ($.props.chart === chart ? $.model : $.emit(TrendEvents.RequestedChart({ chart }))),
    PressedBucketNav: ($, { index, containerId }) =>
      $.evolve({ hovered: null }).run(FocusBucketByIndex.make({ containerId, index })),
    PressedEscape: ($) => {
      const next = $.evolve({ hovered: null });
      return $.props.selected !== null ? next.emit(TrendEvents.RequestedSelectBucket({ key: null })) : next;
    },
    ScrolledWindow: ($) => ($.model.hovered !== null ? $.evolve({ hovered: null }) : $.model),
    MeasuredTip: ($, { placement, top }) => $.evolve({ tipPlacement: placement, tipTop: top }),
    ChangedReducedMotion: ($, { reduced }) =>
      reduced
        ? $.evolve({
            reducedMotion: true,
            heightsCurrent: $.model.heightsTarget,
            heightsElapsed: HEIGHTS_DURATION_MS,
            mixCurrent: $.model.mixTarget,
            mixElapsed: MIX_DURATION_MS,
          })
        : $.evolve({ reducedMotion: false }),
    SyncedTarget: ($, { shape, target, lines, sig }) => {
      const nextMix = lines ? 1 : 0;
      const shapeChanged = shape !== $.model.drawnShape;
      const fromHeights = shapeChanged ? target.map(() => 0) : target.map((_, i) => $.model.heightsCurrent[i] ?? 0);
      const mixChanged = nextMix !== $.model.mixTarget;
      if ($.model.reducedMotion) {
        return $.evolve({
          drawnShape: shape,
          drawnSig: sig,
          heightsFrom: target,
          heightsTarget: target,
          heightsCurrent: target,
          heightsElapsed: HEIGHTS_DURATION_MS,
          mixFrom: nextMix,
          mixTarget: nextMix,
          mixCurrent: nextMix,
          mixElapsed: MIX_DURATION_MS,
        });
      }
      return $.evolve({
        drawnShape: shape,
        drawnSig: sig,
        heightsFrom: fromHeights,
        heightsTarget: target,
        heightsCurrent: fromHeights,
        heightsElapsed: 0,
        ...(mixChanged
          ? {
              mixFrom: $.model.mixCurrent,
              mixTarget: nextMix,
              mixElapsed: 0,
            }
          : {}),
      });
    },
    TickedAnimation: ($, { delta }) => {
      const dt = Math.min(Math.max(delta, 0), 100);
      const nextHeightsElapsed = Math.min(HEIGHTS_DURATION_MS, $.model.heightsElapsed + dt);
      const nextMixElapsed = Math.min(MIX_DURATION_MS, $.model.mixElapsed + dt);
      const hT = easeCubicOut(nextHeightsElapsed / HEIGHTS_DURATION_MS);
      const nextHeights =
        nextHeightsElapsed >= HEIGHTS_DURATION_MS
          ? $.model.heightsTarget
          : Array.from(
              interpolateNumberArray(
                $.model.heightsTarget.map((_, i) => $.model.heightsFrom[i] ?? 0),
                [...$.model.heightsTarget],
              )(hT),
            );
      const mT = easeCubicInOut(nextMixElapsed / MIX_DURATION_MS);
      const nextMix =
        nextMixElapsed >= MIX_DURATION_MS
          ? $.model.mixTarget
          : $.model.mixFrom + ($.model.mixTarget - $.model.mixFrom) * mT;
      return $.evolve({
        heightsElapsed: nextHeightsElapsed,
        heightsCurrent: nextHeights,
        mixElapsed: nextMixElapsed,
        mixCurrent: nextMix,
      });
    },
  },
  subscriptions: ({ model, props }) => {
    const computed = model.reducedMotion ? undefined : computeTrend(props);
    return [
      HtmlSubscription.onMediaQuery('(prefers-reduced-motion: reduce)', (reduced) =>
        TrendMessage.ChangedReducedMotion({ reduced }),
      ),
      HtmlSubscription.onDocument('keydown', ({ key, defaultPrevented, modal }) =>
        key === 'Escape' && !defaultPrevented && !modal ? TrendMessage.PressedEscape() : undefined,
      ),
      model.hovered !== null && windowScrollSubscription(() => TrendMessage.ScrolledWindow()),
      !model.reducedMotion &&
        computed !== undefined &&
        computed.sig !== model.drawnSig &&
        Subscription.make('trend/sync-target', [computed.sig], () =>
          Stream.make(
            TrendMessage.SyncedTarget({
              shape: computed.shape,
              target: computed.target,
              lines: computed.lines,
              sig: computed.sig,
            }),
          ),
        ),
      isAnimating(model) && HtmlSubscription.onAnimationFrame((delta) => TrendMessage.TickedAnimation({ delta })),
    ];
  },
  view: (h, model) => {
    const props = h.props;
    const { metric, group, chart } = props;
    const computed = computeTrend(props);
    const { buckets, active, series, stacks, orders, peak, note, tickIndices, narrowTicks } = computed;
    const heights = model.reducedMotion ? computed.target : model.heightsCurrent;
    const mix = model.reducedMotion ? (computed.lines ? 1 : 0) : model.mixCurrent;
    const bucketsId = h.id('buckets');

    const at = (i: number, j: number) => heights[i * series.length + j] ?? 0;
    const x = (i: number) => (1000 * (i + 0.5)) / Math.max(1, buckets.length);
    const y = (i: number, j: number) => 200 - 200 * at(i, j) * mix;
    const mid = (i: number) => `${(100 * (i + 0.5)) / Math.max(1, buckets.length)}%`;
    const tip = model.hovered !== null ? buckets.findIndex((b) => b.key === model.hovered) : -1;
    const tabKey = buckets.find((b) => b.key === model.focused)?.key ?? active?.key ?? buckets[0]?.key;
    const bucketDescription = (b: (typeof buckets)[number]) =>
      `${b.label}${b.partial ? ' (in progress)' : ''}: ${valueOf(b, metric)}${metric === 'tokens' ? ' tokens' : ''}`;

    const curves =
      mix > 0 && !note
        ? series.map((_, j) => {
            const points = buckets.map((_, i) => [x(i), y(i, j)] as [number, number]);
            return {
              stroke: line().curve(curveMonotoneX)(points) ?? '',
              fill: area().curve(curveMonotoneX).y0(200)(points) ?? '',
            };
          })
        : [];

    const activeIdx = active ? buckets.indexOf(active) : -1;

    return h.section
      .class('trend')
      .attr('aria-label', 'Usage trend')
      .children(
        h.header.children(
          h.h2(metric === 'tokens' ? 'Token activity' : 'Cost activity'),
          h.div.class('controls').children(
            h.div
              .class('wb-segmented')
              .attrs({ role: 'group', 'aria-label': 'Colour by' })
              .children(
                groups.map((g: Group) =>
                  h.button
                    .key(g)
                    .attrs({ type: 'button', 'aria-pressed': `${group === g}` })
                    .on('click', TrendMessage.ClickedGroup({ group: g }))
                    .children(groupNames[g]),
                ),
              ),
            h.div
              .class('wb-segmented kinds')
              .attrs({ role: 'group', 'aria-label': 'Chart type' })
              .children(
                kinds.map(([kind, icon, name]) =>
                  h.button
                    .key(kind)
                    .attrs({
                      type: 'button',
                      'aria-pressed': `${chart === kind}`,
                      'aria-label': name,
                      title: name,
                    })
                    .on('click', TrendMessage.ClickedChart({ chart: kind }))
                    .children(Icon(h, icon, 15)),
                ),
              ),
          ),
        ),
        h.div.class('chart').children(
          h.div
            .class('ticks')
            .attr('aria-hidden', 'true')
            .children([4, 3, 2, 1, 0].map((n) => h.span.key(String(n)).children(axisValue((peak * n) / 4, metric)))),
          h.div.class('plot').children(
            h.div
              .class('rules')
              .attr('aria-hidden', 'true')
              .children([4, 3, 2, 1, 0].map((n) => h.i.key(String(n)))),
            h.div
              .id(bucketsId)
              .class('buckets')
              .attrs({ role: 'group', 'aria-label': 'Time buckets' })
              .on('pointerleave', TrendMessage.HoveredBucket({ key: null }))
              .children(
                buckets.map((b, i) =>
                  h.button
                    .key(b.key)
                    .class('bucket', Boolean(active && active !== b) && 'dim', b.partial && 'partial')
                    .attrs({
                      type: 'button',
                      'aria-pressed': `${active === b}`,
                      'aria-label': bucketDescription(b),
                      tabindex: tabKey === b.key ? '0' : '-1',
                    })
                    .on('focus', TrendMessage.FocusedBucket({ key: b.key }))
                    .on(
                      'keydown',
                      ({ key }) => {
                        const next =
                          key === 'ArrowRight'
                            ? i + 1
                            : key === 'ArrowLeft'
                              ? i - 1
                              : key === 'Home'
                                ? 0
                                : key === 'End'
                                  ? buckets.length - 1
                                  : undefined;
                        if (next === undefined) return undefined;
                        return TrendMessage.PressedBucketNav({
                          index: Math.max(0, Math.min(buckets.length - 1, next)),
                          containerId: bucketsId,
                        });
                      },
                      { preventDefault: true },
                    )
                    .on('pointerenter', ({ pointerType }) =>
                      TrendMessage.HoveredBucket({ key: pointerType === 'mouse' ? b.key : null }),
                    )
                    .on('click', TrendMessage.ClickedBucket({ key: b.key }))
                    .children(
                      !note && mix < 1
                        ? orders[i]!.map((j) => {
                            const val = at(i, j);
                            return (
                              val > 0 &&
                              h.span
                                .key(series[j]!.name ?? '__other__')
                                .class('segment')
                                .style({
                                  '--ink': series[j]!.color,
                                  height: `${100 * val * (1 - mix)}%`,
                                })
                            );
                          })
                        : false,
                    ),
                ),
              ),
            mix > 0 &&
              !note &&
              h.svg
                .class('lines', Boolean(active) && 'dim')
                .attrs({
                  viewBox: '0 0 1000 200',
                  preserveAspectRatio: 'none',
                  'aria-hidden': 'true',
                })
                .style({ opacity: String(mix) })
                .children(
                  [...series.keys()].reverse().flatMap((j) => {
                    const s = series[j]!;
                    const c = curves[j]!;
                    const k = s.name ?? '__other__';
                    return [
                      h.path.key(`${k}-fill`).attrs({
                        d: c.fill,
                        fill: s.color,
                        'fill-opacity': '.07',
                      }),
                      h.path.key(`${k}-stroke`).attrs({
                        d: c.stroke,
                        stroke: s.color,
                        'stroke-width': '2',
                        'stroke-linejoin': 'round',
                        'stroke-linecap': 'round',
                        'vector-effect': 'non-scaling-stroke',
                        fill: 'none',
                      }),
                    ];
                  }),
                ),
            mix > 0 &&
              !note &&
              [tip, activeIdx].flatMap((i, n) =>
                i >= 0 && (n === 0 || i !== tip)
                  ? orders[i]!.map(
                      (j) =>
                        stacks[i]![j]![metric] > 0 &&
                        h.i
                          .key(`pt-${n}-${series[j]!.name ?? '__other__'}`)
                          .class('point')
                          .style({
                            '--ink': series[j]!.color,
                            left: mid(i),
                            top: `${100 - 100 * at(i, j) * mix}%`,
                            opacity: String(mix),
                          }),
                    )
                  : [],
              ),
            Boolean(note) && h.div.class('note').children(note),
            tip >= 0 &&
              h.div
                .class('tip', model.tipPlacement === 'below' && 'below', model.tipPlacement === 'clamped' && 'clamped')
                .attr('role', 'tooltip')
                .style({
                  '--position': mid(tip),
                  '--tip-top': model.tipPlacement === 'clamped' ? `${model.tipTop}px` : undefined,
                })
                .onMount(
                  MeasureTipStream({
                    tipKey: buckets[tip]!.key,
                    rowCount: orders[tip]!.length,
                  }).pipe(Mount.map(({ placement, top }) => TrendMessage.MeasuredTip({ placement, top }))),
                )
                .children(
                  h.div
                    .class('tip-head')
                    .children(
                      h.span(`${buckets[tip]!.label}${buckets[tip]!.partial ? ' · partial' : ''}`),
                      h.b(`${valueOf(buckets[tip]!, metric)}${metric === 'tokens' ? ' tokens' : ''}`),
                    ),
                  orders[tip]!.map((j) =>
                    h.div
                      .key(series[j]!.name ?? '__other__')
                      .class('tip-row')
                      .children(
                        h.i.class('dot').style({ '--ink': series[j]!.color }),
                        h.span(series[j]!.text),
                        h.b(valueOf(stacks[tip]![j]!, metric)),
                      ),
                  ),
                ),
          ),
          h.div
            .class('dates')
            .attr('aria-hidden', 'true')
            .children(
              tickIndices.map((i, j) =>
                h.span
                  .key(String(i))
                  .class(!narrowTicks.has(j) && 'dense')
                  .style({
                    '--position': mid(i),
                    '--characters': `${buckets[i]!.short.length}ch`,
                  })
                  .children(buckets[i]!.short),
              ),
            ),
        ),
        h.div
          .class('series-key')
          .attr('aria-label', `${groupNames[group]} legend`)
          .children(
            series.map((s) =>
              h.span
                .key(s.name ?? '__other__')
                .class('key-item')
                .attr('title', s.text)
                .children(h.i.class('dot').style({ '--ink': s.color }), h.span(s.text)),
            ),
          ),
      );
  },
});
