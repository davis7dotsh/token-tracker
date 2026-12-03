import { Command, Component, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Effect, Layer, Option, Redacted, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { categoryNames, seriesColor } from '#lib/client/visuals';
import { Icon } from '../components/Icon';
import { GetUsageInfo, UsageInfoTag } from '../queries/usage';
import './data.css';

const integer = new Intl.NumberFormat('en-US');

const DataMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ToggledCursorDetails: { open: Schema.Boolean },
  UpdatedCursorKey: { value: Schema.Redacted(Schema.String) },
  SubmittedCursorKey: {},
  CompletedCursorKey: { saved: Schema.Boolean, message: Schema.String },
});

const readActionMessage = (data: Record<string, unknown> | undefined): string | undefined =>
  typeof data?.message === 'string' && data.message ? data.message : undefined;

const SaveCursorKeyCommand = Command.make(
  'SaveCursorKey',
  { args: { key: Schema.Redacted(Schema.String) } },
  ({ key }) =>
    Effect.tryPromise({
      try: async (signal) => {
        const body = new FormData();
        body.set('key', Redacted.value(key));
        const response = await fetch('?/cursorKey', {
          method: 'POST',
          body,
          headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
          credentials: 'same-origin',
          signal,
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json')) {
          return DataMessage.CompletedCursorKey({ saved: false, message: 'Could not verify key. Try again.' });
        }
        const { deserialize } = await import('$app/forms');
        const result = deserialize<Record<string, unknown>, Record<string, unknown>>(await response.text());
        if (result.type === 'success') {
          return DataMessage.CompletedCursorKey({
            saved: true,
            message: readActionMessage(result.data) ?? 'Key verified and saved.',
          });
        }
        if (result.type === 'failure') {
          return DataMessage.CompletedCursorKey({
            saved: false,
            message: readActionMessage(result.data) ?? 'Could not verify key.',
          });
        }
        if (result.type === 'redirect') {
          const { goto } = await import('$app/navigation');
          await goto(result.location, { refreshAll: true });
          return Component.noop;
        }
        return DataMessage.CompletedCursorKey({ saved: false, message: 'Could not verify key. Try again.' });
      },
      catch: (cause) => cause,
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(DataMessage.CompletedCursorKey({ saved: false, message: 'Could not verify key. Try again.' })),
      ),
    ),
);

class RetryUsageInfoCommand extends Command.Service<RetryUsageInfoCommand>()('settings/RetryUsageInfo', {
  invalidates: () => [UsageInfoTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

const DataPageBase = Html.component({
  name: 'DataPage',
  props: Schema.Struct({
    cursorKeySaved: Schema.NullOr(Schema.Boolean),
    initialMessage: Schema.String,
    initialCursorKey: Schema.optionalKey(Schema.Redacted(Schema.String)),
  }),
  model: Schema.Struct({
    timezone: Schema.String,
    cursorOpen: Schema.Boolean,
    cursorKey: Schema.Redacted(Schema.String),
    cursorKeySavedOverride: Schema.NullOr(Schema.Boolean),
    formMessage: Schema.String,
  }),
  message: DataMessage,
  queries: {
    usageInfo: {
      query: GetUsageInfo,
      args: ({ model }) => ({ timezone: model.timezone }),
    },
  },
}).make({
  init: ({ props }) => ({
    timezone: typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC',
    cursorOpen: props.cursorKeySaved !== null,
    cursorKey: props.initialCursorKey ?? Redacted.make(''),
    cursorKeySavedOverride: null,
    formMessage: props.initialMessage,
  }),
  update: {
    ClickedRetry: ($) => $.run(RetryUsageInfoCommand.make()),
    ToggledCursorDetails: ($, { open }) => $.evolve({ cursorOpen: open }),
    UpdatedCursorKey: ($, { value }) => $.evolve({ cursorKey: value }),
    SubmittedCursorKey: ($) => {
      const raw = Redacted.value($.model.cursorKey).trim();
      if (!raw) return $.evolve({ formMessage: 'Enter a Cursor API key.' });
      return $.evolve({ formMessage: '' }).run(SaveCursorKeyCommand.make({ key: $.model.cursorKey }));
    },
    CompletedCursorKey: ($, { saved, message }) =>
      $.evolve({
        formMessage: message,
        ...(saved ? { cursorKeySavedOverride: true, cursorKey: Redacted.make('') } : {}),
      }),
  },
  view: (h, model) => {
    const result = h.queries.usageInfo;
    const data = Option.getOrUndefined(AsyncResult.value(result));
    const loading = AsyncResult.isInitial(result) || result.waiting;
    const error = AsyncResult.isFailure(result)
      ? result.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load data sources. Try again.'))
          .join('; ') || 'Could not load data sources. Try again.'
      : '';
    const cursorKeySaved =
      model.cursorKeySavedOverride !== null ? model.cursorKeySavedOverride : h.props.cursorKeySaved;
    const savingKey = h.isRunning(SaveCursorKeyCommand);

    return h.div.class('data-page').children(
      h.h1.class('settings-title').children('Data'),
      Boolean(error) &&
        h.div
          .class('notice-region')
          .children(
            h.div
              .class('notice error-notice')
              .attr('role', 'alert')
              .children(
                Icon(h, 'warning'),
                h.span(error),
                h.button.attr('type', 'button').on('click', DataMessage.ClickedRetry()).children('Try again'),
              ),
          ),
      h.div
        .class('settings-rows')
        .attr('aria-busy', `${loading}`)
        .children(
          h.div
            .class('settings-row')
            .children(
              h.span.class('settings-label').children('Machine'),
              h.span
                .class('settings-value', !data && loading && 'skeleton')
                .children(data?.machine ?? 'Loading machine'),
            ),
        ),
      h.details
        .id('cursor')
        .class('cursor-setup')
        .open(model.cursorOpen)
        .on('toggle', ({ open }) => DataMessage.ToggledCursorDetails({ open }))
        .children(
          h.summary('Cursor usage'),
          cursorKeySaved !== null &&
            h.form
              .attrs({ method: 'POST', action: '?/cursorKey' })
              .on('submit', DataMessage.SubmittedCursorKey())
              .children(
                h.label.attr('for', 'cursor-key').children(`Cursor API key${cursorKeySaved ? ' · Saved' : ''}`),
                h.input
                  .id('cursor-key')
                  .attrs({
                    name: 'key',
                    type: 'password',
                    autocomplete: 'new-password',
                    maxlength: '4096',
                    required: '',
                    placeholder: cursorKeySaved ? 'Enter a replacement key' : 'Enter a key with agent read access',
                  })
                  .value(Redacted.value(model.cursorKey))
                  .on('input', ({ value }) => DataMessage.UpdatedCursorKey({ value: Redacted.make(value) })),
                h.button
                  .class('button')
                  .attr('type', 'submit')
                  .disabled(savingKey)
                  .children(savingKey ? 'Verifying…' : 'Save key'),
                h.span.attr('role', 'status').children(model.formMessage),
              ),
          h.p.children(
            'For account usage, export a personal unified usage CSV and run ',
            h.code('token-tracker cursor import report.csv'),
            ' on one tracker machine. Import newer exports there to update totals. Overlapping billing items count once.',
          ),
          h.p.children(
            'For per-agent history instead, create a user key on ',
            h.a
              .attrs({
                href: 'https://cursor.com/dashboard/api',
                target: '_blank',
                rel: 'noopener noreferrer',
              })
              .children('Cursor’s API keys page'),
            ', then run ',
            h.code('token-tracker cursor connect'),
            '. Refresh with ',
            h.code('token-tracker cursor sync'),
            ' or add ',
            h.code('--watch'),
            '. Agent counters can miss account usage. Switching sources preserves both histories but displays only the active one.',
          ),
        ),
      h.div
        .class('sources-list')
        .attr('aria-busy', `${loading}`)
        .children(
          data
            ? data.sources.length
              ? data.sources.map((source) =>
                  h.div
                    .key(`${source.harness}:${source.path}`)
                    .class('source-row')
                    .children(
                      h.div.children(
                        h.strong.children(
                          h.i
                            .class('category-swatch')
                            .style({ background: seriesColor(source.harness, 'harnesses') })
                            .attr('aria-hidden', 'true'),
                          ` ${Object.hasOwn(categoryNames, source.harness) ? categoryNames[source.harness]! : source.harness}`,
                        ),
                        h.span.class('source-status', source.status).children(source.status),
                      ),
                      h.code(source.path),
                      h.span.children(
                        ...(source.harness === 'cursor' && source.syncedAt
                          ? [
                              `${source.cursorSource === 'billing' ? 'Billing CSV' : 'Cloud Agents API'} · Last imported `,
                              h.time
                                .attr('datetime', source.syncedAt)
                                .children(new Date(source.syncedAt).toLocaleString()),
                              ` · ${integer.format(source.events)} usage records`,
                            ]
                          : [
                              `${source.files} ${source.files === 1 ? 'file' : 'files'} · ${integer.format(source.events)} usage records`,
                            ]),
                      ),
                      Boolean(source.error) && h.p(source.error!),
                    ),
                )
              : h.p.class('settings-empty').children('No data sources reported')
            : loading &&
                [0, 1, 2].map((placeholder) =>
                  h.div
                    .key(String(placeholder))
                    .class('source-row')
                    .attr('aria-hidden', 'true')
                    .children(
                      h.div.children(h.strong.class('skeleton').children('Harness name')),
                      h.code.class('skeleton').children('~/.local/share/harness/sessions'),
                      h.span.class('skeleton').children('0 files · 0 usage records'),
                    ),
                ),
        ),
      data &&
        h.div.class('pricing-note').children(
          h.strong('Estimated API-equivalent cost'),
          h.p(
            `${data.pricing.method}. Pricing updated ${data.pricing.updatedAt}. These estimates are separate from your subscription bill.`,
          ),
          data.warnings.map((warning) => h.p.key(warning).children(warning)),
        ),
    );
  },
});

export const DataPage = DataPageBase.pipe(
  Component.provide(Layer.mergeAll(GetUsageInfo.layer, RetryUsageInfoCommand.layer)),
);
