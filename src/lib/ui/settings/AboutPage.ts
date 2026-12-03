import { Command, Component, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Effect, Layer, Option, Schema } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { safeWebUrl } from '#lib/client/session-links';
import { Icon } from '../components/Icon';
import { GetHubInfo, HubInfoTag } from '../queries/usage';

const formatTime = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
};

const AboutMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
});

class RetryHubInfoCommand extends Command.Service<RetryHubInfoCommand>()('settings/RetryHubInfo', {
  invalidates: () => [HubInfoTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

const AboutPageBase = Html.component({
  name: 'AboutPage',
  model: Schema.Null,
  message: AboutMessage,
  queries: {
    about: { query: GetHubInfo, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: {
    ClickedRetry: ($) => $.run(RetryHubInfoCommand.make()),
  },
  view: (h) => {
    const result = h.queries.about;
    const about = Option.getOrUndefined(AsyncResult.value(result));
    const loading = AsyncResult.isInitial(result) || result.waiting;
    const error = AsyncResult.isFailure(result)
      ? result.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load hub details. Try again.'))
          .join('; ') || 'Could not load hub details. Try again.'
      : '';
    const catalogUrl = about ? safeWebUrl(about.pricing.source) : undefined;
    const rows = [
      { label: 'Version', value: about?.version },
      { label: 'Hub machine', value: about && (about.localDeviceName ?? 'None (hosted hub)') },
      { label: 'Devices', value: about && `${about.devices} (${about.activeDevices} active)` },
      { label: 'Pricing catalog updated', value: about?.pricing.updatedAt },
      {
        label: 'Catalog last checked',
        value: about && (about.pricing.checkedAt ? formatTime(about.pricing.checkedAt) : 'Never'),
      },
    ];

    return h.div.children(
      h.h1.class('settings-title').children('About'),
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
                h.button.attr('type', 'button').on('click', AboutMessage.ClickedRetry()).children('Try again'),
              ),
          ),
      h.div
        .class('settings-rows')
        .attr('aria-busy', `${loading}`)
        .children(
          rows.map((row) =>
            h.div
              .key(row.label)
              .class('settings-row')
              .children(
                h.span.class('settings-label').children(row.label),
                h.span
                  .class('settings-value', row.value === undefined && loading && 'skeleton')
                  .children(row.value ?? (loading ? 'Loading value' : '—')),
              ),
          ),
          h.div.class('settings-row').children(
            h.span.class('settings-label').children('Pricing catalog source'),
            catalogUrl
              ? h.a
                  .class('settings-value settings-link')
                  .attrs({ href: catalogUrl, target: '_blank', rel: 'noopener noreferrer' })
                  .children(new URL(catalogUrl).hostname, Icon(h, 'external', 13))
              : h.span
                  .class('settings-value', !about && loading && 'skeleton')
                  .children(about?.pricing.source ?? (loading ? 'Loading source' : '—')),
          ),
        ),
      Boolean(about?.pricing.refreshError) &&
        h.div
          .class('notice-region settings-notice')
          .children(
            h.div.class('notice error-notice').children(Icon(h, 'warning'), h.span(about!.pricing.refreshError!)),
          ),
    );
  },
});

export const AboutPage = AboutPageBase.pipe(
  Component.provide(Layer.mergeAll(GetHubInfo.layer, RetryHubInfoCommand.layer)),
);
