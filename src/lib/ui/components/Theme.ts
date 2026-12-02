import { Command, Component, UiSchema } from '@effect/ui';
import { Html, HtmlSubscription } from '@effect/ui/html';
import { Effect, Schema } from 'effect';
import { applyThemePreference, readSystemDark, SharedTheme, Theme } from '../atoms';
import { Icon } from './Icon';

export { Theme, themes } from '../atoms';

const ApplyThemeCommand = Command.make(
  'ApplyTheme',
  { args: { preference: Theme, persist: Schema.Boolean } },
  ({ preference, persist }) =>
    Effect.sync(() => {
      applyThemePreference(preference, persist);
      return Component.noop;
    }),
);

const MastThemeButtonMessage = UiSchema.TaggedEnum({
  ClickedToggle: {},
  ChangedSystemScheme: { dark: Schema.Boolean },
});

export const MastThemeButton = Html.component({
  name: 'MastThemeButton',
  model: Schema.Null,
  message: MastThemeButtonMessage,
  reads: { theme: SharedTheme },
}).make({
  init: () => null,
  update: {
    ClickedToggle: ($) => {
      const current = $.reads.theme;
      const dark = current === 'dark' || (current === 'system' && readSystemDark());
      const next: Theme = dark ? 'light' : 'dark';
      return $.run(SharedTheme.set(next)).run(ApplyThemeCommand.make({ preference: next, persist: true }));
    },
    ChangedSystemScheme: ($) => $.run(ApplyThemeCommand.make({ preference: $.reads.theme, persist: false })),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery('(prefers-color-scheme: dark)', (dark) =>
      MastThemeButtonMessage.ChangedSystemScheme({ dark }),
    ),
  ],
  view: (h) =>
    h.button
      .attrs({ type: 'button', 'aria-label': 'Switch theme' })
      .on('click', MastThemeButtonMessage.ClickedToggle())
      .children(
        h.span.class('light-icon').children(Icon(h, 'moon', 17)),
        h.span.class('dark-icon').children(Icon(h, 'sun', 17)),
      ),
});

const ThemeToggleMessage = UiSchema.TaggedEnum({
  ClickedChoice: { value: Theme },
  ChangedSystemScheme: { dark: Schema.Boolean },
});

const themeChoices = [
  { value: 'system', label: 'System', icon: 'monitor' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
] as const;

export const ThemeToggle = Html.component({
  name: 'ThemeToggle',
  props: Schema.Struct({ labeled: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Null,
  message: ThemeToggleMessage,
  reads: { theme: SharedTheme },
}).make({
  init: () => null,
  update: {
    ClickedChoice: ($, { value }) =>
      $.run(SharedTheme.set(value)).run(ApplyThemeCommand.make({ preference: value, persist: true })),
    ChangedSystemScheme: ($) => $.run(ApplyThemeCommand.make({ preference: $.reads.theme, persist: false })),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery('(prefers-color-scheme: dark)', (dark) =>
      ThemeToggleMessage.ChangedSystemScheme({ dark }),
    ),
  ],
  view: (h) => {
    const labeled = h.props.labeled === true;
    const current = h.reads.theme;
    return h.div
      .class('theme-toggle segmented', labeled && 'labeled')
      .attr('aria-label', 'Color theme')
      .children(
        themeChoices.map((choice) =>
          h.button
            .key(choice.value)
            .attr('type', 'button')
            .class(current === choice.value && 'active')
            .attrs({
              'aria-label': labeled ? undefined : `${choice.label} theme`,
              'aria-pressed': `${current === choice.value}`,
              title: labeled ? undefined : `${choice.label} theme`,
            })
            .on('click', ThemeToggleMessage.ClickedChoice({ value: choice.value }))
            .children(Icon(h, choice.icon, 16), labeled && h.span(choice.label)),
        ),
      );
  },
});
