import { Command, Component, Subscription, UiSchema } from '@effect/ui';
import { Html, HtmlSubscription } from '@effect/ui/html';
import { Effect, Layer, Option, Schema, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import {
  dashboardRanges,
  decodeFilter,
  encodeFilter,
  readDefaultRange,
  readHiddenProjects,
  type DashboardRange,
} from '#lib/client/dashboard-url';
import { exportSessions } from '#lib/client/session-export';
import {
  cursorAgentUrl,
  nativeThreadUrl,
  projectLabels,
  safeWebUrl,
  sessionDisplayName,
} from '#lib/client/session-links';
import { modelLabel } from '#lib/client/visuals';
import {
  deltaOf,
  formatValue,
  groupNames,
  groups,
  periodOf,
  rangeFrom,
  valueOf,
  viewBuckets,
  type Metric,
} from '#lib/client/usage-workbench';
import { usageScopeKey } from '#lib/client/workbench-cache';
import { assignChartColors } from '#lib/client/workbench-colors';
import { filtersOf, splitOf, splitTo, type WorkbenchParams } from '#lib/client/workbench-url';
import { sessionPageSize as perPage } from '#lib/shared/dashboard-page';
import {
  DashboardBucketBreakdown,
  DashboardView,
  SessionExport,
  SessionSort,
  UsageQuery,
  type ViewDimensions,
} from '#lib/shared/domain';
import { initialOrder, isDefaultSessionSort } from '#lib/shared/session-sort';
import { Icon } from '../components/Icon';
import { MastThemeButton } from '../components/Theme';
import {
  GetDevices,
  GetUsageBucket,
  GetUsageFilters,
  GetUsageView,
  UsageBucketTag,
  UsageViewCache,
  UsageViewTag,
} from '../queries/usage';
import { DashboardRpc } from '../services/dashboard-rpc';
import { Breakdown } from './Breakdown';
import { ScopeDialog } from './ScopeDialog';
import {
  FilterSelectionSchema,
  GroupColorsSchema,
  GroupSchema,
  makeLabeler,
  type FilterSelection,
  type GroupColors,
  type LabelLookup,
} from './shared';
import { Trend } from './Trend';
import {
  applyWorkbenchPatch,
  popStateSubscription,
  readBrowserWorkbenchUrl,
  serializeWorkbenchSearch,
  SyncBrowserUrl,
  WorkbenchUrlSnapshotSchema,
  type WorkbenchUrlSnapshot,
} from './url';

const RangeSchema = Schema.Literals(['today', '7d', '30d', '90d', '6m']);
const OverlaySchema = Schema.Struct({
  group: Schema.NullOr(GroupSchema),
});

const rangeNames: Record<DashboardRange, string> = {
  today: 'Today',
  '7d': '7d',
  '30d': '30d',
  '90d': '90d',
  '6m': '6m',
};
const wholeRange: Record<DashboardRange, string> = {
  today: 'all of today',
  '7d': 'all 7 days',
  '30d': 'all 30 days',
  '90d': 'all 90 days',
  '6m': 'all 6 months',
};
const columns = [
  { by: 'project', label: 'Project' },
  { by: 'model', label: 'Model' },
  { by: 'device', label: 'Device' },
  { by: 'active', label: 'Last active' },
  { by: 'cost', label: 'Cost' },
  { by: 'tokens', label: 'Tokens' },
] as const;

const emptyGroupColors: GroupColors = {
  devices: {},
  models: {},
  projects: {},
  providers: {},
  harnesses: {},
};

const sessionDateFormatters = new Map<string, Intl.DateTimeFormat>();
const getSessionDateFormatter = (timezone: string) => {
  let formatter = sessionDateFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    });
    sessionDateFormatters.set(timezone, formatter);
  }
  return formatter;
};

const extendGroupColors = (current: GroupColors, breakdown: ViewDimensions): GroupColors => {
  const next = { ...current };
  for (const g of groups) {
    const existing = new Map(Object.entries(current[g]));
    const updated = assignChartColors(g, breakdown[g].rows, existing);
    next[g] = Object.fromEntries(updated);
  }
  return next;
};

const needsBucketFetch = (view: DashboardView) =>
  groups.some((g) => view.breakdown[g].totalCount > view.breakdown[g].rows.length);

const deriveQuery = (
  url: WorkbenchUrlSnapshot,
  defaultRange: DashboardRange,
  timezone: string,
  hidden: readonly string[],
): UsageQuery => {
  const range = rangeFrom(url.range, defaultRange);
  const filters = filtersOf(url);
  const excludedProjects = url.hasExcludedProjects
    ? decodeFilter(url.excludedProjects)
    : hidden.length
      ? hidden
      : undefined;
  return {
    range,
    timezone,
    ...filters,
    ...(excludedProjects !== undefined ? { excludedProjects } : {}),
  };
};

const pageKey = (scope: string, n: number, sort: SessionSort) => `${n}:${sort.by}:${sort.order}:${scope}`;

const filterPatch = (filters: FilterSelection): Partial<WorkbenchParams> => ({
  devices: encodeFilter(filters.devices),
  models: encodeFilter(filters.models),
  projects: encodeFilter(filters.projects),
  providers: encodeFilter(filters.providers),
  harnesses: encodeFilter(filters.harnesses),
  page: 1,
});

const overlayFocusTargets = new WeakMap<object, HTMLElement>();
const defaultFocusOwner = {};

const CaptureFocusBeforeOverlay = Command.make('CaptureFocusBeforeOverlay', {}, () =>
  Effect.sync(() => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      overlayFocusTargets.set(defaultFocusOwner, document.activeElement);
    }
    return Component.noop;
  }),
);

// Defer focus restoration one animation frame so the <dialog> modal has committed closed
// and the underlying page is no longer inert.
const RestoreFocusAfterOverlay = Command.make('RestoreFocusAfterOverlay', {}, () =>
  Effect.callback<Component.Noop>((resume) => {
    if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') {
      resume(Effect.succeed(Component.noop));
      return;
    }
    const id = requestAnimationFrame(() => {
      const target = overlayFocusTargets.get(defaultFocusOwner);
      overlayFocusTargets.delete(defaultFocusOwner);
      if (target?.isConnected) target.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('.scope-trigger')?.focus({ preventScroll: true });
      resume(Effect.succeed(Component.noop));
    });
    return Effect.sync(() => cancelAnimationFrame(id));
  }),
);

const DownloadExportCommand = Command.make(
  'DownloadExport',
  {
    args: {
      full: SessionExport,
      deviceNames: Schema.Record(Schema.String, Schema.String),
      machine: Schema.String,
    },
  },
  ({ full, deviceNames, machine }) =>
    Effect.sync(() => {
      exportSessions(full, (id) =>
        Object.hasOwn(deviceNames, id) ? deviceNames[id]! : id === 'local' ? machine || 'This machine' : id,
      );
      return Component.noop;
    }),
);

export const WorkbenchMessage = UiSchema.TaggedEnum({
  ClickedRange: { range: RangeSchema },
  ClickedMetric: { metric: Schema.Literals(['tokens', 'cost']) },
  ClickedRefresh: {},
  TickedPoll: {},
  ChangedVisibility: { visible: Schema.Boolean },
  ClickedOpenPalette: { group: Schema.NullOr(GroupSchema) },
  ClosedPalette: {},
  AppliedFilters: { filters: FilterSelectionSchema },
  ToggledChip: { group: GroupSchema, value: Schema.String },
  SelectedOnlyFilter: { group: GroupSchema, value: Schema.String },
  SelectedDay: { key: Schema.NullOr(Schema.String) },
  SelectedGroup: { group: GroupSchema },
  SelectedChart: { chart: Schema.Literals(['bar', 'line']) },
  ClickedSort: { by: SessionSort.fields.by },
  ClickedPage: { page: Schema.Number },
  WarmedPage: { page: Schema.Number },
  WarmedFilters: {},
  RetriedFilters: {},
  ClickedExport: {},
  SucceededExport: { scope: Schema.String, full: SessionExport, machine: Schema.String },
  FailedExport: { scope: Schema.String, message: Schema.String },
  PressedTogglePaletteShortcut: {},
  ChangedPopState: { url: WorkbenchUrlSnapshotSchema },
  SyncedView: { view: DashboardView },
  SyncedBucket: { bucket: DashboardBucketBreakdown },
});

class ExportSessionsCommand extends Command.Service<ExportSessionsCommand>()('workbench/ExportSessions', {
  args: {
    query: UsageQuery,
    scope: Schema.String,
    machine: Schema.String,
  },
  success: WorkbenchMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return ({ query, scope, machine }) =>
        rpc.getSessionExport(query).pipe(
          Effect.match({
            onSuccess: (full) => WorkbenchMessage.SucceededExport({ scope, full, machine }),
            onFailure: (error) => WorkbenchMessage.FailedExport({ scope, message: error.message }),
          }),
        );
    }),
  );
}

class RefreshUsageCommand extends Command.Service<RefreshUsageCommand>()('workbench/RefreshUsage', {
  args: { includeBucket: Schema.Boolean },
  invalidates: ({ includeBucket }) => (includeBucket ? [UsageViewTag, UsageBucketTag] : [UsageViewTag]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const viewCache = yield* UsageViewCache;
      return () => viewCache.invalidatePages();
    }),
  );
}

class RefreshViewOnlyCommand extends Command.Service<RefreshViewOnlyCommand>()('workbench/RefreshViewOnly', {
  invalidates: () => [UsageViewTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const viewCache = yield* UsageViewCache;
      return () => viewCache.invalidatePages();
    }),
  );
}

class CancelPrefetchCommand extends Command.Service<CancelPrefetchCommand>()('workbench/CancelPrefetch', {}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const viewCache = yield* UsageViewCache;
      return () => viewCache.cancelPrefetch();
    }),
  );
}

class RecordActiveViewCommand extends Command.Service<RecordActiveViewCommand>()('workbench/RecordActiveView', {
  args: {
    scopeSortKey: Schema.String,
    view: DashboardView,
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const viewCache = yield* UsageViewCache;
      return ({ scopeSortKey, view }) => Effect.sync(() => viewCache.setActive(scopeSortKey, view));
    }),
  );
}

class RefreshFiltersCommand extends Command.Service<RefreshFiltersCommand>()('workbench/RefreshFilters', {
  args: {
    devices: Schema.optionalKey(Schema.Array(Schema.String)),
    filterRevision: Schema.String,
  },
}) {
  static readonly layer = this.toLayer((args) => GetUsageFilters.invalidate(args));
}

class RefreshIfExpiredCommand extends Command.Service<RefreshIfExpiredCommand>()('workbench/RefreshIfExpired', {
  args: {
    pageKey: Schema.String,
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const viewCache = yield* UsageViewCache;
      return ({ pageKey: key }) =>
        Effect.gen(function* () {
          if (viewCache.getPage(key)) return;
          yield* viewCache.invalidatePages();
          yield* GetUsageView.invalidate();
        });
    }),
  );
}

class PrefetchPageCommand extends Command.Service<PrefetchPageCommand>()('workbench/PrefetchPage', {
  args: {
    query: UsageQuery,
    page: Schema.Number,
    sort: SessionSort,
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      const viewCache = yield* UsageViewCache;
      return ({ query, page, sort }) => {
        const scopeSortKey = `${usageScopeKey(query)}:${sort.by}:${sort.order}`;
        const key = `${scopeSortKey}:${page}`;
        if (viewCache.getPage(key)) return Effect.void;
        const base = viewCache.getBase(scopeSortKey, key);
        const started = new Date();
        return viewCache.prefetch(key, started, () =>
          rpc.getUsageView(query, page, base, isDefaultSessionSort(sort) ? undefined : sort),
        );
      };
    }),
  );
}

class PrefetchFiltersCommand extends Command.Service<PrefetchFiltersCommand>()('workbench/PrefetchFilters', {
  args: {
    devices: Schema.optionalKey(Schema.Array(Schema.String)),
    filterRevision: Schema.String,
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const getUsageFilters = yield* GetUsageFilters;
      return (args) => GetUsageFilters.prefetch(args).pipe(Effect.provideService(GetUsageFilters, getUsageFilters));
    }),
  );
}

const WorkbenchModel = Schema.Struct({
  url: WorkbenchUrlSnapshotSchema,
  defaultRange: RangeSchema,
  timezone: Schema.String,
  hidden: Schema.Array(Schema.String),
  shortcut: Schema.String,
  overlay: Schema.NullOr(OverlaySchema),
  exportError: Schema.String,
  chartColors: GroupColorsSchema,
  loadedKey: Schema.String,
  loadedScope: Schema.String,
  reconciledBucketRevision: Schema.String,
  pendingBucketRevision: Schema.String,
  visible: Schema.Boolean,
});

const WorkbenchContentBase = Html.component({
  name: 'WorkbenchContent',
  model: WorkbenchModel,
  message: WorkbenchMessage,
  queries: {
    devices: { query: GetDevices, args: () => ({}) },
    view: {
      query: GetUsageView,
      args: ({ model }) => {
        const query = deriveQuery(model.url, model.defaultRange, model.timezone, model.hidden);
        const sort: SessionSort = { by: model.url.sort, order: model.url.order };
        return {
          query,
          page: model.url.page,
          sort,
        };
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? WorkbenchMessage.SyncedView({ view: result.value })
          : undefined,
    },
    bucket: {
      query: GetUsageBucket,
      args: ({ model, queries }) => {
        const view = Option.getOrUndefined(AsyncResult.value(queries.view));
        if (!view || !model.url.day) return undefined;
        const validDay = viewBuckets(view).some((b) => b.key === model.url.day) ? model.url.day : undefined;
        if (!validDay || !needsBucketFetch(view)) return undefined;
        if (view.selectedBucket?.key === validDay && view.selectedBucket.viewRevision === view.viewRevision) {
          return undefined;
        }
        const query = deriveQuery(model.url, model.defaultRange, model.timezone, model.hidden);
        return { query, bucket: validDay, viewRevision: view.viewRevision };
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting && result.value !== null
          ? WorkbenchMessage.SyncedBucket({ bucket: result.value })
          : undefined,
    },
    filters: {
      query: GetUsageFilters,
      dropPrevious: true,
      args: ({ model, queries }) => {
        if (model.overlay === null) return undefined;
        const view = Option.getOrUndefined(AsyncResult.value(queries.view));
        if (!view) return undefined;
        const query = deriveQuery(model.url, model.defaultRange, model.timezone, model.hidden);
        return {
          ...(query.devices !== undefined ? { devices: query.devices } : {}),
          filterRevision: view.filterRevision,
        };
      },
    },
  },
}).make({
  init: () => {
    const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
    const timezone = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
    return {
      url: readBrowserWorkbenchUrl(),
      defaultRange: readDefaultRange(),
      timezone,
      hidden: [...readHiddenProjects()],
      shortcut: isApple ? '⌘ K' : 'Ctrl K',
      overlay: null,
      exportError: '',
      chartColors: emptyGroupColors,
      loadedKey: '',
      loadedScope: '',
      reconciledBucketRevision: '',
      pendingBucketRevision: '',
      visible: typeof document === 'undefined' ? true : !document.hidden,
    };
  },
  update: {
    ClickedRange: ($, { range }) => {
      const currentRange = rangeFrom($.model.url.range, $.model.defaultRange);
      if (currentRange === range) return $.model;
      const url = applyWorkbenchPatch($.model.url, { range, day: '', page: 1 });
      return $.evolve({ url, overlay: null, exportError: '', pendingBucketRevision: '' })
        .run(Command.interrupt(ExportSessionsCommand))
        .run(CancelPrefetchCommand.make())
        .run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }));
    },
    ClickedMetric: ($, { metric }) => {
      if ($.model.url.metric === metric) return $.model;
      const url = applyWorkbenchPatch($.model.url, { metric });
      return $.evolve({ url }).run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: false }));
    },
    ClickedRefresh: ($) => $.evolve({ exportError: '' }).run(RefreshUsageCommand.make({ includeBucket: true })),
    TickedPoll: ($) => {
      if (!$.model.visible || $.model.overlay !== null || $.queries.view.waiting) return $.model;
      return $.run(RefreshUsageCommand.make({ includeBucket: AsyncResult.isFailure($.queries.bucket) }));
    },
    ChangedVisibility: ($, { visible }) => {
      const returning = !$.model.visible && visible;
      const step = $.model.visible === visible ? $.model : $.evolve({ visible });
      if (!returning || $.model.overlay !== null || $.queries.view.waiting) return step;
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const key = `${usageScopeKey(query)}:${$.model.url.sort}:${$.model.url.order}:${$.model.url.page}`;
      return $.evolve({ visible }).run(RefreshIfExpiredCommand.make({ pageKey: key }));
    },
    ClickedOpenPalette: ($, { group }) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const sort: SessionSort = { by: $.model.url.sort, order: $.model.url.order };
      const key = pageKey(usageScopeKey(query), $.model.url.page, sort);
      if (!view || ($.model.loadedKey !== '' && $.model.loadedKey !== key)) return $.model;
      return $.evolve({ overlay: { group } }).run(CaptureFocusBeforeOverlay.make());
    },
    ClosedPalette: ($) => $.evolve({ overlay: null }).run(RestoreFocusAfterOverlay.make()),
    AppliedFilters: ($, { filters }) => {
      const wasOpen = $.model.overlay !== null;
      const prevScope = usageScopeKey(deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden));
      const url = applyWorkbenchPatch($.model.url, filterPatch(filters));
      const nextScope = usageScopeKey(deriveQuery(url, $.model.defaultRange, $.model.timezone, $.model.hidden));
      const scopeChanged = prevScope !== nextScope;
      const urlChanged = serializeWorkbenchSearch(url) !== serializeWorkbenchSearch($.model.url);
      const step = scopeChanged
        ? $.evolve({ url, overlay: null, exportError: '', pendingBucketRevision: '' })
            .run(Command.interrupt(ExportSessionsCommand))
            .run(CancelPrefetchCommand.make())
            .run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }))
        : urlChanged
          ? $.evolve({ url, overlay: null }).run(
              SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }),
            )
          : $.evolve({ overlay: null });
      return wasOpen ? step.run(RestoreFocusAfterOverlay.make()) : step;
    },
    ToggledChip: ($, { group, value }) => {
      const currentFilters = filtersOf($.model.url);
      const old = currentFilters[group] ?? [];
      const nextList = old.includes(value) ? old.filter((x) => x !== value) : [...old, value];
      const nextFilters: FilterSelection = nextList.length
        ? { ...currentFilters, [group]: nextList }
        : Object.fromEntries(Object.entries(currentFilters).filter(([key]) => key !== group));
      const url = applyWorkbenchPatch($.model.url, filterPatch(nextFilters));
      return $.evolve({ url, overlay: null, exportError: '', pendingBucketRevision: '' })
        .run(Command.interrupt(ExportSessionsCommand))
        .run(CancelPrefetchCommand.make())
        .run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }));
    },
    SelectedOnlyFilter: ($, { group, value }) => {
      const currentFilters = filtersOf($.model.url);
      const sole = currentFilters[group]?.length === 1 && currentFilters[group][0] === value;
      const nextFilters: FilterSelection = sole
        ? Object.fromEntries(Object.entries(currentFilters).filter(([key]) => key !== group))
        : { ...currentFilters, [group]: [value] };
      const url = applyWorkbenchPatch($.model.url, filterPatch(nextFilters));
      return $.evolve({ url, overlay: null, exportError: '', pendingBucketRevision: '' })
        .run(Command.interrupt(ExportSessionsCommand))
        .run(CancelPrefetchCommand.make())
        .run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }));
    },
    SelectedDay: ($, { key }) => {
      const nextDay = key ?? '';
      if ($.model.url.day === nextDay) return $.model;
      const url = applyWorkbenchPatch($.model.url, { day: nextDay });
      return $.evolve({ url, pendingBucketRevision: '' }).run(
        SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: false }),
      );
    },
    SelectedGroup: ($, { group }) => {
      const url = applyWorkbenchPatch($.model.url, splitTo(group));
      return $.evolve({ url }).run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: true }));
    },
    SelectedChart: ($, { chart }) => {
      if ($.model.url.chart === chart) return $.model;
      const url = applyWorkbenchPatch($.model.url, { chart });
      return $.evolve({ url }).run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: false }));
    },
    ClickedSort: ($, { by }) => {
      const order = $.model.url.sort === by ? ($.model.url.order === 'asc' ? 'desc' : 'asc') : initialOrder(by);
      const url = applyWorkbenchPatch($.model.url, { sort: by, order, page: 1 });
      return $.evolve({ url, exportError: '' })
        .run(CancelPrefetchCommand.make())
        .run(SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: false }));
    },
    ClickedPage: ($, { page }) => {
      const target = Math.max(1, page);
      if ($.model.url.page === target) return $.model;
      const url = applyWorkbenchPatch($.model.url, { page: target });
      return $.evolve({ url, exportError: '' }).run(
        SyncBrowserUrl.make({ search: serializeWorkbenchSearch(url), push: false }),
      );
    },
    WarmedPage: ($, { page }) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      if (!view || $.queries.view.waiting || page < 1 || page > Math.ceil(view.sessionCount / perPage)) {
        return $.model;
      }
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const sort: SessionSort = { by: $.model.url.sort, order: $.model.url.order };
      return $.run(PrefetchPageCommand.make({ query, page, sort }));
    },
    WarmedFilters: ($) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      if (!view) return $.model;
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      return $.run(
        PrefetchFiltersCommand.make({
          ...(query.devices !== undefined ? { devices: query.devices } : {}),
          filterRevision: view.filterRevision,
        }),
      );
    },
    RetriedFilters: ($) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      if (!view) return $.model;
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      return $.run(
        RefreshFiltersCommand.make({
          ...(query.devices !== undefined ? { devices: query.devices } : {}),
          filterRevision: view.filterRevision,
        }),
      );
    },
    ClickedExport: ($) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const scope = usageScopeKey(query);
      const sort: SessionSort = { by: $.model.url.sort, order: $.model.url.order };
      const key = pageKey(scope, $.model.url.page, sort);
      if (!view || ($.model.loadedKey !== '' && $.model.loadedKey !== key)) return $.model;
      return $.evolve({ exportError: '' }).run(ExportSessionsCommand.make({ query, scope, machine: view.machine }));
    },
    SucceededExport: ($, { scope, full, machine }) => {
      const currentScope = usageScopeKey(
        deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden),
      );
      if (scope !== currentScope) return $.model;
      const devices = Option.getOrUndefined(AsyncResult.value($.queries.devices)) ?? [];
      const deviceNames = Object.fromEntries(devices.map((d) => [d.id, d.name]));
      return $.evolve({ exportError: '' }).run(DownloadExportCommand.make({ full, deviceNames, machine }));
    },
    FailedExport: ($, { scope, message }) => {
      const currentScope = usageScopeKey(
        deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden),
      );
      return scope === currentScope ? $.evolve({ exportError: message }) : $.model;
    },
    PressedTogglePaletteShortcut: ($) => {
      if ($.model.overlay !== null) {
        return $.evolve({ overlay: null }).run(RestoreFocusAfterOverlay.make());
      }
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const sort: SessionSort = { by: $.model.url.sort, order: $.model.url.order };
      const key = pageKey(usageScopeKey(query), $.model.url.page, sort);
      if (!view || ($.model.loadedKey !== '' && $.model.loadedKey !== key)) return $.model;
      return $.evolve({ overlay: { group: null } }).run(CaptureFocusBeforeOverlay.make());
    },
    ChangedPopState: ($, { url }) => {
      if (serializeWorkbenchSearch(url) === serializeWorkbenchSearch($.model.url)) return $.model;
      const prevScope = usageScopeKey(deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden));
      const nextScope = usageScopeKey(deriveQuery(url, $.model.defaultRange, $.model.timezone, $.model.hidden));
      const sortChanged = $.model.url.sort !== url.sort || $.model.url.order !== url.order;
      if (prevScope !== nextScope) {
        return $.evolve({ url, overlay: null, exportError: '', pendingBucketRevision: '' })
          .run(Command.interrupt(ExportSessionsCommand))
          .run(CancelPrefetchCommand.make());
      }
      const step = $.evolve({ url, pendingBucketRevision: '' });
      return sortChanged ? step.run(CancelPrefetchCommand.make()) : step;
    },
    SyncedView: ($, { view }) => {
      const query = deriveQuery($.model.url, $.model.defaultRange, $.model.timezone, $.model.hidden);
      const scope = usageScopeKey(query);
      const sort: SessionSort = { by: $.model.url.sort, order: $.model.url.order };
      const scopeSortKey = `${scope}:${sort.by}:${sort.order}`;
      let colors = extendGroupColors($.model.chartColors, view.breakdown);
      if (view.selectedBucket) colors = extendGroupColors(colors, view.selectedBucket.breakdown);
      const currentBucket = Option.getOrUndefined(AsyncResult.value($.queries.bucket));
      const mismatchedBucketRev =
        $.model.url.day &&
        currentBucket &&
        currentBucket.key === $.model.url.day &&
        currentBucket.viewRevision !== view.viewRevision
          ? currentBucket.viewRevision
          : $.model.pendingBucketRevision && $.model.pendingBucketRevision !== view.viewRevision
            ? $.model.pendingBucketRevision
            : '';
      const shouldReconcile = Boolean(mismatchedBucketRev && $.model.reconciledBucketRevision !== mismatchedBucketRev);
      const step = $.evolve({
        chartColors: colors,
        loadedKey: pageKey(scope, $.model.url.page, sort),
        loadedScope: scope,
        reconciledBucketRevision: shouldReconcile ? mismatchedBucketRev : '',
        pendingBucketRevision: '',
      }).run(RecordActiveViewCommand.make({ scopeSortKey, view }));
      return shouldReconcile ? step.run(RefreshViewOnlyCommand.make()) : step;
    },
    SyncedBucket: ($, { bucket }) => {
      const view = Option.getOrUndefined(AsyncResult.value($.queries.view));
      const mismatched = Boolean(view && bucket.viewRevision !== view.viewRevision);
      if (mismatched && $.queries.view.waiting) {
        return $.evolve({
          chartColors: (c) => extendGroupColors(c, bucket.breakdown),
          pendingBucketRevision: bucket.viewRevision,
        });
      }
      const needsRefresh = Boolean(mismatched && $.model.reconciledBucketRevision !== bucket.viewRevision);
      const step = $.evolve({
        chartColors: (c) => extendGroupColors(c, bucket.breakdown),
        pendingBucketRevision: '',
        ...(needsRefresh ? { reconciledBucketRevision: bucket.viewRevision } : {}),
      });
      return needsRefresh ? step.run(RefreshViewOnlyCommand.make()) : step;
    },
  },
  subscriptions: ({ model }) => [
    popStateSubscription((url) => WorkbenchMessage.ChangedPopState({ url })),
    HtmlSubscription.onVisibility((visible) => WorkbenchMessage.ChangedVisibility({ visible })),
    HtmlSubscription.onDocument(
      'keydown',
      ({ key, ctrl, meta }) =>
        (ctrl || meta) && key.toLowerCase() === 'k' ? WorkbenchMessage.PressedTogglePaletteShortcut() : undefined,
      { preventDefault: true },
    ),
    model.overlay === null &&
      Subscription.make(
        'workbench/poll',
        Stream.tick('1 minute').pipe(
          Stream.drop(1),
          Stream.map(() => WorkbenchMessage.TickedPoll()),
        ),
      ),
  ],
  view: (h, model) => {
    const url = model.url;
    const range = rangeFrom(url.range, model.defaultRange);
    const group = splitOf(url, { has: (k) => k === 'split' && url.hasSplit });
    const metric: Metric = url.metric === 'cost' ? 'costUSD' : 'tokens';
    const sort: SessionSort = { by: url.sort, order: url.order };
    const filters = filtersOf(url);
    const query = deriveQuery(url, model.defaultRange, model.timezone, model.hidden);
    const scope = usageScopeKey(query);
    const key = pageKey(scope, url.page, sort);

    const viewResult = h.queries.view;
    // Retain the last successful view on background refresh failures so the page never collapses.
    const data = Option.getOrUndefined(AsyncResult.value(viewResult));
    const loading = AsyncResult.isInitial(viewResult) || viewResult.waiting;
    const error = AsyncResult.isFailure(viewResult)
      ? viewResult.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load usage.'))
          .join('; ') || 'Could not load usage.'
      : '';

    const devices = Option.getOrUndefined(AsyncResult.value(h.queries.devices)) ?? [];
    const activeFilters = Option.getOrUndefined(AsyncResult.value(h.queries.filters)) ?? null;
    const filtersLoading = AsyncResult.isInitial(h.queries.filters) || h.queries.filters.waiting;
    const filtersError = AsyncResult.isFailure(h.queries.filters)
      ? h.queries.filters.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load filters.'))
          .join('; ') || 'Could not load filters.'
      : '';

    const day = data && url.day && viewBuckets(data).some((b) => b.key === url.day) ? url.day : null;
    const bucketResult = h.queries.bucket;
    const fetchedBucket = Option.getOrUndefined(AsyncResult.value(bucketResult)) ?? null;
    const selectedBucket =
      day !== null && data !== undefined
        ? data.selectedBucket?.key === day && data.selectedBucket.viewRevision === data.viewRevision
          ? data.selectedBucket
          : fetchedBucket?.key === day && fetchedBucket.viewRevision === data.viewRevision
            ? fetchedBucket
            : null
        : null;
    const bucketLoading =
      day !== null &&
      data !== undefined &&
      needsBucketFetch(data) &&
      selectedBucket === null &&
      (AsyncResult.isInitial(bucketResult) || bucketResult.waiting);

    const effectiveColors =
      data && Object.keys(model.chartColors.models).length === 0
        ? extendGroupColors(model.chartColors, data.breakdown)
        : model.chartColors;

    const projectLabelMap = activeFilters ? projectLabels(activeFilters.projects) : new Map<string, string>();
    for (const entry of data?.projectLabels ?? []) projectLabelMap.set(entry.key, entry.label);
    if (selectedBucket) {
      for (const entry of selectedBucket.projectLabels) projectLabelMap.set(entry.key, entry.label);
    }

    const labelLookup: LabelLookup = {
      machine: data?.machine ?? '',
      deviceNames: Object.fromEntries(devices.map((d) => [d.id, d.name])),
      projectLabels: Object.fromEntries(projectLabelMap),
    };
    const label = makeLabeler(labelLookup);

    const active = groups.flatMap((g) => (filters[g] ?? []).map((v) => ({ g, v })));
    // Background refreshes keep the current page interactive; only an unloaded key is inert.
    const ready = data !== undefined && (model.loadedKey === '' || model.loadedKey === key);
    const scopeInert = model.loadedScope !== '' && model.loadedScope !== scope;
    const count = data?.sessionCount ?? 0;
    const offset = data?.sessionOffset ?? 0;
    const cursor = Math.floor(offset / perPage);
    const exporting = h.isRunning(ExportSessionsCommand);
    const sessionDate = getSessionDateFormatter(model.timezone);

    const fallbackFilters = {
      devices: data?.breakdown.devices.rows.map((r) => r.name) ?? [],
      models: data?.breakdown.models.rows.map((r) => r.name) ?? [],
      projects: data?.breakdown.projects.rows.map((r) => r.name) ?? [],
      providers: data?.breakdown.providers.rows.map((r) => r.name) ?? [],
      harnesses: data?.breakdown.harnesses.rows.map((r) => r.name) ?? [],
    };

    return h.div.class('usage-app').children(
      h.header.class('wb-mast').children(
        h.div.class('wb-wrap wb-mast-inner').children(
          h.a
            .class('wb-brand')
            .attrs({ href: '/', 'aria-label': 'Token tracker overview' })
            .children(
              h.svg
                .attrs({
                  width: '23',
                  height: '24',
                  viewBox: '0 0 28 28',
                  fill: 'currentColor',
                  'aria-hidden': 'true',
                })
                .children(h.path.attr('d', 'M2 16h5v10H2zM11 9h5v17h-5zM20 2h5v24h-5z')),
              h.span.children('Token tracker', h.b('.')),
            ),
          h.div
            .class('mast-tools')
            .children(
              h.a.attrs({ href: '/settings', 'aria-label': 'Settings' }).children(Icon(h, 'settings', 17)),
              MastThemeButton(h, {}),
            ),
        ),
      ),
      h.main.class('wb-wrap wb-main').children(
        h.div.class('wb-board').children(
          h.div.class('wb-question').children(
            h.div.class('wb-scope').children(
              h.div.class('wb-scope-controls').children(
                h.div
                  .class('wb-segmented')
                  .attrs({ role: 'group', 'aria-label': 'Date range' })
                  .children(
                    dashboardRanges.map((r) =>
                      h.button
                        .key(r.value)
                        .attrs({
                          type: 'button',
                          'aria-pressed': `${range === r.value}`,
                          title: r.label,
                        })
                        .on('click', WorkbenchMessage.ClickedRange({ range: r.value }))
                        .children(rangeNames[r.value]),
                    ),
                  ),
                h.button
                  .class('scope-trigger wb-link')
                  .attr('type', 'button')
                  .disabled(!ready)
                  .on('pointerenter', WorkbenchMessage.WarmedFilters())
                  .on('focus', WorkbenchMessage.WarmedFilters())
                  .on('click', WorkbenchMessage.ClickedOpenPalette({ group: null }))
                  .children(Icon(h, 'sliders', 16), 'Filter ', h.kbd(model.shortcut)),
                h.div.class('wb-scope-end').children(
                  h.div
                    .class('wb-segmented')
                    .attrs({ role: 'group', 'aria-label': 'Metric' })
                    .children(
                      (
                        [
                          ['tokens', 'Tokens'],
                          ['cost', 'Cost'],
                        ] as const
                      ).map(([value, name]) =>
                        h.button
                          .key(value)
                          .attrs({ type: 'button', 'aria-pressed': `${url.metric === value}` })
                          .on('click', WorkbenchMessage.ClickedMetric({ metric: value }))
                          .children(name),
                      ),
                    ),
                  h.button
                    .class('wb-link refresh', loading && 'spinning')
                    .attrs({ type: 'button', title: 'Refresh', 'aria-label': 'Refresh' })
                    .disabled(loading)
                    .on('click', WorkbenchMessage.ClickedRefresh())
                    .children(
                      Icon(h, 'refresh', 14),
                      h.span(
                        data
                          ? new Date(data.generatedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '––:––',
                      ),
                    ),
                ),
              ),
              h.div.class('wb-status').children(
                error
                  ? h.span
                      .class('wb-error')
                      .attr('role', 'alert')
                      .children(
                        error,
                        ' ',
                        h.button
                          .class('wb-link')
                          .attr('type', 'button')
                          .on('click', WorkbenchMessage.ClickedRefresh())
                          .children('Retry'),
                      )
                  : model.exportError
                    ? h.span
                        .class('wb-error')
                        .attr('role', 'alert')
                        .children(
                          model.exportError,
                          ' ',
                          h.button
                            .class('wb-link')
                            .attr('type', 'button')
                            .disabled(!ready || exporting)
                            .on('click', WorkbenchMessage.ClickedExport())
                            .children('Retry export'),
                        )
                    : active.length > 0
                      ? [
                          ...active.map((f) =>
                            h.button
                              .key(JSON.stringify([f.g, f.v]))
                              .class('scope-chip')
                              .attrs({
                                type: 'button',
                                title: `Remove ${groupNames[f.g]}: ${label(f.g, f.v)}`,
                              })
                              .on('click', WorkbenchMessage.ToggledChip({ group: f.g, value: f.v }))
                              .children(`${label(f.g, f.v)} ×`),
                          ),
                          h.button
                            .key('clear-all')
                            .class('wb-link')
                            .attr('type', 'button')
                            .on('click', WorkbenchMessage.AppliedFilters({ filters: {} }))
                            .children('Clear all'),
                        ]
                      : h.span
                          .class('all-usage')
                          .children(
                            query.excludedProjects?.length
                              ? `${query.excludedProjects.length} projects hidden`
                              : 'All usage',
                          ),
              ),
            ),
            data
              ? h.div
                  .class('reading')
                  .attrs({ 'aria-busy': `${loading}`, inert: scopeInert ? '' : undefined })
                  .children(
                    h.section
                      .class('wb-strip')
                      .attr('aria-label', 'Usage summary')
                      .children(
                        [
                          {
                            name: 'Tokens',
                            value: formatValue(data.totals.tokens, 'tokens'),
                            delta: deltaOf(data.totals.tokens, data.previous?.tokens),
                          },
                          {
                            name: 'Est. cost',
                            value: valueOf(data.totals, 'costUSD'),
                            delta: deltaOf(data.totals.costUSD, data.previous?.costUSD),
                          },
                          {
                            name: 'Sessions',
                            value: data.totals.sessions.toLocaleString(),
                            delta: deltaOf(data.totals.sessions, data.previous?.sessions),
                          },
                        ].map((k) =>
                          h.div
                            .key(k.name)
                            .class('wb-stat')
                            .children(
                              h.span(k.name),
                              h.strong(k.value),
                              h.small
                                .class(k.delta?.direction)
                                .children(
                                  k.delta
                                    ? `${k.delta.direction === 'up' ? '↑' : k.delta.direction === 'down' ? '↓' : '→'} ${k.delta.text}`
                                    : '',
                                ),
                            ),
                        ),
                        h.small.class('wb-period').children(periodOf(data)),
                      ),
                    Trend(h, {
                      props: {
                        data,
                        devices,
                        group,
                        metric,
                        colors: effectiveColors[group],
                        labels: labelLookup,
                        selected: day,
                        chart: url.chart,
                      },
                      onEmit: {
                        RequestedSelectBucket: ({ key: k }) => WorkbenchMessage.SelectedDay({ key: k }),
                        RequestedGroup: ({ group: g }) => WorkbenchMessage.SelectedGroup({ group: g }),
                        RequestedChart: ({ chart: c }) => WorkbenchMessage.SelectedChart({ chart: c }),
                      },
                    }),
                  )
              : !error && h.div.class('wb-loading').attr('role', 'status').children('Reading tracker usage…'),
          ),
          data &&
            h.div
              .class('wb-answer reading')
              .attrs({ 'aria-busy': `${loading}`, inert: scopeInert ? '' : undefined })
              .children(
                Breakdown(h, {
                  props: {
                    data,
                    devices,
                    selectedBucket,
                    bucketLoading,
                    metric,
                    selected: day,
                    colors: effectiveColors,
                    labels: labelLookup,
                    filters,
                  },
                  onEmit: {
                    RequestedToggleFilter: ({ group: g, name }) =>
                      WorkbenchMessage.SelectedOnlyFilter({ group: g, value: name }),
                    RequestedOpenAll: ({ group: g }) => WorkbenchMessage.ClickedOpenPalette({ group: g }),
                    RequestedWarmFilters: () => WorkbenchMessage.WarmedFilters(),
                    RequestedSelectBucket: ({ key: k }) => WorkbenchMessage.SelectedDay({ key: k }),
                  },
                }),
              ),
        ),
        data &&
          h.section
            .class('wb-sessions')
            .attr('inert', !ready ? '' : undefined)
            .children(
              h.div.class('wb-section-head').children(
                h.h2('Sessions'),
                h.div.class('wb-pager').children(
                  h.small(
                    `${count ? `${cursor * perPage + 1}–${Math.min((cursor + 1) * perPage, count)}` : '0'} of ${count.toLocaleString()}${day ? ` · ${wholeRange[range]}` : ''}`,
                  ),
                  h.button
                    .attrs({ type: 'button', 'aria-label': 'Previous sessions' })
                    .disabled(!cursor)
                    .on('pointerenter', WorkbenchMessage.WarmedPage({ page: cursor }))
                    .on('focus', WorkbenchMessage.WarmedPage({ page: cursor }))
                    .on('click', WorkbenchMessage.ClickedPage({ page: cursor }))
                    .children(Icon(h, 'chevron', 16)),
                  h.button
                    .attrs({ type: 'button', 'aria-label': 'Next sessions' })
                    .disabled((cursor + 1) * perPage >= count)
                    .on('pointerenter', WorkbenchMessage.WarmedPage({ page: cursor + 2 }))
                    .on('focus', WorkbenchMessage.WarmedPage({ page: cursor + 2 }))
                    .on('click', WorkbenchMessage.ClickedPage({ page: cursor + 2 }))
                    .children(Icon(h, 'chevron', 16)),
                  h.button
                    .class('wb-link export')
                    .attrs({ type: 'button', title: 'Export CSV', 'aria-label': 'Export CSV' })
                    .disabled(!ready || exporting)
                    .on('click', WorkbenchMessage.ClickedExport())
                    .children(Icon(h, 'download', 14), h.span(exporting ? 'Exporting…' : 'Export CSV')),
                ),
              ),
              h.table.children(
                h.thead.children(
                  h.tr.children(
                    columns.map((c) =>
                      h.th
                        .key(c.by)
                        .attr(
                          'aria-sort',
                          sort.by === c.by ? (sort.order === 'asc' ? 'ascending' : 'descending') : undefined,
                        )
                        .children(
                          h.button
                            .attr('type', 'button')
                            .class(sort.by === c.by && 'sorted')
                            .on('click', WorkbenchMessage.ClickedSort({ by: c.by }))
                            .children(
                              c.label,
                              h.span
                                .class('sort-mark', sort.by === c.by && sort.order === 'asc' && 'asc')
                                .children(Icon(h, 'chevron', 12)),
                            ),
                        ),
                    ),
                  ),
                ),
                h.tbody.children(
                  data.sessions.length
                    ? data.sessions.map((s) => {
                        const dest = nativeThreadUrl(s) ?? safeWebUrl(s.t3ThreadUrl) ?? cursorAgentUrl(s);
                        return h.tr.key(JSON.stringify([s.deviceId, s.harness, s.id])).children(
                          h.td.children(
                            h.div.children(
                              h.button
                                .attrs({ type: 'button', title: s.project })
                                .on(
                                  'click',
                                  WorkbenchMessage.SelectedOnlyFilter({ group: 'projects', value: s.project }),
                                )
                                .children(label('projects', s.project)),
                              dest !== undefined &&
                                h.a
                                  .attrs({
                                    'aria-label': `Open ${sessionDisplayName(s)}`,
                                    href: dest,
                                    title: sessionDisplayName(s),
                                  })
                                  .children(Icon(h, 'external', 12)),
                            ),
                          ),
                          h.td.children(
                            !s.multiModel
                              ? h.button
                                  .attrs({ type: 'button', title: s.model })
                                  .on('click', WorkbenchMessage.SelectedOnlyFilter({ group: 'models', value: s.model }))
                                  .children(modelLabel(s.model))
                              : h.span.attr('title', s.model).children(s.model),
                          ),
                          h.td.children(
                            h.button
                              .attr('type', 'button')
                              .on('click', WorkbenchMessage.SelectedOnlyFilter({ group: 'devices', value: s.deviceId }))
                              .children(label('devices', s.deviceId)),
                          ),
                          h.td
                            .attr('title', `Started ${sessionDate.format(new Date(s.startedAt))}`)
                            .children(sessionDate.format(new Date(s.lastActiveAt))),
                          h.td(valueOf(s, 'costUSD')),
                          h.td(formatValue(s.tokens, 'tokens')),
                        );
                      })
                    : h.tr.key('empty').children(h.td.attr('colspan', '6').children('No matching sessions.')),
                  Array.from({ length: Math.max(0, perPage - Math.max(1, data.sessions.length)) }, (_, i) =>
                    h.tr
                      .key(`filler-${i}`)
                      .class('filler')
                      .attr('aria-hidden', 'true')
                      .children(h.td.attr('colspan', '6')),
                  ),
                ),
              ),
            ),
      ),
      model.overlay !== null &&
        data !== undefined &&
        ScopeDialog(h, {
          props: {
            filters: activeFilters,
            fallbackFilters,
            loading: filtersLoading,
            error: filtersError,
            query,
            initialGroup: model.overlay.group,
            labels: labelLookup,
          },
          onEmit: {
            Applied: ({ filters: next }) => WorkbenchMessage.AppliedFilters({ filters: next }),
            RequestedClose: () => WorkbenchMessage.ClosedPalette(),
            RequestedRetry: () => WorkbenchMessage.RetriedFilters(),
          },
        }),
    );
  },
});

export const makeWorkbenchServicesLayer = (cacheLayer: Layer.Layer<UsageViewCache> = UsageViewCache.layer) =>
  Layer.mergeAll(
    GetUsageView.layer,
    GetUsageBucket.layer,
    GetUsageFilters.layer,
    GetDevices.layer,
    ExportSessionsCommand.layer,
    RefreshUsageCommand.layer,
    RefreshViewOnlyCommand.layer,
    RefreshIfExpiredCommand.layer,
    CancelPrefetchCommand.layer,
    RecordActiveViewCommand.layer,
    RefreshFiltersCommand.layer,
    SyncBrowserUrl.layer,
    PrefetchPageCommand.layer,
    PrefetchFiltersCommand.layer.pipe(Layer.provide(GetUsageFilters.layer)),
  ).pipe(Layer.provide(cacheLayer));

export const WorkbenchPageNoDeps = WorkbenchContentBase;
export const WorkbenchPage = WorkbenchContentBase.pipe(Component.provide(makeWorkbenchServicesLayer()));
