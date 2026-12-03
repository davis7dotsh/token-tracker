import { Command, Mount, UiSchema } from '@effect/ui';
import { Html, HtmlCommand } from '@effect/ui/html';
import { Effect, Queue, Schema, Stream } from 'effect';
import { groupNames, groups, type Group } from '#lib/client/usage-workbench';
import { UsageFilters, UsageQuery } from '#lib/shared/domain';
import { Icon } from '../components/Icon';
import { FilterSelectionSchema, GroupSchema, LabelLookupSchema, makeLabeler, type FilterSelection } from './shared';

const batchSize = 40;
const TabSchema = Schema.Literals(['all', ...groups]);
const FallbackFiltersSchema = Schema.Struct({
  devices: Schema.Array(Schema.String),
  models: Schema.Array(Schema.String),
  projects: Schema.Array(Schema.String),
  providers: Schema.Array(Schema.String),
  harnesses: Schema.Array(Schema.String),
});
const ExpandedSchema = Schema.Struct({
  devices: Schema.optionalKey(Schema.Number),
  models: Schema.optionalKey(Schema.Number),
  projects: Schema.optionalKey(Schema.Number),
  providers: Schema.optionalKey(Schema.Number),
  harnesses: Schema.optionalKey(Schema.Number),
});

const SearchRef = Html.ref('ScopeSearch', 'input');

const BackdropClick = Mount.makeStream('ScopeDialogBackdropClick', {}, (dialog: HTMLDialogElement) =>
  Stream.callback<true>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (event: MouseEvent) => {
          if (event.target !== dialog) return;
          const r = dialog.getBoundingClientRect();
          if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) {
            Queue.offerUnsafe(queue, true as const);
          }
        };
        dialog.addEventListener('click', listener);
        return () => dialog.removeEventListener('click', listener);
      }),
      (cleanup) => Effect.sync(cleanup),
    ),
  ),
);

export const ScopeDialogProps = Schema.Struct({
  filters: Schema.NullOr(UsageFilters),
  fallbackFilters: FallbackFiltersSchema,
  loading: Schema.Boolean,
  error: Schema.String,
  query: UsageQuery,
  initialGroup: Schema.NullOr(GroupSchema),
  labels: LabelLookupSchema,
});
export type ScopeDialogProps = typeof ScopeDialogProps.Type;

export const ScopeDialogEvents = UiSchema.TaggedEnum({
  Applied: { filters: FilterSelectionSchema },
  RequestedClose: {},
  RequestedRetry: {},
});

const ScopeDialogMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  ClickedTab: { tab: TabSchema },
  ToggledOption: { group: GroupSchema, value: Schema.String },
  ClickedShowMore: { group: GroupSchema, nextLimit: Schema.Number },
  ClickedClearAll: {},
  ClickedApply: {},
  ClickedClose: {},
  ClickedRetry: {},
});

const ScopeDialogModel = Schema.Struct({
  tab: TabSchema,
  q: Schema.String,
  draft: FilterSelectionSchema,
  expanded: ExpandedSchema,
});

const initialDraftFromQuery = (query: UsageQuery): FilterSelection => ({
  ...(query.devices !== undefined ? { devices: [...query.devices] } : {}),
  ...(query.models !== undefined ? { models: [...query.models] } : {}),
  ...(query.projects !== undefined ? { projects: [...query.projects] } : {}),
  ...(query.providers !== undefined ? { providers: [...query.providers] } : {}),
  ...(query.harnesses !== undefined ? { harnesses: [...query.harnesses] } : {}),
});

const toggleDraftValue = (draft: FilterSelection, g: Group, v: string): FilterSelection => {
  const old = draft[g] ?? [];
  const next = old.includes(v) ? old.filter((x) => x !== v) : [...old, v];
  const copy = { ...draft };
  if (next.length) copy[g] = next;
  else delete copy[g];
  return copy;
};

export const ScopeDialog = Html.component({
  name: 'ScopeDialog',
  props: ScopeDialogProps,
  model: ScopeDialogModel,
  message: ScopeDialogMessage,
  events: ScopeDialogEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      tab: $.props.initialGroup ?? 'all',
      q: '',
      draft: initialDraftFromQuery($.props.query),
      expanded: {},
    }).run(HtmlCommand.focus(SearchRef, () => ScopeDialogMessage.ClickedClose()).pipe(Command.asNoop)),
  update: {
    UpdatedSearch: ($, { value }) => $.evolve({ q: value, expanded: {} }),
    ClickedTab: ($, { tab }) => $.evolve({ tab, expanded: {} }),
    ToggledOption: ($, { group, value }) => $.evolve({ draft: (d) => toggleDraftValue(d, group, value) }),
    ClickedShowMore: ($, { group, nextLimit }) => $.evolve({ expanded: (exp) => ({ ...exp, [group]: nextLimit }) }),
    ClickedClearAll: ($) => $.evolve({ draft: {} }),
    ClickedApply: ($) => $.emit(ScopeDialogEvents.Applied({ filters: $.model.draft })),
    ClickedClose: ($) => $.emit(ScopeDialogEvents.RequestedClose()),
    ClickedRetry: ($) => $.emit(ScopeDialogEvents.RequestedRetry()),
  },
  view: (h, model) => {
    const { filters, fallbackFilters, loading, error, labels } = h.props;
    const label = makeLabeler(labels);
    const needle = model.q.trim().toLowerCase();
    const options = groups.map((group) => {
      const names = new Set(filters ? filters[group] : fallbackFilters[group]);
      const option = (value: string) => {
        const text = label(group, value);
        return { value, text, search: `${value} ${text}`.toLowerCase() };
      };
      return { group, names, rows: [...names].map(option), option };
    });
    const matches = options
      .filter(({ group }) => model.tab === 'all' || model.tab === group)
      .map(({ group, names, rows, option }) => {
        const extras = (model.draft[group] ?? []).filter((value) => !names.has(value)).map(option);
        const all = extras.length ? [...rows, ...extras] : rows;
        return { group, rows: needle ? all.filter((row) => row.search.includes(needle)) : all };
      });
    const count = groups.reduce((n, g) => n + (model.draft[g]?.length ?? 0), 0);

    return h.dialog
      .class('wb-dialog')
      .modal(true)
      .attr('aria-labelledby', 'scope-title')
      .on('cancel', ScopeDialogMessage.ClickedClose())
      .onMount(BackdropClick().pipe(Mount.map(() => ScopeDialogMessage.ClickedClose())))
      .children(
        h.div.class('wb-section-head').children(
          h.h2.id('scope-title').children('Filter usage'),
          h.button
            .class('wb-icon')
            .attrs({ type: 'button', 'aria-label': 'Close' })
            .on('click', ScopeDialogMessage.ClickedClose())
            .children(Icon(h, 'close', 16)),
        ),
        h.input
          .ref(SearchRef)
          .class('wb-search')
          .attrs({
            placeholder: 'Search models, projects, devices…',
            'aria-label': 'Search filters',
          })
          .value(model.q)
          .on('input', ({ value }) => ScopeDialogMessage.UpdatedSearch({ value })),
        h.div.class('wb-tabs filter-tabs').children(
          (['all', ...groups] as const).map((g) =>
            h.button
              .key(g)
              .attrs({ type: 'button', 'aria-pressed': `${model.tab === g}` })
              .on('click', ScopeDialogMessage.ClickedTab({ tab: g }))
              .children(g === 'all' ? 'All' : groupNames[g]),
          ),
        ),
        count > 0 &&
          h.div.class('draft-chips').children(
            groups.flatMap((g) =>
              (model.draft[g] ?? []).map((v) =>
                h.button
                  .key(`${g}:${v}`)
                  .attrs({ type: 'button', title: `Remove ${label(g, v)}` })
                  .on('click', ScopeDialogMessage.ToggledOption({ group: g, value: v }))
                  .children(`${label(g, v)} ×`),
              ),
            ),
          ),
        h.div.class('wb-results').children(
          matches.flatMap(({ group: g, rows }) => {
            if (!rows.length) return [];
            const limit = model.expanded[g] ?? batchSize;
            return [
              h.div.key(`label-${g}`).class('group-label').children(groupNames[g]),
              ...rows.slice(0, limit).map(({ value, text }) =>
                h.label
                  .key(`opt-${g}-${value}`)
                  .class('wb-facet-row')
                  .children(
                    h.input
                      .attr('type', 'checkbox')
                      .checked(model.draft[g]?.includes(value) ?? false)
                      .on('change', ScopeDialogMessage.ToggledOption({ group: g, value })),
                    h.span(text),
                  ),
              ),
              ...(rows.length > limit
                ? [
                    h.button
                      .key(`more-${g}`)
                      .class('wb-link more-options')
                      .attrs({ type: 'button', 'aria-label': `Show more ${g}` })
                      .on('click', ScopeDialogMessage.ClickedShowMore({ group: g, nextLimit: limit + batchSize }))
                      .children(`Show ${Math.min(batchSize, rows.length - limit)} more · ${rows.length - limit} left`),
                  ]
                : []),
            ];
          }),
          h.span.class('no-results').children('No matching values.'),
        ),
        h.div
          .class('wb-dialog-foot')
          .children(
            h.button
              .class('wb-link')
              .attr('type', 'button')
              .on('click', ScopeDialogMessage.ClickedClearAll())
              .children('Clear all'),
            h.span.children(
              error && !filters
                ? [
                    error,
                    ' ',
                    h.button
                      .class('wb-link')
                      .attr('type', 'button')
                      .on('click', ScopeDialogMessage.ClickedRetry())
                      .children('Retry'),
                  ]
                : loading && !filters
                  ? 'Loading options…'
                  : `${count} selected`,
            ),
            h.button
              .class('wb-primary')
              .attr('type', 'button')
              .on('click', ScopeDialogMessage.ClickedApply())
              .children('Apply filters'),
          ),
      );
  },
});
