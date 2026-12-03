<script lang="ts">
  import { onMount } from 'svelte';
  import { mountEffectUi } from '#lib/ui/mount';
  import { DashboardRpc } from '#lib/ui/services/dashboard-rpc';
  import { AboutPage } from '#lib/ui/settings/AboutPage';

  let container: HTMLDivElement;

  onMount(() => {
    const mounted = mountEffectUi(container, AboutPage, {}, DashboardRpc.layer(), { key: 'settings-about' });
    return () => mounted.dispose();
  });
</script>

<div bind:this={container}>
  <div>
    <h1 class="settings-title">About</h1>
  </div>
</div>
