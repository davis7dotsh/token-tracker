import { Command, Component, Subscription } from '@effect/ui';
import { Context, Effect, Layer, Queue, Schema, Stream } from 'effect';
import { dashboardRanges } from '#lib/client/dashboard-url';
import { groups } from '#lib/client/usage-workbench';
import type { WorkbenchParams } from '#lib/client/workbench-url';
import { sessionSortKeys } from '#lib/shared/session-sort';

const rangeValues = dashboardRanges.map((r) => r.value);
const literal = <const V extends string>(value: string | null, values: readonly V[], fallback: V): V =>
  values.find((entry) => entry === value) ?? fallback;

const ownedParamKeys = new Set([
  'range',
  'day',
  'split',
  'chartBy',
  'breakdown',
  'metric',
  'chart',
  'sort',
  'order',
  'page',
  'devices',
  'models',
  'projects',
  'providers',
  'harnesses',
  'excludedProjects',
]);

export const WorkbenchUrlSnapshotSchema = Schema.Struct({
  range: Schema.Literals(['', 'today', '7d', '30d', '90d', '6m']),
  day: Schema.String,
  split: Schema.Literals(groups),
  chartBy: Schema.Literals(['', ...groups]),
  breakdown: Schema.Literals(['', ...groups]),
  metric: Schema.Literals(['tokens', 'cost']),
  chart: Schema.Literals(['bar', 'line']),
  sort: Schema.Literals(sessionSortKeys),
  order: Schema.Literals(['asc', 'desc']),
  page: Schema.Number,
  devices: Schema.String,
  models: Schema.String,
  projects: Schema.String,
  providers: Schema.String,
  harnesses: Schema.String,
  excludedProjects: Schema.String,
  hasSplit: Schema.Boolean,
  hasExcludedProjects: Schema.Boolean,
  extraParams: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
});
export type WorkbenchUrlSnapshot = typeof WorkbenchUrlSnapshotSchema.Type;

export const defaultWorkbenchParams: WorkbenchParams = {
  range: '',
  day: '',
  split: 'models',
  chartBy: '',
  breakdown: '',
  metric: 'tokens',
  chart: 'bar',
  sort: 'active',
  order: 'desc',
  page: 1,
  devices: '',
  models: '',
  projects: '',
  providers: '',
  harnesses: '',
  excludedProjects: '',
};

export const parseWorkbenchUrl = (search: string): WorkbenchUrlSnapshot => {
  const sp = new URLSearchParams(search);
  const rawPage = Number(sp.get('page'));
  const extraParams: Array<readonly [string, string]> = [];
  for (const [k, v] of sp.entries()) {
    if (!ownedParamKeys.has(k)) extraParams.push([k, v]);
  }
  return {
    range: literal(sp.get('range'), rangeValues, ''),
    day: sp.get('day') ?? '',
    split: literal(sp.get('split'), groups, 'models'),
    chartBy: literal(sp.get('chartBy'), groups, ''),
    breakdown: literal(sp.get('breakdown'), groups, ''),
    metric: literal(sp.get('metric'), ['tokens', 'cost'] as const, 'tokens'),
    chart: literal(sp.get('chart'), ['bar', 'line'] as const, 'bar'),
    sort: literal(sp.get('sort'), sessionSortKeys, 'active'),
    order: literal(sp.get('order'), ['asc', 'desc'] as const, 'desc'),
    page: Number.isSafeInteger(rawPage) && rawPage >= 1 ? rawPage : 1,
    devices: sp.get('devices') ?? '',
    models: sp.get('models') ?? '',
    projects: sp.get('projects') ?? '',
    providers: sp.get('providers') ?? '',
    harnesses: sp.get('harnesses') ?? '',
    excludedProjects: sp.get('excludedProjects') ?? '',
    hasSplit: sp.has('split'),
    hasExcludedProjects: sp.has('excludedProjects'),
    extraParams,
  };
};

export const readBrowserWorkbenchUrl = (): WorkbenchUrlSnapshot =>
  typeof window === 'undefined' ? parseWorkbenchUrl('') : parseWorkbenchUrl(window.location.search);

export const applyWorkbenchPatch = (
  current: WorkbenchUrlSnapshot,
  patch: Partial<WorkbenchParams>,
): WorkbenchUrlSnapshot => {
  const nextChartBy = patch.chartBy ?? current.chartBy;
  const nextBreakdown = patch.breakdown ?? current.breakdown;
  const nextSplit = patch.split ?? current.split;
  return {
    ...current,
    ...patch,
    hasSplit:
      'split' in patch
        ? nextSplit !== defaultWorkbenchParams.split || Boolean(nextChartBy || nextBreakdown)
        : current.hasSplit,
    hasExcludedProjects: 'excludedProjects' in patch ? patch.excludedProjects !== '' : current.hasExcludedProjects,
  };
};

export const serializeWorkbenchSearch = (snapshot: WorkbenchUrlSnapshot): string => {
  const sp = new URLSearchParams();
  // Preserve repeated unrelated parameters owned outside the workbench.
  for (const [k, v] of snapshot.extraParams) {
    sp.append(k, v);
  }
  const setIfNotDefault = <K extends keyof WorkbenchParams>(key: K, value: WorkbenchParams[K]) => {
    if (value !== defaultWorkbenchParams[key]) sp.set(key, String(value));
  };
  setIfNotDefault('range', snapshot.range);
  setIfNotDefault('day', snapshot.day);
  // Preserve explicit default `split=models` when a legacy key (`chartBy`/`breakdown`) is also present.
  if (
    snapshot.split !== defaultWorkbenchParams.split ||
    (snapshot.hasSplit && (snapshot.chartBy || snapshot.breakdown))
  ) {
    sp.set('split', snapshot.split);
  }
  setIfNotDefault('chartBy', snapshot.chartBy);
  setIfNotDefault('breakdown', snapshot.breakdown);
  setIfNotDefault('metric', snapshot.metric);
  setIfNotDefault('chart', snapshot.chart);
  setIfNotDefault('sort', snapshot.sort);
  setIfNotDefault('order', snapshot.order);
  setIfNotDefault('page', snapshot.page);
  setIfNotDefault('devices', snapshot.devices);
  setIfNotDefault('models', snapshot.models);
  setIfNotDefault('projects', snapshot.projects);
  setIfNotDefault('providers', snapshot.providers);
  setIfNotDefault('harnesses', snapshot.harnesses);
  if (snapshot.hasExcludedProjects) sp.set('excludedProjects', snapshot.excludedProjects);
  const query = sp.toString();
  return query ? `?${query}` : '';
};

export class UrlNavigator extends Context.Service<
  UrlNavigator,
  { readonly navigate: (search: string, push: boolean) => Effect.Effect<void> }
>()('workbench/UrlNavigator') {
  static readonly historyLayer = Layer.succeed(this, {
    navigate: (search, push) =>
      Effect.sync(() => {
        if (typeof window === 'undefined') return;
        const target = `${window.location.pathname}${search}${window.location.hash}`;
        const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (target !== current) {
          if (push) window.history.pushState(window.history.state, '', target);
          else window.history.replaceState(window.history.state, '', target);
        }
      }),
  });
}

export class SyncBrowserUrl extends Command.Service<SyncBrowserUrl>()('workbench/SyncBrowserUrl', {
  args: { search: Schema.String, push: Schema.Boolean },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const nav = yield* UrlNavigator;
      return ({ search, push }) => nav.navigate(search, push).pipe(Effect.as(Component.noop));
    }),
  );
}

export const popStateSubscription = <Msg>(onUrl: (snapshot: WorkbenchUrlSnapshot) => Msg) =>
  Subscription.make(
    'workbench/popstate',
    Stream.callback<Msg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === 'undefined') return () => {};
          const listener = () => {
            Queue.offerUnsafe(queue, onUrl(readBrowserWorkbenchUrl()));
          };
          window.addEventListener('popstate', listener);
          return () => window.removeEventListener('popstate', listener);
        }),
        (cleanup) => Effect.sync(cleanup),
      ),
    ),
  );
