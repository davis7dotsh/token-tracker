import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Context, Effect, Layer, Queue, Redacted, Schema, Stream } from 'effect';
import {
  createAliasValidation,
  draftFromRule,
  draftIssue,
  rankCatalogMatches,
  ruleFromDraft,
  sameRule,
  type PricingDraft,
} from '#lib/client/pricing-editor';
import {
  catalogKey,
  intendedRule,
  isIdle,
  pendingWrite,
  sharedPricingSaves,
  type PricingSaves,
  type PricingSavesState,
  type PricingWriteResult,
} from '#lib/client/pricing-saves';
import { UsageQuery } from '#lib/shared/domain';
import { PricingInfo, PricingRule } from '#lib/shared/pricing';
import { PricingSettings } from '#lib/shared/rpc';
import { SharedAdminSecret } from '../atoms';
import { Icon } from '../components/Icon';
import { DashboardRpc } from '../services/dashboard-rpc';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

const summary = (rule: PricingRule) =>
  rule.kind === 'alias' ? `→ ${rule.target}` : rule.kind === 'free' ? 'Free' : (rule.nickname ?? 'Custom rates');

export class PricingSavesService extends Context.Service<PricingSavesService, PricingSaves | undefined>()(
  'settings/PricingSavesService',
) {
  static readonly layer = Layer.sync(this, () => sharedPricingSaves());
}

const PricingCatalogSchema = Schema.Struct({
  info: PricingInfo,
  secretRequired: Schema.Boolean,
});

const DraftRatesSchema = Schema.Struct({
  input: Schema.String,
  output: Schema.String,
  cacheRead: Schema.String,
  cacheWrite: Schema.String,
  cacheWrite1h: Schema.String,
});

const DraftSchema = Schema.Struct({
  model: Schema.String,
  kind: Schema.Literals(['alias', 'rates', 'free']),
  target: Schema.String,
  nickname: Schema.String,
  rates: DraftRatesSchema,
});
type SerializedDraft = typeof DraftSchema.Type;

const parseRate = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isNaN(n) ? null : n;
};

const toRuleDraft = (draft: SerializedDraft): PricingDraft => ({
  model: draft.model,
  kind: draft.kind,
  target: draft.target,
  nickname: draft.nickname,
  rates: {
    input: parseRate(draft.rates.input),
    output: parseRate(draft.rates.output),
    cacheRead: parseRate(draft.rates.cacheRead),
    cacheWrite: parseRate(draft.rates.cacheWrite),
    cacheWrite1h: parseRate(draft.rates.cacheWrite1h),
  },
});

const fromRuleToDraft = (model: string, rule?: PricingRule): SerializedDraft => {
  const d = draftFromRule(model, rule);
  return {
    model: d.model,
    kind: d.kind,
    target: d.target,
    nickname: d.nickname,
    rates: {
      input: d.rates.input === null ? '' : String(d.rates.input),
      output: d.rates.output === null ? '' : String(d.rates.output),
      cacheRead: d.rates.cacheRead === null ? '' : String(d.rates.cacheRead),
      cacheWrite: d.rates.cacheWrite === null ? '' : String(d.rates.cacheWrite),
      cacheWrite1h: d.rates.cacheWrite1h === null ? '' : String(d.rates.cacheWrite1h),
    },
  };
};

const WriteSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('set'), rule: PricingRule }),
  Schema.Struct({ type: Schema.Literal('delete'), model: Schema.String }),
  Schema.Struct({ type: Schema.Literal('refresh') }),
]);

const FailureEntrySchema = Schema.Struct({
  key: Schema.String,
  isCatalog: Schema.Boolean,
  write: WriteSchema,
  message: Schema.String,
});

const SaveSnapshotSchema = Schema.Struct({
  rules: Schema.Array(PricingRule),
  inFlight: Schema.NullOr(WriteSchema),
  queued: Schema.Array(WriteSchema),
  failures: Schema.Array(FailureEntrySchema),
  generation: Schema.Number,
});
type SaveSnapshot = typeof SaveSnapshotSchema.Type;

const toSaveSnapshot = (state: PricingSavesState | undefined): SaveSnapshot =>
  state
    ? {
        rules: [...state.rules],
        inFlight: state.inFlight ?? null,
        queued: [...state.queued],
        failures: [...state.failures.entries()].map(([key, value]) => ({
          key: key === catalogKey ? '__catalog__' : String(key),
          isCatalog: key === catalogKey,
          write: value.write,
          message: value.message,
        })),
        generation: state.generation,
      }
    : { rules: [], inFlight: null, queued: [], failures: [], generation: 0 };

const fromSaveSnapshot = (snapshot: SaveSnapshot): PricingSavesState => ({
  rules: snapshot.rules,
  inFlight: snapshot.inFlight ?? undefined,
  queued: snapshot.queued,
  failures: new Map(
    snapshot.failures.map((f) => [f.isCatalog ? catalogKey : f.key, { write: f.write, message: f.message }]),
  ),
  generation: snapshot.generation,
});

export const PricingMessage = UiSchema.TaggedEnum({
  UpdatedAdminSecret: { value: Schema.Redacted(Schema.String) },
  ClickedSwitchModel: { model: Schema.String },
  UpdatedModelId: { value: Schema.String },
  CommittedModelId: { value: Schema.String },
  ClickedKind: { kind: Schema.Literals(['alias', 'rates', 'free']) },
  OpenedTarget: {},
  ClosedTarget: {},
  UpdatedTarget: { value: Schema.String },
  HighlightedTarget: { index: Schema.Number },
  NavigatedTarget: { step: Schema.Number },
  PickedTarget: { name: Schema.String },
  UpdatedNickname: { value: Schema.String },
  UpdatedRate: {
    field: Schema.Literals(['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h']),
    value: Schema.String,
  },
  RequestedFlushAutosave: {},
  RequestedFlushOnFocusOut: {},
  ClickedResetRule: {},
  ClickedRefreshCatalog: {},
  ClickedRetryLoad: {},
  ClickedRetryWrite: { write: WriteSchema },
  FiredAutosaveTimer: {},
  LoadedCatalog: {
    catalog: PricingCatalogSchema,
    saveSnapshot: Schema.NullOr(SaveSnapshotSchema),
  },
  LoadedUnresolved: {
    unresolved: PricingSettings.fields.unresolved,
    saveSnapshot: Schema.NullOr(SaveSnapshotSchema),
  },
  LoadedPricing: {
    catalog: PricingCatalogSchema,
    unresolved: PricingSettings.fields.unresolved,
    saveSnapshot: Schema.NullOr(SaveSnapshotSchema),
  },
  FailedLoad: { message: Schema.String },
  IgnoredStaleLoad: {},
  ReceivedSavesUpdate: {
    snapshot: SaveSnapshotSchema,
    resultOk: Schema.NullOr(Schema.Boolean),
    resultInfo: Schema.NullOr(PricingInfo),
    resultWrite: Schema.NullOr(WriteSchema),
    failedWriteModel: Schema.NullOr(Schema.String),
    settledIdle: Schema.Boolean,
    initialSync: Schema.Boolean,
  },
});

class SubmitPricingWriteCommand extends Command.Service<SubmitPricingWriteCommand>()('settings/SubmitPricingWrite', {
  args: { write: WriteSchema, adminSecret: Schema.Redacted(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const saves = yield* PricingSavesService;
      return ({ write, adminSecret }) =>
        Effect.sync(() => {
          saves?.submit(write, Redacted.value(adminSecret));
          return Component.noop;
        });
    }),
  );
}

class DiscardPricingModelCommand extends Command.Service<DiscardPricingModelCommand>()('settings/DiscardPricingModel', {
  args: { model: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const saves = yield* PricingSavesService;
      return ({ model }) =>
        Effect.sync(() => {
          saves?.discard(model);
          return Component.noop;
        });
    }),
  );
}

class LoadPricingCatalogCommand extends Command.Service<LoadPricingCatalogCommand>()('settings/LoadPricingCatalog', {
  mode: 'switch',
  success: PricingMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      const saves = yield* PricingSavesService;
      return () =>
        Effect.gen(function* () {
          if (saves && !isIdle(saves.state())) return PricingMessage.IgnoredStaleLoad();
          const since = saves ? saves.state().generation : 0;
          const catalog = yield* rpc.getPricingCatalog();
          if (saves && !saves.acknowledge(catalog.info.rules, since)) {
            return PricingMessage.IgnoredStaleLoad();
          }
          return PricingMessage.LoadedCatalog({
            catalog: { info: catalog.info, secretRequired: catalog.secretRequired },
            saveSnapshot: saves ? toSaveSnapshot(saves.state()) : null,
          });
        }).pipe(Effect.catch((err) => Effect.succeed(PricingMessage.FailedLoad({ message: err.message }))));
    }),
  );
}

class LoadUnresolvedPricingCommand extends Command.Service<LoadUnresolvedPricingCommand>()(
  'settings/LoadUnresolvedPricing',
  {
    mode: 'switch',
    args: {
      query: UsageQuery,
      expectedRevision: Schema.String,
      initialRules: Schema.NullOr(Schema.Array(PricingRule)),
    },
    success: PricingMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const rpc = yield* DashboardRpc;
      const saves = yield* PricingSavesService;
      return ({ query, expectedRevision, initialRules }) =>
        Effect.gen(function* () {
          const loadAtomic = Effect.gen(function* () {
            if (saves && !isIdle(saves.state())) return PricingMessage.IgnoredStaleLoad();
            const since = saves ? saves.state().generation : 0;
            const full = yield* rpc.getPricing(query);
            if (saves && !saves.acknowledge(full.info.rules, since)) {
              return PricingMessage.IgnoredStaleLoad();
            }
            return PricingMessage.LoadedPricing({
              catalog: { info: full.info, secretRequired: full.secretRequired },
              unresolved: full.unresolved,
              saveSnapshot: saves ? toSaveSnapshot(saves.state()) : null,
            });
          });

          if (initialRules !== null) {
            const acked = saves ? saves.acknowledge(initialRules, 0) : true;
            if (!acked) return yield* loadAtomic;
          }
          if (saves && !isIdle(saves.state())) return PricingMessage.IgnoredStaleLoad();
          const since = saves ? saves.state().generation : 0;
          const unresolvedRes = yield* rpc.getUnresolvedPricing(query);
          if (saves && (saves.state().generation !== since || !isIdle(saves.state()))) {
            return PricingMessage.IgnoredStaleLoad();
          }
          if (unresolvedRes.revision === expectedRevision) {
            return PricingMessage.LoadedUnresolved({
              unresolved: unresolvedRes.unresolved,
              saveSnapshot: saves ? toSaveSnapshot(saves.state()) : null,
            });
          }
          // Catalog revision diverged from live unresolved revision: fetch one atomic snapshot.
          return yield* loadAtomic;
        }).pipe(Effect.catch((err) => Effect.succeed(PricingMessage.FailedLoad({ message: err.message }))));
    }),
  );
}

const ScrollTargetOptionCommand = Command.make('ScrollTargetOption', { args: { index: Schema.Number } }, ({ index }) =>
  Effect.sync(() => {
    if (typeof document !== 'undefined') {
      document.getElementById(`pricing-catalog-option-${index}`)?.scrollIntoView({ block: 'nearest' });
    }
    return Component.noop;
  }),
);

// Closes the alias combobox only on pointer presses outside `.pricing-target`.
const WatchTargetOutsideClick = Mount.makeStream(
  'PricingTargetOutsideClick',
  { args: { open: Schema.Boolean } },
  (wrapper: HTMLSpanElement, initial, changes) =>
    Stream.callback<void>((queue) =>
      Effect.gen(function* () {
        let open = initial.open;
        const listening = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => listening.abort()));
        document.addEventListener(
          'pointerdown',
          (event) => {
            if (!open) return;
            if (!event.composedPath().includes(wrapper)) {
              Queue.offerUnsafe(queue, undefined);
            }
          },
          { signal: listening.signal },
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            open = next.open;
          }),
        ).pipe(Effect.forkScoped);
      }),
    ),
);

// Flushes valid dirty drafts on any field blur (honoring `[data-discard]`) and on route unmount.
const PricingFormLifecycle = Mount.makeStream(
  'PricingFormLifecycle',
  {
    args: {
      pendingRule: Schema.NullOr(PricingRule),
      adminSecret: Schema.Redacted(Schema.String),
    },
  },
  (form: HTMLFormElement, initial, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const saves = yield* PricingSavesService;
        return Stream.callback<typeof PricingMessage.Type>((queue) =>
          Effect.gen(function* () {
            let latest = initial;
            const listening = new AbortController();
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                listening.abort();
                if (latest.pendingRule !== null) {
                  saves?.submit({ type: 'set', rule: latest.pendingRule }, Redacted.value(latest.adminSecret));
                }
              }),
            );
            form.addEventListener(
              'focusout',
              (event) => {
                // Discard must clear the draft before a blur can submit it.
                if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-discard]')) return;
                Queue.offerUnsafe(queue, PricingMessage.RequestedFlushOnFocusOut());
              },
              { signal: listening.signal },
            );
            yield* Stream.runForEach(changes, (next) =>
              Effect.sync(() => {
                latest = next;
              }),
            ).pipe(Effect.forkScoped);
          }),
        );
      }),
    ),
);

const pricingSavesSubscription = () =>
  Subscription.make(
    'settings/pricing-saves',
    Stream.unwrap(
      Effect.gen(function* () {
        const saves = yield* PricingSavesService;
        if (!saves) return Stream.empty;
        return Stream.callback<typeof PricingMessage.Type>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const unsubscribe = saves.subscribe((state: PricingSavesState, result?: PricingWriteResult) => {
                const failedWriteModel =
                  result &&
                  !result.ok &&
                  result.write.type === 'set' &&
                  state.failures.get(result.write.rule.model)?.write === result.write
                    ? result.write.rule.model
                    : null;
                Queue.offerUnsafe(
                  queue,
                  PricingMessage.ReceivedSavesUpdate({
                    snapshot: toSaveSnapshot(state),
                    resultOk: result ? result.ok : null,
                    resultInfo: result?.ok ? result.info : null,
                    resultWrite: result ? result.write : null,
                    failedWriteModel,
                    settledIdle: Boolean(result && isIdle(state)),
                    initialSync: false,
                  }),
                );
              });
              // Sync current state immediately so a write settling between init and attach is never missed.
              Queue.offerUnsafe(
                queue,
                PricingMessage.ReceivedSavesUpdate({
                  snapshot: toSaveSnapshot(saves.state()),
                  resultOk: null,
                  resultInfo: null,
                  resultWrite: null,
                  failedWriteModel: null,
                  settledIdle: false,
                  initialSync: true,
                }),
              );
              return unsubscribe;
            }),
            (cleanup) => Effect.sync(cleanup),
          ),
        );
      }),
    ),
  );

export const PricingEditorProps = Schema.Struct({
  initialCatalog: Schema.NullOr(PricingCatalogSchema),
  initialCatalogError: Schema.String,
  query: UsageQuery,
});
export type PricingEditorProps = typeof PricingEditorProps.Type;

const PricingEditorModel = Schema.Struct({
  settings: Schema.NullOr(PricingCatalogSchema),
  unknowns: Schema.NullOr(PricingSettings.fields.unresolved),
  saveSnapshot: SaveSnapshotSchema,
  initialError: Schema.String,
  loadError: Schema.String,
  pendingReload: Schema.Boolean,
  awaitingSaves: Schema.Boolean,
  success: Schema.String,
  editing: Schema.Boolean,
  draft: DraftSchema,
  identity: Schema.String,
  dirty: Schema.Boolean,
  autosaveNonce: Schema.Number,
  targetOpen: Schema.Boolean,
  targetHighlight: Schema.Number,
});

const selectModelState = (
  model: typeof PricingEditorModel.Type,
  value: string,
): Partial<typeof PricingEditorModel.Type> => {
  const saveState = fromSaveSnapshot(model.saveSnapshot);
  const saved = model.settings?.info.rules ?? [];
  const rule = intendedRule(saveState, value) ?? saved.find((entry) => entry.model === value);
  return {
    targetOpen: false,
    targetHighlight: 0,
    editing: true,
    success: '',
    identity: value,
    draft: fromRuleToDraft(value, rule),
    dirty: saveState.failures.has(value),
    autosaveNonce: 0,
  };
};

const pendingDraftRule = (model: typeof PricingEditorModel.Type): PricingRule | undefined => {
  const validateAlias = model.settings ? createAliasValidation(model.settings.info) : undefined;
  return model.dirty && validateAlias ? ruleFromDraft(toRuleDraft(model.draft), validateAlias) : undefined;
};

const flushPatch = (rule: PricingRule) => ({
  draft: (d: SerializedDraft) => ({ ...d, model: rule.model }),
  identity: rule.model,
  dirty: false,
  success: '',
  autosaveNonce: 0,
});

const PricingEditorBase = Html.component({
  name: 'PricingEditor',
  props: PricingEditorProps,
  model: PricingEditorModel,
  message: PricingMessage,
  reads: { adminSecret: SharedAdminSecret },
}).make({
  init: ($) => {
    const saves = sharedPricingSaves();
    const state = saves?.state();
    const startingCatalog = state && (state.generation || !isIdle(state)) ? null : $.props.initialCatalog;
    const firstRule = startingCatalog?.info.rules[0];
    const initialModel: typeof PricingEditorModel.Type = {
      settings: startingCatalog,
      unknowns: null,
      saveSnapshot: toSaveSnapshot(state),
      initialError: $.props.initialCatalogError,
      loadError: '',
      pendingReload: false,
      awaitingSaves: Boolean(state && !isIdle(state)),
      success: '',
      editing: Boolean(firstRule),
      draft: fromRuleToDraft(firstRule?.model ?? '', firstRule),
      identity: firstRule?.model ?? '',
      dirty: false,
      autosaveNonce: 0,
      targetOpen: false,
      targetHighlight: 0,
    };
    const step = $.set(initialModel);
    if ($.props.initialCatalogError || (state && !isIdle(state))) {
      return step;
    }
    return startingCatalog
      ? step.run(
          LoadUnresolvedPricingCommand.make({
            query: $.props.query,
            expectedRevision: startingCatalog.info.revision,
            initialRules: [...startingCatalog.info.rules],
          }),
        )
      : step.run(LoadPricingCatalogCommand.make());
  },
  update: {
    UpdatedAdminSecret: ($, { value }) => $.run(SharedAdminSecret.set(value)),
    ClickedSwitchModel: ($, { model }) => {
      const validateAlias = $.model.settings ? createAliasValidation($.model.settings.info) : undefined;
      const draftRule =
        $.model.dirty && validateAlias ? ruleFromDraft(toRuleDraft($.model.draft), validateAlias) : undefined;
      const next = { ...$.model, ...selectModelState($.model, model) };
      if (draftRule) {
        return $.set(next).run(
          SubmitPricingWriteCommand.make({ write: { type: 'set', rule: draftRule }, adminSecret: $.reads.adminSecret }),
        );
      }
      return $.set(next);
    },
    UpdatedModelId: ($, { value }) =>
      $.evolve({
        draft: (d) => ({ ...d, model: value }),
        dirty: true,
        success: '',
        autosaveNonce: 0,
      }),
    CommittedModelId: ($, { value }) => {
      const saveState = fromSaveSnapshot($.model.saveSnapshot);
      if ($.model.draft.kind === 'alias' && !$.model.draft.target && intendedRule(saveState, value)) {
        return $.set({ ...$.model, ...selectModelState($.model, value) });
      }
      return $.model;
    },
    ClickedKind: ($, { kind }) => {
      const nextDraft: SerializedDraft = { ...$.model.draft, kind };
      const validateAlias = $.model.settings ? createAliasValidation($.model.settings.info) : undefined;
      const rule = validateAlias ? ruleFromDraft(toRuleDraft(nextDraft), validateAlias) : undefined;
      if (rule) {
        return $.evolve({
          draft: { ...nextDraft, model: rule.model },
          identity: rule.model,
          dirty: false,
          success: '',
          autosaveNonce: 0,
        }).run(SubmitPricingWriteCommand.make({ write: { type: 'set', rule }, adminSecret: $.reads.adminSecret }));
      }
      return $.evolve({ draft: nextDraft, dirty: true, success: '', autosaveNonce: 0 });
    },
    OpenedTarget: ($) => $.evolve({ targetOpen: true, targetHighlight: 0 }),
    ClosedTarget: ($) => ($.model.targetOpen ? $.evolve({ targetOpen: false }) : $.model),
    UpdatedTarget: ($, { value }) =>
      $.evolve({
        draft: (d) => ({ ...d, target: value }),
        dirty: true,
        success: '',
        autosaveNonce: 0,
        targetOpen: true,
        targetHighlight: 0,
      }),
    HighlightedTarget: ($, { index }) => $.evolve({ targetHighlight: index }),
    NavigatedTarget: ($, { step }) => {
      const info = $.model.settings?.info;
      if (!info) return $.model;
      const validateAlias = createAliasValidation(info);
      const matches = rankCatalogMatches(
        info.models,
        $.model.draft.target,
        8,
        (name) => validateAlias($.model.draft.model, name) === undefined,
      );
      if (!matches.length) return $.model;
      const current = Math.min($.model.targetHighlight, Math.max(matches.length - 1, 0));
      const nextIndex = !$.model.targetOpen
        ? step > 0
          ? 0
          : matches.length - 1
        : (current + step + matches.length) % matches.length;
      return $.evolve({ targetOpen: true, targetHighlight: nextIndex }).run(
        ScrollTargetOptionCommand.make({ index: nextIndex }),
      );
    },
    PickedTarget: ($, { name }) => {
      const saveState = fromSaveSnapshot($.model.saveSnapshot);
      const resetting = pendingWrite(saveState, $.model.draft.model)?.type === 'delete';
      if (resetting || !$.model.targetOpen) return $.model;
      const nextDraft: SerializedDraft = { ...$.model.draft, target: name };
      const validateAlias = $.model.settings ? createAliasValidation($.model.settings.info) : undefined;
      const rule = validateAlias ? ruleFromDraft(toRuleDraft(nextDraft), validateAlias) : undefined;
      const step = $.evolve({
        draft: rule ? { ...nextDraft, model: rule.model } : nextDraft,
        identity: rule ? rule.model : $.model.identity,
        targetOpen: false,
        targetHighlight: 0,
        dirty: !rule,
        success: '',
        autosaveNonce: 0,
      });
      return rule
        ? step.run(SubmitPricingWriteCommand.make({ write: { type: 'set', rule }, adminSecret: $.reads.adminSecret }))
        : step;
    },
    UpdatedNickname: ($, { value }) =>
      $.evolve({
        draft: (d) => ({ ...d, nickname: value }),
        dirty: true,
        success: '',
        autosaveNonce: (n) => n + 1,
      }),
    UpdatedRate: ($, { field, value }) =>
      $.evolve({
        draft: (d) => ({ ...d, rates: { ...d.rates, [field]: value } }),
        dirty: true,
        success: '',
        autosaveNonce: (n) => n + 1,
      }),
    RequestedFlushAutosave: ($) => {
      const rule = pendingDraftRule($.model);
      return rule
        ? $.evolve(flushPatch(rule)).run(
            SubmitPricingWriteCommand.make({ write: { type: 'set', rule }, adminSecret: $.reads.adminSecret }),
          )
        : $.evolve({ autosaveNonce: 0 });
    },
    RequestedFlushOnFocusOut: ($) => {
      const rule = pendingDraftRule($.model);
      return rule
        ? $.evolve(flushPatch(rule)).run(
            SubmitPricingWriteCommand.make({ write: { type: 'set', rule }, adminSecret: $.reads.adminSecret }),
          )
        : $.evolve({ autosaveNonce: 0 });
    },
    FiredAutosaveTimer: ($) => {
      const rule = pendingDraftRule($.model);
      return rule
        ? $.evolve(flushPatch(rule)).run(
            SubmitPricingWriteCommand.make({ write: { type: 'set', rule }, adminSecret: $.reads.adminSecret }),
          )
        : $.evolve({ autosaveNonce: 0 });
    },
    ClickedResetRule: ($) => {
      const saveState = fromSaveSnapshot($.model.saveSnapshot);
      const pending = pendingWrite(saveState, $.model.draft.model);
      const saved = $.model.settings?.info.rules ?? [];
      const hasRule =
        pending?.type === 'delete' ||
        pending?.type === 'set' ||
        saved.some((rule) => rule.model === $.model.draft.model);
      if (!hasRule) {
        const modelId = $.model.draft.model;
        return $.evolve({
          targetOpen: false,
          targetHighlight: 0,
          editing: true,
          success: '',
          identity: modelId,
          draft: fromRuleToDraft(modelId, undefined),
          dirty: false,
          autosaveNonce: 0,
        }).run(DiscardPricingModelCommand.make({ model: modelId }));
      }
      return $.evolve({ dirty: false, autosaveNonce: 0, success: '' }).run(
        SubmitPricingWriteCommand.make({
          write: { type: 'delete', model: $.model.draft.model.trim() },
          adminSecret: $.reads.adminSecret,
        }),
      );
    },
    ClickedRefreshCatalog: ($) =>
      $.evolve({ success: '' }).run(
        SubmitPricingWriteCommand.make({ write: { type: 'refresh' }, adminSecret: $.reads.adminSecret }),
      ),
    ClickedRetryLoad: ($) => {
      const saveState = fromSaveSnapshot($.model.saveSnapshot);
      if (!isIdle(saveState)) {
        return $.evolve({ initialError: '', loadError: '', pendingReload: true });
      }
      const next = $.evolve({ initialError: '', loadError: '', pendingReload: false });
      return $.model.settings === null
        ? next.run(LoadPricingCatalogCommand.make())
        : next.run(
            LoadUnresolvedPricingCommand.make({
              query: $.props.query,
              expectedRevision: $.model.settings.info.revision,
              initialRules: null,
            }),
          );
    },
    ClickedRetryWrite: ($, { write }) => {
      const validateAlias = $.model.settings ? createAliasValidation($.model.settings.info) : undefined;
      const draftRule = validateAlias ? ruleFromDraft(toRuleDraft($.model.draft), validateAlias) : undefined;
      if (write.type === 'set' && write.rule.model === $.model.draft.model && draftRule) {
        return $.evolve({
          draft: (d) => ({ ...d, model: draftRule.model }),
          identity: draftRule.model,
          dirty: false,
          success: '',
          autosaveNonce: 0,
        }).run(
          SubmitPricingWriteCommand.make({ write: { type: 'set', rule: draftRule }, adminSecret: $.reads.adminSecret }),
        );
      }
      return $.evolve({ success: '' }).run(SubmitPricingWriteCommand.make({ write, adminSecret: $.reads.adminSecret }));
    },
    LoadedCatalog: ($, { catalog, saveSnapshot }) => {
      const acceptedSnapshot: SaveSnapshot = saveSnapshot ?? {
        ...$.model.saveSnapshot,
        rules: [...catalog.info.rules],
      };
      const saveState = fromSaveSnapshot(acceptedSnapshot);
      const ruleFor = (rules: readonly PricingRule[] | undefined) =>
        rules?.find((entry) => entry.model === $.model.draft.model);
      const changed = !sameRule(ruleFor($.model.settings?.info.rules), ruleFor(catalog.info.rules));
      let next: typeof PricingEditorModel.Type = {
        ...$.model,
        settings: catalog,
        saveSnapshot: acceptedSnapshot,
        initialError: '',
        loadError: '',
        pendingReload: false,
      };
      if (!next.editing && catalog.info.rules[0]?.model) {
        next = { ...next, ...selectModelState(next, catalog.info.rules[0].model) };
      } else if (next.editing && !next.dirty && changed && !saveState.failures.has(next.draft.model)) {
        next = { ...next, ...selectModelState(next, next.draft.model) };
      }
      return $.set(next).run(
        LoadUnresolvedPricingCommand.make({
          query: $.props.query,
          expectedRevision: catalog.info.revision,
          initialRules: null,
        }),
      );
    },
    LoadedUnresolved: ($, { unresolved, saveSnapshot }) => {
      let next: typeof PricingEditorModel.Type = {
        ...$.model,
        unknowns: unresolved,
        loadError: '',
        pendingReload: false,
        ...(saveSnapshot !== null ? { saveSnapshot } : {}),
      };
      const first = unresolved[0]?.model ?? next.settings?.info.rules[0]?.model;
      if (!next.editing && first) {
        next = { ...next, ...selectModelState(next, first) };
      }
      return $.set(next);
    },
    LoadedPricing: ($, { catalog, unresolved, saveSnapshot }) => {
      const acceptedSnapshot: SaveSnapshot = saveSnapshot ?? {
        ...$.model.saveSnapshot,
        rules: [...catalog.info.rules],
      };
      const saveState = fromSaveSnapshot(acceptedSnapshot);
      const ruleFor = (rules: readonly PricingRule[] | undefined) =>
        rules?.find((entry) => entry.model === $.model.draft.model);
      const changed = !sameRule(ruleFor($.model.settings?.info.rules), ruleFor(catalog.info.rules));
      let next: typeof PricingEditorModel.Type = {
        ...$.model,
        settings: catalog,
        unknowns: unresolved,
        saveSnapshot: acceptedSnapshot,
        initialError: '',
        loadError: '',
        pendingReload: false,
      };
      const first = unresolved[0]?.model ?? catalog.info.rules[0]?.model;
      if (!next.editing && first) {
        next = { ...next, ...selectModelState(next, first) };
      } else if (next.editing && !next.dirty && changed && !saveState.failures.has(next.draft.model)) {
        next = { ...next, ...selectModelState(next, next.draft.model) };
      }
      return $.set(next);
    },
    FailedLoad: ($, { message }) => $.evolve({ loadError: message, pendingReload: false }),
    IgnoredStaleLoad: ($) => $.model,
    ReceivedSavesUpdate: (
      $,
      { snapshot, resultOk, resultInfo, resultWrite, failedWriteModel, settledIdle, initialSync },
    ) => {
      const saveState = fromSaveSnapshot(snapshot);
      let next: typeof PricingEditorModel.Type = { ...$.model, saveSnapshot: snapshot };
      if (resultOk === false && failedWriteModel !== null) {
        if (next.editing && next.draft.model === failedWriteModel) {
          next = { ...next, dirty: true };
        }
      } else if (resultOk === true && resultInfo && resultWrite) {
        if (next.settings) next = { ...next, settings: { ...next.settings, info: resultInfo } };
        if (resultWrite.type === 'refresh') {
          if (!resultInfo.refreshError) next = { ...next, success: 'Catalog updated' };
        } else if ((resultWrite.type === 'set' ? resultWrite.rule.model : resultWrite.model) === next.draft.model) {
          if (resultWrite.type === 'delete' && !pendingWrite(saveState, next.draft.model)) {
            next = { ...next, ...selectModelState(next, next.draft.model) };
          }
          next = { ...next, success: resultWrite.type === 'set' ? 'Saved' : 'Reset to catalog pricing' };
        }
      }
      const needsInitialLoad = initialSync && next.awaitingSaves && isIdle(saveState);
      const shouldReload =
        (settledIdle || needsInitialLoad || (next.pendingReload && isIdle(saveState))) && !next.initialError;
      if (shouldReload) {
        next = { ...next, pendingReload: false, awaitingSaves: false };
        return next.settings === null
          ? $.set(next).run(LoadPricingCatalogCommand.make())
          : $.set(next).run(
              LoadUnresolvedPricingCommand.make({
                query: $.props.query,
                expectedRevision: next.settings.info.revision,
                initialRules: null,
              }),
            );
      }
      return $.set(next);
    },
  },
  subscriptions: ({ model }) => [
    pricingSavesSubscription(),
    model.autosaveNonce > 0 &&
      Subscription.make('pricing/autosave', [model.autosaveNonce], () =>
        Stream.fromEffect(Effect.sleep('600 millis').pipe(Effect.as(PricingMessage.FiredAutosaveTimer()))),
      ),
  ],
  view: (h, model) => {
    const saveState = fromSaveSnapshot(model.saveSnapshot);
    const settings = model.settings;
    const unknowns = model.unknowns;
    const saved = settings?.info.rules ?? [];
    const unresolved = unknowns ?? [];
    const pending = pendingWrite(saveState, model.draft.model);
    const resetting = pending?.type === 'delete';
    const hasRule = resetting || pending?.type === 'set' || saved.some((rule) => rule.model === model.draft.model);
    const refreshing = [saveState.inFlight, ...saveState.queued].some((write) => write?.type === 'refresh');
    const saving = !isIdle(saveState);
    const currentFailure = saveState.failures.get(model.draft.model);
    const refreshFailure = saveState.failures.get(catalogKey);
    const otherFailure = [...saveState.failures].find(([key]) => key !== model.draft.model && key !== catalogKey);

    const loading = h.isRunning(LoadPricingCatalogCommand) || h.isRunning(LoadUnresolvedPricingCommand);
    const error = model.initialError || model.loadError;
    const loadFailed = Boolean(error);
    const retryAction =
      model.editing && currentFailure
        ? PricingMessage.ClickedRetryWrite({ write: currentFailure.write })
        : loadFailed
          ? PricingMessage.ClickedRetryLoad()
          : refreshFailure
            ? PricingMessage.ClickedRetryWrite({ write: refreshFailure.write })
            : otherFailure
              ? PricingMessage.ClickedRetryWrite({ write: otherFailure[1].write })
              : undefined;

    const listed = new Set([...unresolved.map((entry) => entry.model), ...saved.map((rule) => rule.model)]);
    const failedNew = [...saveState.failures.keys()].filter(
      (key): key is string => typeof key === 'string' && !listed.has(key),
    );
    const savingNew = [
      ...new Map(
        [saveState.inFlight, ...saveState.queued].flatMap((write) =>
          write?.type === 'set' && !listed.has(write.rule.model) ? [[write.rule.model, write.rule] as const] : [],
        ),
      ).values(),
    ];
    const currentUnknown = unresolved.find((entry) => entry.model === model.draft.model);
    const modelLocked = model.draft.model === model.identity && (hasRule || Boolean(currentUnknown));
    const validateAlias = settings ? createAliasValidation(settings.info) : undefined;
    const parsedDraft = toRuleDraft(model.draft);
    const pendingRule = model.dirty && validateAlias ? (ruleFromDraft(parsedDraft, validateAlias) ?? null) : null;
    const issue = validateAlias ? draftIssue(parsedDraft, validateAlias) : undefined;
    const touched =
      model.draft.kind === 'alias'
        ? Boolean(model.draft.target.trim())
        : model.draft.kind === 'rates' &&
          (Object.values(parsedDraft.rates).some((rate) => rate != null) || Boolean(model.draft.nickname));
    const catalogMatches = rankCatalogMatches(
      settings?.info.models ?? [],
      model.draft.target,
      8,
      (name) => validateAlias?.(model.draft.model, name) === undefined,
    );
    const highlightedIndex = Math.min(model.targetHighlight, Math.max(catalogMatches.length - 1, 0));

    return h.div.class('pricing-settings').children(
      h.div.class('pricing-catalog-meta').children(
        h.span(settings ? `Catalog updated ${settings.info.updatedAt}` : 'Loading model prices…'),
        h.button
          .class('text-button')
          .attr('type', 'button')
          .disabled(!settings || refreshing)
          .on('click', PricingMessage.ClickedRefreshCatalog())
          .children('Refresh prices'),
      ),
      h.div
        .class('pricing-body')
        .attr('aria-busy', `${loading || resetting || refreshing}`)
        .children(
          h.div.class('pricing-rule-list').children(
            failedNew.length > 0 &&
              h.div.class('pricing-list-label').children('Not saved ', h.span(String(failedNew.length))),
            failedNew.map((m) =>
              h.button
                .key(`failed-${m}`)
                .attr('type', 'button')
                .class('pricing-model-row', model.draft.model === m && 'selected')
                .on('click', PricingMessage.ClickedSwitchModel({ model: m }))
                .children(h.strong(m), h.span('Save failed')),
            ),
            unresolved.length > 0 &&
              h.div.class('pricing-list-label').children('Needs pricing ', h.span(String(unresolved.length))),
            unresolved.map((entry) =>
              h.button
                .key(`unresolved-${entry.model}`)
                .attr('type', 'button')
                .class('pricing-model-row', model.draft.model === entry.model && 'selected')
                .on('click', PricingMessage.ClickedSwitchModel({ model: entry.model }))
                .children(
                  h.strong(entry.model),
                  h.span(
                    saveState.failures.has(entry.model)
                      ? 'Save failed'
                      : `${compact.format(entry.tokens)} tokens · ${entry.reason}`,
                  ),
                ),
            ),
            (saved.length > 0 || savingNew.length > 0) &&
              h.div
                .class('pricing-list-label')
                .children('Saved rules ', h.span(String(saved.length + savingNew.length))),
            saved.map((rule) =>
              h.button
                .key(`saved-${rule.model}`)
                .attr('type', 'button')
                .class('pricing-model-row', model.draft.model === rule.model && 'selected')
                .on('click', PricingMessage.ClickedSwitchModel({ model: rule.model }))
                .children(
                  h.strong(rule.model),
                  h.span(saveState.failures.has(rule.model) ? 'Save failed' : summary(rule)),
                ),
            ),
            savingNew.map((rule) =>
              h.button
                .key(`saving-${rule.model}`)
                .attr('type', 'button')
                .class('pricing-model-row', model.draft.model === rule.model && 'selected')
                .on('click', PricingMessage.ClickedSwitchModel({ model: rule.model }))
                .children(h.strong(rule.model), h.span('Saving…')),
            ),
            unknowns !== null &&
              !failedNew.length &&
              !unresolved.length &&
              !saved.length &&
              !savingNew.length &&
              h.p.class('pricing-list-empty').children('All models have catalog prices.'),
            loading &&
              unknowns === null &&
              h.div.class('pricing-list-loading').children(h.span.class('spinner'), h.span('Loading models')),
            h.button
              .class('text-button pricing-add')
              .attr('type', 'button')
              .disabled(!settings)
              .on('click', PricingMessage.ClickedSwitchModel({ model: '' }))
              .children('Add a rule'),
          ),
          h.form
            .class('pricing-editor')
            .on('submit', PricingMessage.RequestedFlushAutosave())
            .onMount(PricingFormLifecycle({ pendingRule, adminSecret: h.reads.adminSecret }))
            .children(
              model.editing
                ? [
                    h.label.class('pricing-field').children(
                      'Model ID',
                      h.input
                        .attrs({
                          'aria-label': 'Model ID',
                          maxlength: '200',
                          required: '',
                          readonly: modelLocked ? '' : undefined,
                          placeholder: 'ID from your usage logs',
                          autocomplete: 'off',
                        })
                        .disabled(resetting)
                        .value(model.draft.model)
                        .on('input', ({ value }) => PricingMessage.UpdatedModelId({ value }))
                        .on('change', ({ value }) => PricingMessage.CommittedModelId({ value }))
                        .on(
                          'keydown',
                          ({ key }) => (key === 'Enter' ? PricingMessage.RequestedFlushAutosave() : undefined),
                          { preventDefault: true },
                        ),
                    ),
                    currentUnknown !== undefined &&
                      h.p
                        .class('pricing-current-unknown')
                        .children(`${compact.format(currentUnknown.tokens)} tokens are excluded from estimated cost.`),
                    h.div
                      .class('pricing-kind segmented')
                      .attr('aria-label', 'Pricing rule type')
                      .children(
                        (
                          [
                            { value: 'alias', label: 'Model alias' },
                            { value: 'rates', label: 'Custom rates' },
                            { value: 'free', label: 'Free' },
                          ] as const
                        ).map((option) =>
                          h.button
                            .key(option.value)
                            .attr('type', 'button')
                            .class(model.draft.kind === option.value && 'active')
                            .disabled(resetting)
                            .attr('aria-pressed', `${model.draft.kind === option.value}`)
                            .on('click', PricingMessage.ClickedKind({ kind: option.value }))
                            .children(option.label),
                        ),
                      ),
                    ...(model.draft.kind === 'alias'
                      ? [
                          h.div.class('pricing-field').children(
                            h.label.attr('for', 'pricing-target-model').children('Actual model'),
                            h.span
                              .class('pricing-target')
                              .on('focusout', ({ within }) => (!within ? PricingMessage.ClosedTarget() : undefined))
                              .onMount(
                                WatchTargetOutsideClick({ open: model.targetOpen }).pipe(
                                  Mount.map(() => PricingMessage.ClosedTarget()),
                                ),
                              )
                              .children(
                                h.input
                                  .id('pricing-target-model')
                                  .attrs({
                                    role: 'combobox',
                                    'aria-label': 'Actual model',
                                    'aria-autocomplete': 'list',
                                    'aria-expanded': `${model.targetOpen && !resetting && catalogMatches.length > 0}`,
                                    'aria-controls':
                                      model.targetOpen && !resetting && catalogMatches.length > 0
                                        ? 'pricing-catalog'
                                        : undefined,
                                    'aria-activedescendant':
                                      model.targetOpen && !resetting && catalogMatches.length > 0
                                        ? `pricing-catalog-option-${highlightedIndex}`
                                        : undefined,
                                    'aria-invalid': `${Boolean(touched && issue)}`,
                                    'aria-describedby': 'pricing-feedback',
                                    maxlength: '200',
                                    required: '',
                                    placeholder: 'Search catalog models',
                                    autocomplete: 'off',
                                  })
                                  .disabled(resetting)
                                  .value(model.draft.target)
                                  .on('focus', PricingMessage.OpenedTarget())
                                  .on('click', PricingMessage.OpenedTarget())
                                  .on('input', ({ value }) => PricingMessage.UpdatedTarget({ value }))
                                  .on(
                                    'keydown',
                                    ({ key }) => {
                                      if (key === 'ArrowDown') return PricingMessage.NavigatedTarget({ step: 1 });
                                      if (key === 'ArrowUp') return PricingMessage.NavigatedTarget({ step: -1 });
                                      if (key === 'Enter' && model.targetOpen && catalogMatches[highlightedIndex]) {
                                        return PricingMessage.PickedTarget({ name: catalogMatches[highlightedIndex]! });
                                      }
                                      if (key === 'Escape' && model.targetOpen) return PricingMessage.ClosedTarget();
                                      if (key === 'Enter') return PricingMessage.RequestedFlushAutosave();
                                      return undefined;
                                    },
                                    { preventDefault: true },
                                  ),
                                model.targetOpen &&
                                  !resetting &&
                                  catalogMatches.length > 0 &&
                                  h.span
                                    .id('pricing-catalog')
                                    .class('pricing-target-list')
                                    .attrs({ role: 'listbox', 'aria-label': 'Catalog models' })
                                    .children(
                                      catalogMatches.map((name, index) =>
                                        h.button
                                          .key(name)
                                          .id(`pricing-catalog-option-${index}`)
                                          .attrs({
                                            type: 'button',
                                            role: 'option',
                                            tabindex: '-1',
                                            'aria-selected': `${index === highlightedIndex}`,
                                          })
                                          .class('pricing-target-option', index === highlightedIndex && 'highlighted')
                                          .on('pointerenter', PricingMessage.HighlightedTarget({ index }))
                                          .on('mousedown', PricingMessage.PickedTarget({ name }), {
                                            preventDefault: true,
                                          })
                                          .on('click', PricingMessage.PickedTarget({ name }))
                                          .children(name),
                                      ),
                                    ),
                              ),
                          ),
                          h.p
                            .class('pricing-field-help')
                            .children('Uses this model’s rates and combines its usage in the dashboard.'),
                        ]
                      : model.draft.kind === 'rates'
                        ? [
                            h.label.class('pricing-field').children(
                              'Display name ',
                              h.span.class('pricing-optional').children('optional'),
                              h.input
                                .attrs({
                                  'aria-label': 'Display name',
                                  maxlength: '200',
                                  placeholder: 'Name shown in the dashboard',
                                  autocomplete: 'off',
                                })
                                .disabled(resetting)
                                .value(model.draft.nickname)
                                .on('input', ({ value }) => PricingMessage.UpdatedNickname({ value }))
                                .on(
                                  'keydown',
                                  ({ key }) => (key === 'Enter' ? PricingMessage.RequestedFlushAutosave() : undefined),
                                  { preventDefault: true },
                                ),
                            ),
                            h.div.class('pricing-rates-grid').children(
                              (
                                [
                                  ['input', 'Input', 'Input price per million tokens', true, '$/1M'],
                                  ['output', 'Output', 'Output price per million tokens', true, '$/1M'],
                                  ['cacheRead', 'Cache read', 'Cache read price per million tokens', false, 'Unknown'],
                                  [
                                    'cacheWrite',
                                    'Cache write, 5 min',
                                    'Cache write price per million tokens',
                                    false,
                                    'Unknown',
                                  ],
                                  [
                                    'cacheWrite1h',
                                    'Cache write, 1 hour',
                                    'One hour cache write price per million tokens',
                                    false,
                                    'Unknown',
                                  ],
                                ] as const
                              ).map(([field, label, ariaLabel, required, placeholder]) =>
                                h.label
                                  .key(field)
                                  .class('pricing-field')
                                  .children(
                                    label,
                                    h.input
                                      .attrs({
                                        type: 'number',
                                        'aria-label': ariaLabel,
                                        min: '0',
                                        step: 'any',
                                        required: required ? '' : undefined,
                                        placeholder,
                                      })
                                      .disabled(resetting)
                                      .value(model.draft.rates[field])
                                      .on('input', ({ value }) => PricingMessage.UpdatedRate({ field, value }))
                                      .on(
                                        'keydown',
                                        ({ key }) =>
                                          key === 'Enter' ? PricingMessage.RequestedFlushAutosave() : undefined,
                                        { preventDefault: true },
                                      ),
                                  ),
                              ),
                            ),
                            h.p
                              .class('pricing-field-help')
                              .children(
                                'USD per 1M tokens, applied to all service tiers. Blank cache rates remain unknown; 0 means free.',
                              ),
                          ]
                        : [
                            h.p
                              .class('pricing-field-help')
                              .children('All token types for this model will count at $0.'),
                          ]),
                    h.div.class('pricing-editor-actions').children(
                      (hasRule || currentFailure !== undefined) &&
                        h.button
                          .class('text-button')
                          .attrs({
                            type: 'button',
                            'data-discard': !hasRule ? '' : undefined,
                          })
                          .disabled(resetting)
                          .on('click', PricingMessage.ClickedResetRule())
                          .children(hasRule ? 'Reset rule' : 'Discard'),
                    ),
                  ]
                : h.div
                    .class('pricing-editor-empty')
                    .children(
                      Icon(h, 'check', 25),
                      h.span(loading ? 'Reading model prices' : 'Choose a model or add a rule'),
                    ),
            ),
        ),
      h.div
        .id('pricing-feedback')
        .class('pricing-feedback')
        .attr('aria-live', 'polite')
        .children(
          model.editing && currentFailure
            ? h.span.attr('role', 'alert').children(currentFailure.message)
            : error
              ? h.span.attr('role', 'alert').children(error)
              : refreshFailure
                ? h.span.attr('role', 'alert').children(refreshFailure.message)
                : otherFailure
                  ? h.span
                      .attr('role', 'alert')
                      .children(`Could not update ${String(otherFailure[0])}. ${otherFailure[1].message}`)
                  : model.editing && touched && issue
                    ? h.span(issue)
                    : model.success
                      ? h.span.class('pricing-success').children(Icon(h, 'check', 15), model.success)
                      : settings?.info.refreshError
                        ? h.span(settings.info.refreshError)
                        : (loading || saving) &&
                          h.span(
                            resetting
                              ? 'Resetting…'
                              : refreshing
                                ? 'Updating prices…'
                                : saving
                                  ? 'Saving…'
                                  : 'Updating…',
                          ),
          retryAction !== undefined &&
            h.button.class('text-button').attr('type', 'button').on('click', retryAction).children('Retry'),
        ),
      h.div.class('pricing-footer').children(
        settings?.secretRequired
          ? h.input
              .class('pricing-secret')
              .attrs({
                type: 'password',
                'aria-label': 'Pairing secret',
                placeholder: 'Pairing secret',
                autocomplete: 'current-password',
              })
              .value(Redacted.value(h.reads.adminSecret))
              .on('input', ({ value }) => PricingMessage.UpdatedAdminSecret({ value: Redacted.make(value) }))
          : h.span('Changes apply across this dashboard.'),
      ),
    );
  },
});

export const PricingEditor = PricingEditorBase.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadPricingCatalogCommand.layer,
      LoadUnresolvedPricingCommand.layer,
      SubmitPricingWriteCommand.layer,
      DiscardPricingModelCommand.layer,
    ),
  ),
);
export { PricingFormLifecycle, WatchTargetOutsideClick };
