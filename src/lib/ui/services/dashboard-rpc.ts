import { Context, Effect, Layer, Schema } from 'effect';
import { makeDashboardClient } from '#lib/client/dashboard-rpc';
import type {
  DashboardBucketBreakdown,
  DashboardView,
  Device,
  SessionExport,
  SessionSort,
  UsageFilters,
  UsageInfo,
  UsageQuery,
} from '#lib/shared/domain';
import type { PricingInfo, PricingRule } from '#lib/shared/pricing';
import type { AdminAccess, HubInfo, PricingSettings } from '#lib/shared/rpc';

export class RpcError extends Schema.TaggedError<RpcError>()('RpcError', {
  message: Schema.String,
}) {}

const toRpcError = (fallback: string) => (cause: unknown) =>
  new RpcError({ message: cause instanceof Error ? cause.message : fallback });

const runAbortable = <A>(fallback: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: (signal) => run(signal),
    catch: toRpcError(fallback),
  });

export interface DashboardRpcShape {
  readonly getUsageView: (
    query: UsageQuery,
    page: number,
    base?: DashboardView,
    sort?: SessionSort,
    bucket?: string,
  ) => Effect.Effect<DashboardView, RpcError>;
  readonly getUsageBucket: (
    query: UsageQuery,
    bucket: string,
  ) => Effect.Effect<DashboardBucketBreakdown | null, RpcError>;
  readonly getUsageFilters: (devices?: readonly string[]) => Effect.Effect<UsageFilters, RpcError>;
  readonly getSessionExport: (query: UsageQuery) => Effect.Effect<SessionExport, RpcError>;
  readonly getDevices: () => Effect.Effect<readonly Device[], RpcError>;
  readonly getAdminAccess: () => Effect.Effect<AdminAccess, RpcError>;
  readonly getHubInfo: () => Effect.Effect<HubInfo, RpcError>;
  readonly getUsageInfo: (query: UsageQuery) => Effect.Effect<UsageInfo, RpcError>;
  readonly getPricingCatalog: () => Effect.Effect<Omit<PricingSettings, 'unresolved'>, RpcError>;
  readonly getUnresolvedPricing: (
    query: UsageQuery,
  ) => Effect.Effect<{ readonly revision: string; readonly unresolved: PricingSettings['unresolved'] }, RpcError>;
  readonly getPricing: (query: UsageQuery) => Effect.Effect<PricingSettings, RpcError>;
  readonly renameDevice: (deviceId: string, name: string, adminSecret: string) => Effect.Effect<Device, RpcError>;
  readonly revokeDevice: (deviceId: string, adminSecret: string) => Effect.Effect<Device, RpcError>;
  readonly restoreDevice: (deviceId: string, adminSecret: string) => Effect.Effect<Device, RpcError>;
  readonly setPricingRule: (rule: PricingRule, adminSecret: string) => Effect.Effect<PricingInfo, RpcError>;
  readonly deletePricingRule: (model: string, adminSecret: string) => Effect.Effect<PricingInfo, RpcError>;
  readonly refreshPricing: (adminSecret: string) => Effect.Effect<PricingInfo, RpcError>;
}

const wrapClient = (client: ReturnType<typeof makeDashboardClient>): DashboardRpcShape => ({
  getUsageView: (query, page, base, sort, bucket) =>
    runAbortable('Could not load usage.', (signal) => client.getUsageView(query, page, signal, base, sort, bucket)),
  getUsageBucket: (query, bucket) =>
    runAbortable('Could not load bucket breakdown.', (signal) => client.getUsageBucket(query, bucket, signal)),
  getUsageFilters: (devices) =>
    runAbortable('Could not load filters.', (signal) => client.getUsageFilters(devices, signal)),
  getSessionExport: (query) =>
    runAbortable('Could not export sessions.', (signal) => client.getSessionExport(query, signal)),
  getDevices: () => runAbortable('Could not load devices.', (signal) => client.getDevices(signal)),
  getAdminAccess: () => runAbortable('Could not load access details.', (signal) => client.getAdminAccess(signal)),
  getHubInfo: () => runAbortable('Could not load hub details. Try again.', (signal) => client.getHubInfo(signal)),
  getUsageInfo: (query) =>
    runAbortable('Could not load data sources. Try again.', (signal) => client.getUsageInfo(query, signal)),
  getPricingCatalog: () => runAbortable('Could not load model prices.', (signal) => client.getPricingCatalog(signal)),
  getUnresolvedPricing: (query) =>
    runAbortable('Could not load unpriced models.', (signal) => client.getUnresolvedPricing(query, signal)),
  getPricing: (query) => runAbortable('Could not load pricing.', (signal) => client.getPricing(query, signal)),
  renameDevice: (deviceId, name, adminSecret) =>
    runAbortable('Could not update this device. Try again.', () => client.renameDevice(deviceId, name, adminSecret)),
  revokeDevice: (deviceId, adminSecret) =>
    runAbortable('Could not update this device. Try again.', () => client.revokeDevice(deviceId, adminSecret)),
  restoreDevice: (deviceId, adminSecret) =>
    runAbortable('Could not update this device. Try again.', () => client.restoreDevice(deviceId, adminSecret)),
  setPricingRule: (rule, adminSecret) =>
    runAbortable('Could not update pricing. Try again.', () => client.setPricingRule(rule, adminSecret)),
  deletePricingRule: (model, adminSecret) =>
    runAbortable('Could not update pricing. Try again.', () => client.deletePricingRule(model, adminSecret)),
  refreshPricing: (adminSecret) =>
    runAbortable('Could not update pricing. Try again.', () => client.refreshPricing(adminSecret)),
});

export class DashboardRpc extends Context.Service<DashboardRpc, DashboardRpcShape>()('token-tracker/DashboardRpc') {
  static readonly layer = (url = '/rpc', requestTimeoutMs = 120_000) =>
    Layer.effect(
      this,
      Effect.acquireRelease(
        Effect.sync(() => makeDashboardClient(url, { requestTimeoutMs })),
        (client) => Effect.promise(() => client.dispose()),
      ).pipe(Effect.map(wrapClient)),
    );
}
