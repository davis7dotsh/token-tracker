<script lang="ts">
  import { page } from '$app/state';
  import { Layer } from 'effect';
  import { onMount } from 'svelte';
  import { TabAtomRegistryLayer } from '#lib/ui/atoms';
  import { mountEffectUi } from '#lib/ui/mount';
  import { DashboardRpc } from '#lib/ui/services/dashboard-rpc';
  import { DevicesPage } from '#lib/ui/settings/DevicesPage';

  let container: HTMLDivElement;

  onMount(() => {
    const mounted = mountEffectUi(
      container,
      DevicesPage,
      { origin: page.url.origin },
      Layer.mergeAll(DashboardRpc.layer(), TabAtomRegistryLayer),
      { key: 'settings-devices' },
    );
    return () => mounted.dispose();
  });
</script>

<div bind:this={container}>
  <div class="devices-page">
    <h1 class="settings-title">Devices</h1>
  </div>
</div>
