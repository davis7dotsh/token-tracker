<script lang="ts">
  import { afterNavigate, goto } from '$app/navigation';
  import { Effect, Layer } from 'effect';
  import { onMount } from 'svelte';
  import { TabAtomRegistryLayer } from '#lib/ui/atoms';
  import { mountEffectUi, type MountedEffectUi } from '#lib/ui/mount';
  import { DashboardRpc } from '#lib/ui/services/dashboard-rpc';
  import { parseWorkbenchUrl, UrlNavigator } from '#lib/ui/workbench/url';
  import { WorkbenchMessage, WorkbenchPage } from '#lib/ui/workbench/WorkbenchPage';
  import './workbench.css';

  let container: HTMLDivElement;
  let mounted: MountedEffectUi<{}, typeof WorkbenchMessage.Type> | undefined;

  const svelteKitNavigator = Layer.succeed(UrlNavigator, {
    navigate: (search, push) =>
      Effect.tryPromise({
        try: async () => {
          const target = `${window.location.pathname}${search}${window.location.hash}`;
          const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
          if (target === current) return;
          await goto(target, { shallow: true, replace: !push, reset: false });
        },
        catch: () => undefined,
      }).pipe(Effect.ignore),
  });

  onMount(() => {
    const handle = mountEffectUi(
      container,
      WorkbenchPage,
      {},
      Layer.mergeAll(DashboardRpc.layer(), TabAtomRegistryLayer, svelteKitNavigator),
    );
    mounted = handle;
    return () => {
      mounted = undefined;
      handle.dispose();
    };
  });

  afterNavigate(({ to, type }) => {
    if (!to || to.route.id !== '/' || type === 'goto') return;
    mounted?.send(WorkbenchMessage.ChangedPopState({ url: parseWorkbenchUrl(to.url.search) }));
  });
</script>

<svelte:head><title>Usage · Token tracker</title></svelte:head>
<div bind:this={container}>
  <div class="usage-app">
    <header class="wb-mast">
      <div class="wb-wrap wb-mast-inner">
        <a class="wb-brand" href="/" aria-label="Token tracker overview"
          ><svg width="23" height="24" viewBox="0 0 28 28" fill="currentColor" aria-hidden="true"
            ><path d="M2 16h5v10H2zM11 9h5v17h-5zM20 2h5v24h-5z" /></svg
          ><span>Token tracker<b>.</b></span></a
        >
        <div class="mast-tools">
          <a href="/settings" aria-label="Settings">Settings</a>
        </div>
      </div>
    </header>
    <main class="wb-wrap wb-main">
      <div class="wb-loading" role="status">Reading tracker usage…</div>
    </main>
  </div>
</div>
