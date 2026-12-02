import { Query } from '@effect/ui';
import { Context, Deferred, Effect, Exit, Layer, Schema } from 'effect';
import { usageViewSize } from '#lib/client/dashboard-rpc';
import { makeWorkbenchCache, usageScopeKey } from '#lib/client/workbench-cache';
import {
  DashboardBucketBreakdown,
  DashboardView,
  Device,
  SessionSort,
  UsageFilters,
  UsageInfo,
  UsageQuery,
} from '#lib/shared/domain';
import { PricingInfo } from '#lib/shared/pricing';
import { AdminAccess, HubInfo, PricingSettings } from '#lib/shared/rpc';
import { isDefaultSessionSort } from '#lib/shared/session-sort';
import { DashboardRpc, RpcError } from '../services/dashboard-rpc';

export const UsageViewTag = Query.Tag('usage/view');
export const UsageBucketTag = Query.Tag('usage/bucket');
export const UsageFiltersTag = Query.Tag('usage/filters');
export const DevicesTag = Query.Tag('usage/devices');
export const AdminAccessTag = Query.Tag('settings/adminAccess');
export const PricingTag = Query.Tag('settings/pricing');
export const HubInfoTag = Query.Tag('settings/hubInfo');
export const UsageInfoTag = Query.Tag('settings/usageInfo');

const PricingCatalogSchema = Schema.Struct({
  info: PricingInfo,
  secretRequired: Schema.Boolean,
});

const UnresolvedPricingSchema = Schema.Struct({
  revision: Schema.String,
  unresolved: PricingSettings.fields.unresolved,
});

const currentUrlDay = (): string | undefined => {
  if (typeof window === 'undefined') return undefined;
  return new URLSearchParams(window.location.search).get('day') || undefined;
};

export interface UsageViewCacheShape {
  readonly getPage: (pageKey: string, now?: Date) => DashboardView | undefined;
  readonly getBase: (scopeSortKey: string, pageKey: string, now?: Date) => DashboardView | undefined;
  readonly putPage: (pageKey: string, view: DashboardView, started: Date) => void;
  readonly setActive: (scopeSortKey: string, view: DashboardView) => void;
  readonly invalidatePages: () => void;
  readonly prefetch: (
    pageKey: string,
    started: Date,
    run: Effect.Effect<DashboardView, RpcError>,
  ) => Effect.Effect<void>;
  readonly awaitPrefetch: (pageKey: string) => Effect.Effect<DashboardView | undefined>;
}

/**
 * Per-workbench view cache enforcing the 8-page / 8 MiB / 60s budget on reusable
 * pages while retaining ONLY the currently displayed view as a delta revision base
 * past the 60s page TTL (so minute polls still issue GetUsageViewUpdate and stale
 * prefetches can never overwrite the active scope's base or retain oversized views).
 * Also coordinates a single cancelable speculative prefetch that navigation can join.
 */
export class UsageViewCache extends Context.Service<UsageViewCache, UsageViewCacheShape>()('usage/UsageViewCache') {
  static readonly make = (weight: (value: DashboardView) => number = usageViewSize) =>
    Layer.sync(this, () => {
      const pages = makeWorkbenchCache<DashboardView>(weight);
      let activeBase: { readonly key: string; readonly view: DashboardView } | undefined;
      let inFlight:
        | { readonly key: string; readonly deferred: Deferred.Deferred<DashboardView | undefined> }
        | undefined;
      return {
        getPage: (pageKey, now) => pages.get(pageKey, now),
        getBase: (scopeSortKey, pageKey, now) =>
          pages.get(pageKey, now) ?? (activeBase?.key === scopeSortKey ? activeBase.view : undefined),
        putPage: (pageKey, view, started) => {
          pages.put(pageKey, view, started);
        },
        setActive: (scopeSortKey, view) => {
          activeBase = { key: scopeSortKey, view };
        },
        invalidatePages: () => {
          pages.clear();
        },
        prefetch: (pageKey, started, run) =>
          Effect.suspend(() => {
            if (pages.get(pageKey)) return Effect.void;
            if (inFlight?.key === pageKey) return Deferred.await(inFlight.deferred).pipe(Effect.asVoid);
            const deferred = Deferred.makeUnsafe<DashboardView | undefined>();
            const entry = { key: pageKey, deferred };
            inFlight = entry;
            return run.pipe(
              Effect.tap((view) =>
                Effect.sync(() => {
                  pages.put(pageKey, view, started);
                }),
              ),
              Effect.onExit((exit) =>
                Effect.sync(() => {
                  if (inFlight === entry) inFlight = undefined;
                }).pipe(Effect.andThen(Deferred.succeed(deferred, Exit.isSuccess(exit) ? exit.value : undefined))),
              ),
              Effect.ignore,
            );
          }),
        awaitPrefetch: (pageKey) =>
          Effect.suspend(() =>
            inFlight?.key === pageKey ? Deferred.await(inFlight.deferred) : Effect.succeed(undefined),
          ),
      };
    });

  static readonly layer = this.make(usageViewSize);
}

export class GetUsageView extends Query.Service<GetUsageView>()('usage/GetUsageView', {
  args: {
    query: UsageQuery,
    page: Schema.Number,
    sort: SessionSort,
  },
  success: DashboardView,
  error: RpcError,
  staleTime: '1 minute',
  idleTimeToLive: '0 millis',
  tags: [UsageViewTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      const viewCache = yield* UsageViewCache;
      return ({ query, page, sort }) =>
        Effect.gen(function* () {
          const scopeSortKey = `${usageScopeKey(query)}:${sort.by}:${sort.order}`;
          const pageKey = `${scopeSortKey}:${page}`;
          const cached = viewCache.getPage(pageKey);
          if (cached) return cached;
          const prefetched = yield* viewCache.awaitPrefetch(pageKey);
          if (prefetched) return prefetched;
          const base = viewCache.getBase(scopeSortKey, pageKey);
          const started = new Date();
          // On a cold first load with ?day=... in the URL, ask the hub to embed that bucket.
          const requestedBucket = !base ? currentUrlDay() : undefined;
          const view = yield* rpc.getUsageView(
            query,
            page,
            base,
            isDefaultSessionSort(sort) ? undefined : sort,
            requestedBucket,
          );
          viewCache.putPage(pageKey, view, started);
          return view;
        });
    }),
  );
}

export class GetUsageBucket extends Query.Service<GetUsageBucket>()('usage/GetUsageBucket', {
  args: {
    query: UsageQuery,
    bucket: Schema.String,
    viewRevision: Schema.String,
  },
  success: Schema.NullOr(DashboardBucketBreakdown),
  error: RpcError,
  staleTime: '5 minutes',
  tags: [UsageBucketTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return ({ query, bucket }) => rpc.getUsageBucket(query, bucket);
    }),
  );
}

export class GetUsageFilters extends Query.Service<GetUsageFilters>()('usage/GetUsageFilters', {
  args: {
    devices: Schema.optionalKey(Schema.Array(Schema.String)),
    filterRevision: Schema.String,
  },
  success: UsageFilters,
  error: RpcError,
  staleTime: '5 minutes',
  tags: [UsageFiltersTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return ({ devices }) => rpc.getUsageFilters(devices);
    }),
  );
}

export class GetDevices extends Query.Service<GetDevices>()('usage/GetDevices', {
  success: Schema.Array(Device),
  error: RpcError,
  staleTime: '1 minute',
  tags: [DevicesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return () => rpc.getDevices();
    }),
  );
}

export class GetAdminAccess extends Query.Service<GetAdminAccess>()('settings/GetAdminAccess', {
  success: AdminAccess,
  error: RpcError,
  staleTime: '5 minutes',
  tags: [AdminAccessTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return () => rpc.getAdminAccess();
    }),
  );
}

export class GetPricingCatalog extends Query.Service<GetPricingCatalog>()('settings/GetPricingCatalog', {
  success: PricingCatalogSchema,
  error: RpcError,
  staleTime: '5 minutes',
  tags: [PricingTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return () => rpc.getPricingCatalog();
    }),
  );
}

export class GetUnresolvedPricing extends Query.Service<GetUnresolvedPricing>()('settings/GetUnresolvedPricing', {
  args: { query: UsageQuery },
  success: UnresolvedPricingSchema,
  error: RpcError,
  staleTime: '1 minute',
  tags: [PricingTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return ({ query }) => rpc.getUnresolvedPricing(query);
    }),
  );
}

export class GetHubInfo extends Query.Service<GetHubInfo>()('settings/GetHubInfo', {
  success: HubInfo,
  error: RpcError,
  staleTime: '1 minute',
  tags: [HubInfoTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return () => rpc.getHubInfo();
    }),
  );
}

export class GetUsageInfo extends Query.Service<GetUsageInfo>()('settings/GetUsageInfo', {
  args: { timezone: Schema.String },
  success: UsageInfo,
  error: RpcError,
  staleTime: '1 minute',
  tags: [UsageInfoTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      return ({ timezone }) => rpc.getUsageInfo({ timezone });
    }),
  );
}
