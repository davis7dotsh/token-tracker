import { View, type Component, type Renderer } from '@effect/ui';
import { BrowserHost, type Html } from '@effect/ui/html';
import { Cause, Effect, Exit, Fiber, Layer, Scope } from 'effect';

export interface MountedEffectUi<Props, Msg = never> {
  readonly setProps: (props: Props) => void;
  readonly send: (message: Msg) => void;
  readonly dispose: () => void;
}

/**
 * Mounts an Effect UI component into a DOM container inside an explicit Effect Scope.
 * Disposing interrupts the startup fiber before closing the scope so resources are never
 * acquired into a closed scope, and clears any pre-mount SSR fallback content once mounted.
 */
export const mountEffectUi = <Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, L>(
  container: HTMLElement,
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, L> & BrowserHost.HtmlRoot<V>,
  initialProps: Props & Component.PropsInput<Props, never, never>,
  layer: Layer.Layer<Exclude<R, Html.Host>>,
  options?: BrowserHost.MountOptions<V, never, Events> & {
    readonly onError?: (cause: Cause.Cause<unknown>) => void;
  },
): MountedEffectUi<Props, Msg> => {
  const scope = Scope.makeUnsafe();
  let root: Renderer.Root<Model, Msg, Props> | undefined;
  let pendingProps: Props | undefined;
  let pendingMessages: Msg[] = [];
  let disposed = false;
  const fallbackNodes = [...container.childNodes];
  const restoreFallback = () => {
    if (!disposed && fallbackNodes.length > 0) {
      container.replaceChildren(...fallbackNodes);
    }
  };

  const program = Effect.gen(function* () {
    const services = yield* Layer.buildWithScope(layer, scope);
    if (disposed) return undefined;
    // Clear any server-rendered progressive-enhancement fallback right before mounting.
    container.replaceChildren();
    return yield* BrowserHost.mountEffect(component, initialProps, container, {
      head: false,
      fallback: (failure) => {
        console.error('[effect-ui] root render failed:', Cause.pretty(failure.cause));
        options?.onError?.(failure.cause);
        queueMicrotask(() => {
          if (disposed) return;
          void Effect.runPromise(
            Scope.close(scope, Exit.void).pipe(
              Effect.catch(() => Effect.void),
              Effect.andThen(Effect.sync(restoreFallback)),
            ),
          );
        });
        return View.text('');
      },
      ...options,
    }).pipe(Effect.provide(services), Scope.provide(scope));
  });

  const fiber = Effect.runFork(
    program.pipe(
      Effect.tap((mounted) =>
        Effect.sync(() => {
          if (!mounted || disposed) return;
          root = mounted;
          if (pendingProps !== undefined) {
            const next = pendingProps;
            pendingProps = undefined;
            mounted.setProps(next);
          }
          if (pendingMessages.length > 0) {
            const queued = pendingMessages;
            pendingMessages = [];
            for (const msg of queued) {
              if (disposed) break;
              mounted.send(msg);
            }
          }
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause)) return;
          console.error('[effect-ui] mount failed:', Cause.pretty(cause));
          options?.onError?.(cause);
          yield* Scope.close(scope, Exit.void).pipe(Effect.catch(() => Effect.void));
          restoreFallback();
        }),
      ),
    ),
  );

  return {
    setProps(props: Props) {
      if (disposed) return;
      if (root) root.setProps(props);
      else pendingProps = props;
    },
    send(message: Msg) {
      if (disposed) return;
      if (root) root.send(message);
      else pendingMessages.push(message);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root = undefined;
      pendingProps = undefined;
      pendingMessages = [];
      void Effect.runPromise(
        Fiber.interrupt(fiber).pipe(
          Effect.andThen(Scope.close(scope, Exit.void)),
          Effect.catch(() => Effect.void),
        ),
      );
    },
  };
};
