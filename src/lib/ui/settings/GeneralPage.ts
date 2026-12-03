import { Command, Component, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Effect, Schema } from 'effect';
import {
  dashboardRanges,
  readDefaultRange,
  readHiddenProjects,
  saveDefaultRange,
  saveHiddenProjects,
} from '#lib/client/dashboard-url';
import { ThemeToggle } from '../components/Theme';

const RangeSchema = Schema.Literals(['today', '7d', '30d', '90d', '6m']);

const SaveDefaultRangeCommand = Command.make('SaveDefaultRange', { args: { value: RangeSchema } }, ({ value }) =>
  Effect.sync(() => {
    saveDefaultRange(value);
    return Component.noop;
  }),
);

const ClearHiddenProjectsCommand = Command.make('ClearHiddenProjects', {}, () =>
  Effect.sync(() => {
    saveHiddenProjects([]);
    return Component.noop;
  }),
);

const GeneralMessage = UiSchema.TaggedEnum({
  ClickedRange: { value: RangeSchema },
  ClickedUnhideAll: {},
});

const GeneralModel = Schema.Struct({
  range: RangeSchema,
  hiddenCount: Schema.Number,
});

export const GeneralPage = Html.component({
  name: 'GeneralPage',
  props: Schema.Struct({ passcodeEnabled: Schema.Boolean }),
  model: GeneralModel,
  message: GeneralMessage,
}).make({
  init: () => ({
    range: readDefaultRange(),
    hiddenCount: readHiddenProjects().length,
  }),
  update: {
    ClickedRange: ($, { value }) => $.evolve({ range: value }).run(SaveDefaultRangeCommand.make({ value })),
    ClickedUnhideAll: ($) => $.evolve({ hiddenCount: 0 }).run(ClearHiddenProjectsCommand.make()),
  },
  view: (h, model) =>
    h.div.children(
      h.h1.class('settings-title').children('General'),
      h.div.class('settings-rows').children(
        h.div
          .class('settings-row')
          .children(h.span.class('settings-label').children('Theme'), ThemeToggle(h, { props: { labeled: true } })),
        h.div.class('settings-row').children(
          h.span.id('default-range-label').class('settings-label').children('Default date range'),
          h.div
            .class('segmented')
            .attrs({ role: 'group', 'aria-labelledby': 'default-range-label' })
            .children(
              dashboardRanges.map((option) =>
                h.button
                  .key(option.value)
                  .attr('type', 'button')
                  .class(model.range === option.value && 'active')
                  .attr('aria-pressed', `${model.range === option.value}`)
                  .on('click', GeneralMessage.ClickedRange({ value: option.value }))
                  .children(option.label),
              ),
            ),
        ),
        model.hiddenCount > 0 &&
          h.div
            .class('settings-row')
            .children(
              h.span.class('settings-label').children(`Hidden projects · ${model.hiddenCount}`),
              h.button
                .class('button')
                .attr('type', 'button')
                .on('click', GeneralMessage.ClickedUnhideAll())
                .children('Unhide all'),
            ),
        h.props.passcodeEnabled &&
          h.div
            .class('settings-row')
            .children(
              h.span.class('settings-label').children('Dashboard session'),
              h.form
                .attrs({ method: 'POST', action: '/logout' })
                .children(h.button.class('button').attr('type', 'submit').children('Sign out')),
            ),
      ),
    ),
});
