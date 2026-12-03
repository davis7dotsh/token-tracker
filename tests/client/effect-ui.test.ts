import { expect, test } from 'bun:test';
import { Component } from '@effect/ui';
import { Locator, TestHost } from '@effect/ui/testing';
import { HtmlLocator, HtmlPlay, TestHtmlHost } from '@effect/ui/html/testing';
import { Deferred, Effect, Layer } from 'effect';
import { AtomRegistry } from 'effect/reactivity';
import { createPricingSaves } from '../../src/lib/client/pricing-saves';
import type { DashboardBucketBreakdown, DashboardView } from '../../src/lib/shared/domain';
import type { PricingInfo, PricingRule } from '../../src/lib/shared/pricing';
import type { PricingSettings } from '../../src/lib/shared/rpc';
import { UsageViewCache } from '../../src/lib/ui/queries/usage';
import { DashboardRpc, RpcError, type DashboardRpcShape } from '../../src/lib/ui/services/dashboard-rpc';
import { DataPage } from '../../src/lib/ui/settings/DataPage';
import { PricingEditor, PricingSavesService } from '../../src/lib/ui/settings/PricingEditor';
import { makeLabeler } from '../../src/lib/ui/workbench/shared';
import {
  makeWorkbenchServicesLayer,
  WorkbenchMessage,
  WorkbenchPage,
  WorkbenchPageNoDeps,
} from '../../src/lib/ui/workbench/WorkbenchPage';
import { parseWorkbenchUrl, UrlNavigator } from '../../src/lib/ui/workbench/url';

const sampleInfo = (revision: string, rules: readonly PricingRule[]): PricingInfo => ({
  source: 'https://models.dev/api.json',
  updatedAt: '2026-10-01',
  checkedAt: null,
  refreshError: null,
  revision,
  models: ['old-target', 'new-target', 'claude-opus-4-6', 'gpt-5'],
  rules,
});

const stubRpc = (overrides: Partial<DashboardRpcShape>): DashboardRpcShape => {
  const unsupported = () => Effect.fail(new RpcError({ message: 'unexpected rpc call' }));
  return {
    getUsageView: unsupported,
    getUsageBucket: unsupported,
    getUsageFilters: unsupported,
    getSessionExport: unsupported,
    getDevices: unsupported,
    getAdminAccess: unsupported,
    getHubInfo: unsupported,
    getUsageInfo: unsupported,
    getPricingCatalog: unsupported,
    getUnresolvedPricing: unsupported,
    getPricing: unsupported,
    renameDevice: unsupported,
    revokeDevice: unsupported,
    restoreDevice: unsupported,
    setPricingRule: unsupported,
    deletePricingRule: unsupported,
    refreshPricing: unsupported,
    ...overrides,
  };
};

const baseLayer = (rpc: DashboardRpcShape, saves = createPricingSaves(async () => sampleInfo('r1', []))) =>
  Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(PricingSavesService, saves),
  );

const defaultQuery = { range: 'all' as const, timezone: 'UTC' };

test('PricingEditor Retry recovers from an initial server-load failure and keeps catalog editable if usage scan fails', async () => {
  let catalogCalls = 0;
  let unresolvedCalls = 0;
  const recoveredCatalog = {
    info: sampleInfo('rev-1', [{ model: 'custom-a', kind: 'alias' as const, target: 'claude-opus-4-6' }]),
    secretRequired: false,
  };
  const rpc = stubRpc({
    getPricingCatalog: () =>
      Effect.sync(() => {
        catalogCalls += 1;
        return recoveredCatalog;
      }),
    getUnresolvedPricing: () =>
      Effect.suspend(() => {
        unresolvedCalls += 1;
        return Effect.fail(new RpcError({ message: 'Usage scan timed out' }));
      }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PricingEditor, {
        initialCatalog: null,
        initialCatalogError: 'Hub unavailable during SSR',
        query: defaultQuery,
      });

      yield* play.expect(HtmlLocator.role('alert')).toHaveText('Hub unavailable during SSR');
      expect(catalogCalls).toBe(0);

      yield* play.click(HtmlLocator.role('button', { name: 'Retry' }));
      expect(catalogCalls).toBe(1);
      expect(unresolvedCalls).toBe(1);
      // Even though getUnresolvedPricing failed, saved catalog rules are immediately editable!
      yield* play.expect(HtmlLocator.label('Model ID')).toHaveValue('custom-a');
      yield* play.expect(HtmlLocator.label('Actual model')).toHaveValue('claude-opus-4-6');
      yield* play.expect(HtmlLocator.role('alert')).toHaveText('Usage scan timed out');
    }).pipe(Effect.scoped, Effect.provide(baseLayer(rpc))),
  );
});

test('PricingEditor rebuilds a clean draft from accepted catalog rules on revision mismatch', async () => {
  const initialCatalog = {
    info: sampleInfo('rev-1', [{ model: 'alias-m', kind: 'alias' as const, target: 'old-target' }]),
    secretRequired: false,
  };
  const updated: PricingSettings = {
    info: sampleInfo('rev-2', [{ model: 'alias-m', kind: 'alias', target: 'new-target' }]),
    secretRequired: false,
    unresolved: [],
  };
  const rpc = stubRpc({
    getUnresolvedPricing: () => Effect.succeed({ revision: 'rev-2', unresolved: [] }),
    getPricing: () => Effect.succeed(updated),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PricingEditor, {
        initialCatalog,
        initialCatalogError: '',
        query: defaultQuery,
      });

      // Revision mismatch triggers atomic getPricing, acknowledges rev-2, and updates the clean draft.
      yield* play.expect(HtmlLocator.label('Model ID')).toHaveValue('alias-m');
      yield* play.expect(HtmlLocator.label('Actual model')).toHaveValue('new-target');
    }).pipe(Effect.scoped, Effect.provide(baseLayer(rpc))),
  );
});

test('PricingEditor drops an in-flight catalog read that predates a newer write', async () => {
  const gate = Deferred.makeUnsafe<Omit<PricingSettings, 'unresolved'>>();
  let catalogCalls = 0;
  const freshRules: PricingRule[] = [{ model: 'alias-m', kind: 'alias', target: 'new-target' }];
  const saves = createPricingSaves(async () => sampleInfo('rev-2', freshRules));
  const rpc = stubRpc({
    getPricingCatalog: () => {
      catalogCalls += 1;
      if (catalogCalls === 1) return Deferred.await(gate);
      return Effect.succeed({
        info: sampleInfo('rev-2', freshRules),
        secretRequired: false,
      });
    },
    getUnresolvedPricing: () => Effect.succeed({ revision: 'rev-2', unresolved: [] }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PricingEditor, {
        initialCatalog: null,
        initialCatalogError: '',
        query: defaultQuery,
      });

      // While the initial getPricingCatalog (since = 0) is still in flight, a write settles (generation -> 1).
      saves.submit({ type: 'set', rule: { model: 'alias-m', kind: 'alias', target: 'new-target' } }, '');
      yield* Effect.sleep('20 millis');

      // Now complete the older read with stale 'old-target'.
      yield* Deferred.succeed(gate, {
        info: sampleInfo('rev-1', [{ model: 'alias-m', kind: 'alias', target: 'old-target' }]),
        secretRequired: false,
      });
      yield* Effect.sleep('20 millis');

      // The stale read must NOT overwrite the accepted 'new-target' rule.
      expect(saves.state().rules).toEqual(freshRules);
      yield* play.expect(HtmlLocator.label('Actual model')).toHaveValue('new-target');
    }).pipe(Effect.scoped, Effect.provide(baseLayer(rpc, saves))),
  );
});

test('PricingEditor Discard clears a failed new model draft instead of restoring the failed rule', async () => {
  const saves = createPricingSaves(async () => {
    throw new Error('Wrong pairing secret');
  });
  const initialCatalog = {
    info: sampleInfo('rev-1', []),
    secretRequired: true,
  };
  const rpc = stubRpc({
    getUnresolvedPricing: () => Effect.succeed({ revision: 'rev-1', unresolved: [] }),
    getPricing: () => Effect.succeed({ ...initialCatalog, unresolved: [] }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PricingEditor, {
        initialCatalog,
        initialCatalogError: '',
        query: defaultQuery,
      });

      yield* play.click(HtmlLocator.role('button', { name: 'Add a rule' }));
      yield* play.type(HtmlLocator.label('Model ID'), 'my-new-model');
      yield* play.click(HtmlLocator.role('button', { name: 'Free' }));
      yield* Effect.sleep('20 millis');

      yield* play.expect(HtmlLocator.role('alert')).toHaveText('Wrong pairing secret');
      yield* play.click(HtmlLocator.role('button', { name: 'Discard' }));

      // Discarded draft resets to default alias kind (not the failed 'free' rule).
      yield* play.expect(HtmlLocator.label('Actual model')).toHaveValue('');
      expect(saves.state().failures.size).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(baseLayer(rpc, saves))),
  );
});

const emptyDimension = { totalCount: 0, rows: [] };

const sampleView = (revision = 'v1'): DashboardView => ({
  machine: 'enceladus',
  generatedAt: '2026-10-04T12:00:00.000Z',
  timezone: 'UTC',
  range: '7d',
  period: { start: '2026-09-28', end: '2026-10-04' },
  totals: {
    tokens: 1500,
    costUSD: 0.42,
    unpricedTokens: 0,
    sessions: 1,
  },
  previous: null,
  buckets: [
    { key: '2026-10-03', tokens: 700, costUSD: 0.2 },
    { key: '2026-10-04', tokens: 800, costUSD: 0.22 },
  ],
  breakdown: {
    models: {
      totalCount: 20,
      rows: [{ name: 'claude-opus-4-6', tokens: 1500, costUSD: 0.42, t: [700, 800], c: [0.2, 0.22] }],
    },
    harnesses: {
      totalCount: 1,
      rows: [{ name: 'claude', tokens: 1500, costUSD: 0.42, t: [700, 800], c: [0.2, 0.22] }],
    },
    providers: emptyDimension,
    devices: emptyDimension,
    projects: emptyDimension,
  },
  filterCounts: { devices: 1, harnesses: 1, providers: 1, models: 1, projects: 1 },
  filterRevision: 'f1',
  projectLabels: [],
  sessions: [],
  sessionCount: 0,
  sessionOffset: 0,
  viewRevision: revision,
});

const sampleBucket = (key: string, viewRevision: string): DashboardBucketBreakdown => ({
  key,
  viewRevision,
  breakdown: sampleView(viewRevision).breakdown,
  projectLabels: [],
});

test('WorkbenchPage selects a chart bucket without refetching GetUsageView and retains view on refresh failure', async () => {
  let viewCalls = 0;
  let bucketCalls = 0;
  let failView = false;
  const navigated: string[] = [];

  const rpc = stubRpc({
    getUsageView: () =>
      Effect.suspend(() => {
        viewCalls += 1;
        if (failView) return Effect.fail(new RpcError({ message: 'Hub temporarily offline' }));
        return Effect.succeed(sampleView('v1'));
      }),
    getUsageBucket: (_query, bucket) =>
      Effect.sync(() => {
        bucketCalls += 1;
        return sampleBucket(bucket, 'v1');
      }),
  });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, {
      navigate: (search) =>
        Effect.sync(() => {
          navigated.push(search);
        }),
    }),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkbenchPage, { passcodeEnabled: false });
      expect(viewCalls).toBe(1);
      expect(bucketCalls).toBe(0);

      // Selecting a bucket fetches only GetUsageBucket — never GetUsageView.
      yield* play.click(HtmlLocator.role('button', { name: /Oct 3/ }));
      expect(viewCalls).toBe(1);
      expect(bucketCalls).toBe(1);
      expect(navigated.at(-1)).toBe('?day=2026-10-03');

      // A failed refresh of the current scope surfaces the error while keeping the existing breakdown visible.
      failView = true;
      play.root.send(WorkbenchMessage.TickedPoll());
      yield* TestHost.settle;
      expect(viewCalls).toBe(2);
      yield* play.expect(HtmlLocator.role('alert')).toHaveText(/Hub temporarily offline/);
      yield* play.expect(Locator.className('breakdown')).toExist();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('PricingEditor Retry retries the displayed write error even when a subsequent catalog reload also fails', async () => {
  let writeAttempts = 0;
  let readAttempts = 0;
  const saves = createPricingSaves(async () => {
    writeAttempts += 1;
    throw new Error('Wrong pairing secret');
  });
  const initialCatalog = {
    info: sampleInfo('rev-1', []),
    secretRequired: true,
  };
  let unresolvedAttempts = 0;
  const rpc = stubRpc({
    getUnresolvedPricing: () =>
      Effect.suspend(() => {
        unresolvedAttempts += 1;
        if (unresolvedAttempts === 1) return Effect.succeed({ revision: 'rev-1', unresolved: [] });
        readAttempts += 1;
        return Effect.fail(new RpcError({ message: 'Unresolved reload failed' }));
      }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PricingEditor, {
        initialCatalog,
        initialCatalogError: '',
        query: defaultQuery,
      });

      yield* play.click(HtmlLocator.role('button', { name: 'Add a rule' }));
      yield* play.type(HtmlLocator.label('Model ID'), 'my-new-model');
      yield* play.click(HtmlLocator.role('button', { name: 'Free' }));
      yield* Effect.sleep('20 millis');

      expect(writeAttempts).toBe(1);
      expect(readAttempts).toBe(1);
      yield* play.expect(HtmlLocator.role('alert')).toHaveText('Wrong pairing secret');

      // Clicking Retry must retry the displayed write (writeAttempts -> 2), NOT only the catalog reload.
      yield* play.click(HtmlLocator.role('button', { name: 'Retry' }));
      yield* Effect.sleep('20 millis');
      expect(writeAttempts).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(baseLayer(rpc, saves))),
  );
});

test('WorkbenchPage preserves active view as delta base across minute polls and enforces the 8-page cache limit', async () => {
  const seenBases: Array<string | undefined> = [];
  const requestedPages: number[] = [];
  const viewWithPages = (page: number): DashboardView => ({
    ...sampleView('v1'),
    sessionCount: 150,
    sessionOffset: (page - 1) * 12,
  });

  const rpc = stubRpc({
    getUsageView: (_query, page, base) =>
      Effect.sync(() => {
        requestedPages.push(page);
        seenBases.push(base?.viewRevision);
        return viewWithPages(page);
      }),
  });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, { navigate: () => Effect.void }),
  );

  const MeasuredWorkbenchPage = WorkbenchPageNoDeps.pipe(
    Component.provide(makeWorkbenchServicesLayer(UsageViewCache.make(() => 1024))),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MeasuredWorkbenchPage, { passcodeEnabled: false });
      expect(requestedPages).toEqual([1]);
      expect(seenBases).toEqual([undefined]);

      // Minute poll invalidates page cache but keeps the displayed view as delta base.
      play.root.send(WorkbenchMessage.TickedPoll());
      yield* TestHost.settle;
      expect(requestedPages).toEqual([1, 1]);
      expect(seenBases).toEqual([undefined, 'v1']);

      // Visit pages 2..10 (9 more pages, evicting page 1 from the 8-page cache).
      for (let p = 2; p <= 10; p++) {
        play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl(`?page=${p}`) }));
        yield* TestHost.settle;
      }
      // Returning to page 9 (still in the 8-page cache) must NOT trigger an RPC.
      const beforeCached = requestedPages.length;
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?page=9') }));
      yield* TestHost.settle;
      expect(requestedPages.length).toBe(beforeCached);

      // Returning to page 1 (evicted after visiting 10 pages) MUST trigger an RPC.
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?page=1') }));
      yield* TestHost.settle;
      expect(requestedPages.length).toBe(beforeCached + 1);
      expect(requestedPages.at(-1)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('WorkbenchPage does not retain oversized views that exceed the 8 MiB cache budget', async () => {
  const requestedPages: number[] = [];
  const rpc = stubRpc({
    getUsageView: (_query, page) =>
      Effect.sync(() => {
        requestedPages.push(page);
        return { ...sampleView('v1'), sessionCount: 50, sessionOffset: (page - 1) * 12 };
      }),
  });
  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, { navigate: () => Effect.void }),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      // Default usageViewSize returns Infinity for unmeasured views (exceeding 8 MiB).
      const play = yield* HtmlPlay.make(WorkbenchPage, { passcodeEnabled: false });
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?page=2') }));
      yield* TestHost.settle;
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?page=1') }));
      yield* TestHost.settle;
      expect(requestedPages).toEqual([1, 2, 1]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('WorkbenchPage ChangedPopState within the same scope does not cancel an in-flight CSV export', async () => {
  const exportGate = Deferred.makeUnsafe<never>();
  let exportInterrupted = false;

  const rpc = stubRpc({
    getUsageView: () => Effect.succeed({ ...sampleView('v1'), sessionCount: 1 }),
    getSessionExport: () =>
      Deferred.await(exportGate).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            exportInterrupted = true;
          }),
        ),
      ),
  });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, { navigate: () => Effect.void }),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkbenchPage, { passcodeEnabled: false });
      play.root.send(WorkbenchMessage.ClickedExport());
      yield* TestHost.settle;

      // Same-scope URL update (switching to line chart) must NOT interrupt the export.
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?chart=line') }));
      yield* TestHost.settle;
      expect(exportInterrupted).toBe(false);

      // Applying unchanged filters must NOT interrupt the export either.
      play.root.send(WorkbenchMessage.AppliedFilters({ filters: {} }));
      yield* TestHost.settle;
      expect(exportInterrupted).toBe(false);

      // Scope-changing URL update (switching range to 30d) MUST interrupt the export.
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?range=30d') }));
      yield* TestHost.settle;
      expect(exportInterrupted).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('WorkbenchPage stale prefetch finishing after scope switch does not clobber active delta base', async () => {
  const stalePrefetchGate = Deferred.makeUnsafe<DashboardView>();
  const sixMonthBases: Array<string | undefined> = [];

  const rpc = stubRpc({
    getUsageView: (query, page, base) => {
      if (query.range === '7d' && page === 2) {
        return Deferred.await(stalePrefetchGate);
      }
      if (query.range === '6m') {
        sixMonthBases.push(base?.viewRevision);
        return Effect.succeed({ ...sampleView('v-6m'), range: '6m', sessionCount: 24 });
      }
      return Effect.succeed({ ...sampleView('v-7d'), range: '7d', sessionCount: 24 });
    },
  });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, { navigate: () => Effect.void }),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkbenchPage, { passcodeEnabled: false });

      // Hover Next sessions in 7d -> starts background prefetch for 7d page 2.
      play.root.send(WorkbenchMessage.WarmedPage({ page: 2 }));
      yield* TestHost.settle;

      // Switch to 6m -> 6m loads and becomes the active displayed view.
      yield* play.click(HtmlLocator.role('button', { name: '6m' }));
      expect(sixMonthBases).toEqual([undefined]);

      // Old 7d page 2 prefetch completes late -> must NOT overwrite 6m's activeBase.
      const staleView: DashboardView = { ...sampleView('v-7d-p2'), range: '7d', sessionCount: 24 };
      yield* Deferred.succeed(stalePrefetchGate, staleView);
      yield* Effect.sleep('20 millis');

      // Next 6m minute poll MUST still receive 'v-6m' as its delta base.
      play.root.send(WorkbenchMessage.TickedPoll());
      yield* TestHost.settle;
      expect(sixMonthBases).toEqual([undefined, 'v-6m']);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('WorkbenchPage refreshes expired usage on tab visibility return and resets page on unchanged AppliedFilters', async () => {
  let viewCalls = 0;
  const navigated: string[] = [];
  const rpc = stubRpc({
    getUsageView: (_query, page) =>
      Effect.sync(() => {
        viewCalls += 1;
        return { ...sampleView(`v${viewCalls}`), sessionCount: 50, sessionOffset: (page - 1) * 12 };
      }),
  });
  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, {
      navigate: (search) =>
        Effect.sync(() => {
          navigated.push(search);
        }),
    }),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkbenchPage, { passcodeEnabled: false });
      expect(viewCalls).toBe(1);

      // Default usageViewSize returns Infinity so page cache has no entry -> returning tab refreshes immediately.
      play.root.send(WorkbenchMessage.ChangedVisibility({ visible: false }));
      yield* TestHost.settle;
      play.root.send(WorkbenchMessage.ChangedVisibility({ visible: true }));
      yield* TestHost.settle;
      expect(viewCalls).toBe(2);

      // Navigate to page 3, then apply unchanged filters -> page resets to 1.
      play.root.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl('?page=3') }));
      yield* TestHost.settle;
      play.root.send(WorkbenchMessage.AppliedFilters({ filters: {} }));
      yield* TestHost.settle;
      expect(navigated.at(-1)).toBe('');
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('DataPage lets users toggle Cursor usage details and makeLabeler ignores prototype keys', async () => {
  const label = makeLabeler({ machine: 'enceladus', deviceNames: {}, projectLabels: {} });
  expect(label('devices', 'constructor')).toBe('constructor');
  expect(label('projects', 'toString')).toBe('toString');
  expect(label('devices', 'local')).toBe('enceladus');

  const rpc = stubRpc({
    getUsageInfo: () =>
      Effect.succeed({
        machine: 'enceladus',
        pricing: { source: 'https://models.dev/api.json', method: 'catalog', updatedAt: '2026-10-01' },
        sources: [],
        warnings: [],
      }),
  });
  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(DataPage, { cursorKeySaved: null, initialMessage: '' });
      expect(play.root.model()?.cursorOpen).toBe(false);
      yield* play.fire(Locator.tag('details'), 'toggle', { open: true });
      expect(play.root.model()?.cursorOpen).toBe(true);
      yield* play.fire(Locator.tag('details'), 'toggle', { open: false });
      expect(play.root.model()?.cursorOpen).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

test('WorkbenchPage hover+focus deduplicates page prefetch and bucket reconciliation retires stale prefetches', async () => {
  const page2Gate = Deferred.makeUnsafe<DashboardView>();
  let page2Starts = 0;
  let page2V2Starts = 0;
  let page2Aborts = 0;
  let bucketAttempts = 0;
  let viewRev = 'v1';

  const rpc = stubRpc({
    getUsageView: (_query, page) => {
      if (page === 2 && viewRev === 'v1') {
        page2Starts += 1;
        return Deferred.await(page2Gate).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              page2Aborts += 1;
            }),
          ),
        );
      }
      if (page === 2 && viewRev === 'v2') {
        page2V2Starts += 1;
      }
      return Effect.succeed({ ...sampleView(viewRev), sessionCount: 50, sessionOffset: (page - 1) * 12 });
    },
    getUsageBucket: (_query, bucket) => {
      bucketAttempts += 1;
      if (bucketAttempts === 1) {
        return Effect.fail(new RpcError({ message: 'Transient bucket error' }));
      }
      viewRev = 'v2';
      return Effect.succeed(sampleBucket(bucket, 'v2'));
    },
  });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    TestHtmlHost.layer(),
    AtomRegistry.layer,
    Layer.succeed(DashboardRpc, rpc),
    Layer.succeed(UrlNavigator, { navigate: () => Effect.void }),
  );
  const MeasuredWorkbench = WorkbenchPageNoDeps.pipe(
    Component.provide(makeWorkbenchServicesLayer(UsageViewCache.make(() => 1024))),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MeasuredWorkbench, { passcodeEnabled: false });

      // Hover + focus on Next page must NOT abort or restart the in-flight page-2 prefetch.
      play.root.send(WorkbenchMessage.WarmedPage({ page: 2 }));
      yield* TestHost.settle;
      play.root.send(WorkbenchMessage.WarmedPage({ page: 2 }));
      yield* TestHost.settle;
      expect(page2Starts).toBe(1);
      expect(page2Aborts).toBe(0);

      // Select bucket -> fails transiently on attempt 1 (viewRev stays v1).
      yield* play.click(HtmlLocator.role('button', { name: /Oct 3/ }));
      expect(bucketAttempts).toBe(1);

      // Manual Refresh retries the failed bucket even when viewRevision was unchanged,
      // and bucket reconciliation to v2 retires the stale v1 prefetch!
      play.root.send(WorkbenchMessage.ClickedRefresh());
      yield* TestHost.settle;
      expect(bucketAttempts).toBeGreaterThanOrEqual(2);
      expect(page2Aborts).toBe(1);

      // Navigating to page 2 must NOT serve stale v1 from cache; it fetches fresh v2!
      play.root.send(WorkbenchMessage.ClickedPage({ page: 2 }));
      yield* TestHost.settle;
      expect(page2Starts).toBe(1);
      expect(page2V2Starts).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
