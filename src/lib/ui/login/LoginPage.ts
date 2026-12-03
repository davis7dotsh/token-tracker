import { deserialize } from '$app/forms';
import { goto } from '$app/navigation';
import { Command, Component, UiSchema } from '@effect/ui';
import { Html } from '@effect/ui/html';
import { Effect, Redacted, Schema } from 'effect';
import './login.css';

const LoginMessage = UiSchema.TaggedEnum({
  UpdatedPasscode: { value: Schema.Redacted(Schema.String) },
  SubmittedForm: {},
  FailedSignIn: { message: Schema.String },
});

const readActionMessage = (data: Record<string, unknown> | undefined): string | undefined =>
  typeof data?.message === 'string' && data.message ? data.message : undefined;

const SubmitLoginCommand = Command.make(
  'SubmitLogin',
  { args: { passcode: Schema.Redacted(Schema.String) } },
  ({ passcode }) =>
    Effect.tryPromise({
      try: async (signal) => {
        const body = new FormData();
        body.set('passcode', Redacted.value(passcode));
        const response = await fetch(window.location.href, {
          method: 'POST',
          body,
          headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
          credentials: 'same-origin',
          signal,
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          const result = deserialize<Record<string, unknown>, Record<string, unknown>>(await response.text());
          if (result.type === 'redirect') {
            await goto(result.location, { refreshAll: true });
            return Component.noop;
          }
          if (result.type === 'failure') {
            return LoginMessage.FailedSignIn({ message: readActionMessage(result.data) ?? 'Incorrect passcode.' });
          }
          if (result.type === 'success') {
            await goto('/', { refreshAll: true });
            return Component.noop;
          }
          return LoginMessage.FailedSignIn({ message: 'Could not sign in. Try again.' });
        }
        if (response.redirected) {
          window.location.assign(response.url);
          return Component.noop;
        }
        return LoginMessage.FailedSignIn({ message: 'Could not sign in. Try again.' });
      },
      catch: () => new Error('Could not sign in. Try again.'),
    }).pipe(Effect.catch((e) => Effect.succeed(LoginMessage.FailedSignIn({ message: e.message })))),
);

export const LoginPage = Html.component({
  name: 'LoginPage',
  props: Schema.Struct({
    initialMessage: Schema.String,
    initialPasscode: Schema.optionalKey(Schema.Redacted(Schema.String)),
  }),
  model: Schema.Struct({
    passcode: Schema.Redacted(Schema.String),
    message: Schema.String,
  }),
  message: LoginMessage,
}).make({
  init: ({ props }) => ({
    passcode: props.initialPasscode ?? Redacted.make(''),
    message: props.initialMessage,
  }),
  update: {
    UpdatedPasscode: ($, { value }) => $.evolve({ passcode: value }),
    SubmittedForm: ($) => $.evolve({ message: '' }).run(SubmitLoginCommand.make({ passcode: $.model.passcode })),
    FailedSignIn: ($, { message }) => $.evolve({ message }),
  },
  view: (h, model) => {
    const submitting = h.isRunning(SubmitLoginCommand);
    return h.main.class('login').children(
      h.form
        .attr('method', 'POST')
        .on('submit', LoginMessage.SubmittedForm())
        .children(
          h.h1.children('Token tracker', h.span('.')),
          h.label.attr('for', 'passcode').children('Passcode'),
          h.input
            .id('passcode')
            .attrs({
              name: 'passcode',
              type: 'password',
              autocomplete: 'current-password',
              required: '',
              maxlength: '1024',
            })
            .value(Redacted.value(model.passcode))
            .on('input', ({ value }) => LoginMessage.UpdatedPasscode({ value: Redacted.make(value) })),
          h.p.class('message').attr('role', 'status').children(model.message),
          h.button
            .attr('type', 'submit')
            .disabled(submitting)
            .children(submitting ? 'Signing in…' : 'Sign in'),
        ),
    );
  },
});
