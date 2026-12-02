<script lang="ts">
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { TabAtomRegistryLayer } from '#lib/ui/atoms';
  import { mountEffectUi } from '#lib/ui/mount';
  import { GeneralPage } from '#lib/ui/settings/GeneralPage';

  let container: HTMLDivElement;

  onMount(() => {
    const mounted = mountEffectUi(
      container,
      GeneralPage,
      { passcodeEnabled: Boolean(page.data.passcodeEnabled) },
      TabAtomRegistryLayer,
      { key: 'settings-general' },
    );
    return () => mounted.dispose();
  });
</script>

<div bind:this={container}>
  <h1 class="settings-title">General</h1>
  {#if page.data.passcodeEnabled}
    <div class="settings-rows">
      <div class="settings-row">
        <div>
          <span class="settings-label">Session</span>
          <p class="settings-description">End this browser session on the dashboard.</p>
        </div>
        <form method="POST" action="/logout">
          <button class="button" type="submit">Sign out</button>
        </form>
      </div>
    </div>
  {/if}
</div>
