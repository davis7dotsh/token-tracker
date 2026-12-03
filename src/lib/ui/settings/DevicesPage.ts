import { Command, Component, Subscription, UiSchema } from '@effect/ui';
import { Html, HtmlCommand } from '@effect/ui/html';
import { Effect, Layer, Option, Queue, Redacted, Schema, Stream } from 'effect';
import { AsyncResult } from 'effect/reactivity';
import { sharedDeviceChanges, type DeviceChange, type DeviceChangeResult } from '#lib/client/device-changes';
import { relativeTime } from '#lib/client/format';
import { Device } from '#lib/shared/domain';
import { SharedAdminSecret } from '../atoms';
import { Icon } from '../components/Icon';
import { AdminAccessTag, DevicesTag, GetAdminAccess, GetDevices } from '../queries/usage';
import './devices.css';

const integer = new Intl.NumberFormat('en-US');
const RenameInputRef = Html.ref('RenameDeviceInput', 'input');

const succeededMessage = {
  rename: (device: Device) => `Renamed to ${device.name}`,
  revoke: (device: Device) => `Revoked ${device.name}`,
  restore: (device: Device) => `Restored ${device.name}. Connect it again with the command below to resume syncing.`,
} as const;

const missedAction = (change: DeviceChange) =>
  change.action === 'rename'
    ? `Could not rename ${change.device.name} to ${change.name}`
    : `Could not ${change.action} ${change.device.name}`;

const DeviceChangeAction = Schema.Literals(['rename', 'revoke', 'restore']);

const FeedbackSchema = Schema.Struct({
  message: Schema.String,
  failed: Schema.Boolean,
});

const DevicesMessage = UiSchema.TaggedEnum({
  UpdatedAdminSecret: { value: Schema.Redacted(Schema.String) },
  ClickedRetry: {},
  ClickedStartRename: { device: Device },
  UpdatedDraft: { value: Schema.String },
  CommittedRename: { device: Device },
  ClickedCancel: {},
  ClickedStartRevoke: { deviceId: Schema.String },
  ClickedDeviceAction: { device: Device, action: DeviceChangeAction },
  SyncedDevices: {},
  ReceivedDeviceChanges: {
    busyId: Schema.String,
    ok: Schema.NullOr(Schema.Boolean),
    updatedDevice: Schema.NullOr(Device),
    feedbackMessage: Schema.NullOr(Schema.String),
  },
});

const SubmitDeviceChangeCommand = Command.make(
  'SubmitDeviceChange',
  {
    args: {
      device: Device,
      action: DeviceChangeAction,
      name: Schema.String,
      adminSecret: Schema.Redacted(Schema.String),
    },
  },
  ({ device, action, name, adminSecret }) =>
    Effect.sync(() => {
      const changes = sharedDeviceChanges();
      if (!changes) return Component.noop;
      changes.submit(action === 'rename' ? { action, device, name } : { action, device }, Redacted.value(adminSecret));
      return Component.noop;
    }),
);

class RefreshDevicesCommand extends Command.Service<RefreshDevicesCommand>()('settings/RefreshDevices', {
  invalidates: () => [DevicesTag, AdminAccessTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

class RefreshDeviceListCommand extends Command.Service<RefreshDeviceListCommand>()('settings/RefreshDeviceList', {
  invalidates: () => [DevicesTag],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

const deviceChangesSubscription = () =>
  Subscription.make(
    'settings/device-changes',
    Stream.callback<typeof DevicesMessage.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const changes = sharedDeviceChanges();
          if (!changes) return () => {};
          const unsubscribe = changes.subscribe((state, result?: DeviceChangeResult) => {
            Queue.offerUnsafe(
              queue,
              DevicesMessage.ReceivedDeviceChanges({
                busyId: state.inFlight?.device.id ?? '',
                ok: result ? result.ok : null,
                updatedDevice: result?.ok ? result.device : null,
                feedbackMessage: result
                  ? result.ok
                    ? succeededMessage[result.change.action](result.device)
                    : result.message
                  : null,
              }),
            );
          });
          const currentBusy = changes.state().inFlight?.device.id ?? '';
          const missed = changes.takeUnseen();
          Queue.offerUnsafe(
            queue,
            DevicesMessage.ReceivedDeviceChanges({
              busyId: currentBusy,
              ok: missed?.ok === false ? false : null,
              updatedDevice: null,
              feedbackMessage: missed?.ok === false ? `${missedAction(missed.change)}. ${missed.message}` : null,
            }),
          );
          return unsubscribe;
        }),
        (cleanup) => Effect.sync(cleanup),
      ),
    ),
  );

const DevicesModel = Schema.Struct({
  editing: Schema.String,
  draft: Schema.String,
  confirming: Schema.String,
  busy: Schema.String,
  feedback: Schema.NullOr(FeedbackSchema),
  patchedDevices: Schema.Record(Schema.String, Device),
});

const DevicesPageBase = Html.component({
  name: 'DevicesPage',
  props: Schema.Struct({ origin: Schema.String }),
  model: DevicesModel,
  message: DevicesMessage,
  reads: { adminSecret: SharedAdminSecret },
  queries: {
    devices: {
      query: GetDevices,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting ? DevicesMessage.SyncedDevices() : undefined,
    },
    access: { query: GetAdminAccess, args: () => ({}) },
  },
}).make({
  init: () => ({
    editing: '',
    draft: '',
    confirming: '',
    busy: sharedDeviceChanges()?.state().inFlight?.device.id ?? '',
    feedback: null,
    patchedDevices: {},
  }),
  update: {
    UpdatedAdminSecret: ($, { value }) => $.run(SharedAdminSecret.set(value)),
    ClickedRetry: ($) => $.run(RefreshDevicesCommand.make()),
    ClickedStartRename: ($, { device }) =>
      $.evolve({ editing: device.id, confirming: '', draft: device.name, feedback: null })
        .run(HtmlCommand.focus(RenameInputRef, () => DevicesMessage.ClickedCancel()).pipe(Command.asNoop))
        .run(HtmlCommand.select(RenameInputRef, () => DevicesMessage.ClickedCancel()).pipe(Command.asNoop)),
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    CommittedRename: ($, { device }) => {
      if ($.model.editing !== device.id || $.model.busy) return $.model;
      const name = $.model.draft.trim();
      if (!name || name === device.name) return $.evolve({ editing: '', confirming: '' });
      return $.evolve({ feedback: null }).run(
        SubmitDeviceChangeCommand.make({
          device,
          action: 'rename',
          name,
          adminSecret: $.reads.adminSecret,
        }),
      );
    },
    ClickedCancel: ($) => $.evolve({ editing: '', confirming: '' }),
    ClickedStartRevoke: ($, { deviceId }) => $.evolve({ confirming: deviceId, editing: '', feedback: null }),
    ClickedDeviceAction: ($, { device, action }) => {
      if ($.model.busy) return $.model;
      return $.evolve({ feedback: null }).run(
        SubmitDeviceChangeCommand.make({
          device,
          action,
          name: $.model.draft.trim(),
          adminSecret: $.reads.adminSecret,
        }),
      );
    },
    SyncedDevices: ($) => (Object.keys($.model.patchedDevices).length > 0 ? $.evolve({ patchedDevices: {} }) : $.model),
    ReceivedDeviceChanges: ($, { busyId, ok, updatedDevice, feedbackMessage }) => {
      const step = $.evolve({
        busy: busyId,
        ...(ok === true ? { editing: '', confirming: '' } : {}),
        ...(updatedDevice !== null ? { patchedDevices: (p) => ({ ...p, [updatedDevice.id]: updatedDevice }) } : {}),
        ...(feedbackMessage !== null ? { feedback: { message: feedbackMessage, failed: ok === false } } : {}),
      });
      return ok === true ? step.run(RefreshDeviceListCommand.make()) : step;
    },
  },
  subscriptions: () => [deviceChangesSubscription()],
  view: (h, model) => {
    const devicesResult = h.queries.devices;
    const accessResult = h.queries.access;
    const rawDevices = Option.getOrUndefined(AsyncResult.value(devicesResult));
    const devices = rawDevices?.map((d) =>
      Object.hasOwn(model.patchedDevices, d.id) ? model.patchedDevices[d.id]! : d,
    );
    const access = Option.getOrUndefined(AsyncResult.value(accessResult));
    const loading =
      AsyncResult.isInitial(devicesResult) ||
      devicesResult.waiting ||
      AsyncResult.isInitial(accessResult) ||
      accessResult.waiting;
    const deviceError = AsyncResult.isFailure(devicesResult)
      ? devicesResult.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load devices. Try again.'))
          .join('; ') || 'Could not load devices. Try again.'
      : '';
    const accessError = AsyncResult.isFailure(accessResult)
      ? accessResult.cause.reasons
          .map((r) => (r._tag === 'Fail' ? r.error.message : 'Could not load access details. Try again.'))
          .join('; ') || 'Could not load access details. Try again.'
      : '';
    const loadError = deviceError || accessError;
    const actionsDisabled = Boolean(model.busy) || !access;

    const isLocal = (device: Device) => device.id === 'local' || device.id === access?.localDeviceId;
    const statusOf = (device: Device) =>
      device.revokedAt
        ? { label: 'Revoked', tone: 'revoked' }
        : isLocal(device)
          ? { label: 'This machine', tone: 'online' }
          : device.needsReconnect
            ? { label: 'Needs reconnect', tone: '' }
            : device.lastSeen
              ? { label: 'Active', tone: 'online' }
              : { label: 'Awaiting first sync', tone: '' };

    return h.div.class('devices-page').children(
      h.h1.class('settings-title').children('Devices'),
      h.div.class('device-toolbar').children(
        h.span
          .class('muted')
          .children(devices ? `${devices.length} ${devices.length === 1 ? 'device' : 'devices'}` : ''),
        Boolean(access?.secretRequired) &&
          h.input
            .class('pricing-secret')
            .attrs({
              type: 'password',
              'aria-label': 'Pairing secret',
              placeholder: 'Pairing secret',
              autocomplete: 'current-password',
            })
            .value(Redacted.value(h.reads.adminSecret))
            .on('input', ({ value }) => DevicesMessage.UpdatedAdminSecret({ value: Redacted.make(value) })),
      ),
      Boolean(loadError) &&
        h.div
          .class('notice-region')
          .children(
            h.div
              .class('notice error-notice')
              .attr('role', 'alert')
              .children(
                Icon(h, 'warning'),
                h.span(loadError),
                h.button.attr('type', 'button').on('click', DevicesMessage.ClickedRetry()).children('Try again'),
              ),
          ),
      h.div
        .class('device-list')
        .attr('aria-busy', `${loading}`)
        .children(
          devices
            ? devices.length
              ? devices.map((device) => {
                  const deviceStatus = statusOf(device);
                  return h.div
                    .key(device.id)
                    .class('device-row')
                    .children(
                      h.div.class('device-main').children(
                        model.editing === device.id
                          ? h.input
                              .ref(RenameInputRef)
                              .class('device-name-input')
                              .attrs({
                                'aria-label': `New name for ${device.name}`,
                                maxlength: '200',
                                autocomplete: 'off',
                              })
                              .disabled(model.busy === device.id)
                              .value(model.draft)
                              .on('input', ({ value }) => DevicesMessage.UpdatedDraft({ value }))
                              .on(
                                'keydown',
                                ({ key }) =>
                                  key === 'Escape'
                                    ? DevicesMessage.ClickedCancel()
                                    : key === 'Enter'
                                      ? DevicesMessage.CommittedRename({ device })
                                      : undefined,
                                { preventDefault: true },
                              )
                              .on('blur', DevicesMessage.CommittedRename({ device }))
                          : h.strong.class('device-name').attr('title', device.name).children(device.name),
                        model.confirming === device.id
                          ? h.span
                              .class('device-meta device-warning')
                              .children(
                                'Usage history stays. This device can’t sync or reconnect until you restore it here.',
                              )
                          : h.span
                              .class('device-meta')
                              .children(
                                `${device.platform} · ${integer.format(device.eventCount)} records · ${
                                  device.lastSeen ? `last seen ${relativeTime(device.lastSeen)}` : 'never synced'
                                }${
                                  device.collectorVersion
                                    ? ` · collector ${device.collectorVersion}`
                                    : device.lastSeen
                                      ? ' · collector version unknown'
                                      : ''
                                }`,
                              ),
                      ),
                      h.span
                        .class('device-state', deviceStatus.tone)
                        .children(h.i.attr('aria-hidden', 'true'), deviceStatus.label),
                      h.div.class('device-actions').children(
                        model.editing === device.id
                          ? model.busy === device.id && h.span.class('device-meta').children('Saving…')
                          : model.confirming === device.id
                            ? [
                                h.button
                                  .key('confirm')
                                  .class('button device-revoke-confirm')
                                  .attr('type', 'button')
                                  .disabled(actionsDisabled)
                                  .on('click', DevicesMessage.ClickedDeviceAction({ device, action: 'revoke' }))
                                  .children(model.busy === device.id ? 'Revoking…' : 'Revoke'),
                                h.button
                                  .key('cancel')
                                  .class('text-button')
                                  .attr('type', 'button')
                                  .disabled(model.busy === device.id)
                                  .on('click', DevicesMessage.ClickedCancel())
                                  .children('Cancel'),
                              ]
                            : device.revokedAt
                              ? h.button
                                  .class('text-button')
                                  .attr('type', 'button')
                                  .disabled(actionsDisabled)
                                  .on('click', DevicesMessage.ClickedDeviceAction({ device, action: 'restore' }))
                                  .children(model.busy === device.id ? 'Restoring…' : 'Restore')
                              : access !== undefined &&
                                !isLocal(device) && [
                                  h.button
                                    .key('rename')
                                    .class('icon-button')
                                    .attrs({
                                      type: 'button',
                                      'aria-label': `Rename ${device.name}`,
                                      title: 'Rename',
                                    })
                                    .disabled(actionsDisabled)
                                    .on('click', DevicesMessage.ClickedStartRename({ device }))
                                    .children(Icon(h, 'edit', 16)),
                                  h.button
                                    .key('revoke')
                                    .class('text-button device-revoke')
                                    .attr('type', 'button')
                                    .disabled(actionsDisabled)
                                    .on('click', DevicesMessage.ClickedStartRevoke({ deviceId: device.id }))
                                    .children('Revoke'),
                                ],
                      ),
                    );
                })
              : h.p.class('device-empty').children('No devices yet')
            : loading
              ? [0, 1, 2].map((placeholder) =>
                  h.div
                    .key(String(placeholder))
                    .class('device-row')
                    .attr('aria-hidden', 'true')
                    .children(
                      h.div
                        .class('device-main')
                        .children(
                          h.span.class('device-name skeleton').children('Device name'),
                          h.span.class('device-meta skeleton').children('platform · records · last seen'),
                        ),
                    ),
                )
              : h.p.class('device-empty').children('Devices are unavailable'),
        ),
      h.div
        .class('settings-feedback')
        .attr('aria-live', 'polite')
        .children(
          model.feedback !== null &&
            h.span
              .class(model.feedback.failed ? 'failed' : 'succeeded')
              .attr('role', model.feedback.failed ? 'alert' : undefined)
              .children(!model.feedback.failed && Icon(h, 'check', 15), model.feedback.message),
        ),
      h.div
        .class('settings-hint')
        .children(
          Icon(h, 'terminal', 15),
          h.span('Connect a device'),
          h.code(`token-tracker connect ${h.props.origin} --pairing-secret <secret>`),
        ),
    );
  },
});

export const DevicesPage = DevicesPageBase.pipe(
  Component.provide(
    Layer.mergeAll(GetDevices.layer, GetAdminAccess.layer, RefreshDevicesCommand.layer, RefreshDeviceListCommand.layer),
  ),
);
