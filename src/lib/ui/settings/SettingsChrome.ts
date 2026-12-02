import { Html } from '@effect/ui/html';
import { Schema } from 'effect';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/Theme';

export const settingsSections = [
  { href: '/settings', label: 'General' },
  { href: '/settings/pricing', label: 'Pricing' },
  { href: '/settings/devices', label: 'Devices' },
  { href: '/settings/data', label: 'Data' },
  { href: '/settings/about', label: 'About' },
] as const;

export const SettingsTopbar = Html.component({
  name: 'SettingsTopbar',
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.header.class('topbar').children(
      h.a
        .class('wordmark')
        .attr('href', '/')
        .children(
          h.svg
            .class('brand-mark')
            .attrs({ viewBox: '0 0 32 32', fill: 'currentColor', 'aria-hidden': 'true' })
            .children(
              h.rect.attrs({ x: '5', y: '18', width: '5', height: '9', rx: '1.5' }),
              h.rect.attrs({ x: '13.5', y: '11', width: '5', height: '16', rx: '1.5' }),
              h.rect.attrs({ x: '22', y: '5', width: '5', height: '22', rx: '1.5' }),
            ),
          'Token tracker',
          h.span.class('brand-dot').children('.'),
        ),
      h.div
        .class('topbar-right')
        .children(
          h.a
            .class('icon-button active')
            .attrs({ href: '/settings', 'aria-label': 'Settings', 'aria-current': 'page', title: 'Settings' })
            .children(Icon(h, 'settings')),
          ThemeToggle(h, {}),
        ),
    ),
});

export const SettingsNav = Html.component({
  name: 'SettingsNav',
  props: Schema.Struct({ currentPath: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.nav
      .class('settings-nav')
      .attr('aria-label', 'Settings')
      .children(
        settingsSections.map((section) =>
          h.a
            .key(section.href)
            .attrs({
              href: section.href,
              'aria-current': h.props.currentPath === section.href ? 'page' : undefined,
            })
            .children(section.label),
        ),
      ),
});
