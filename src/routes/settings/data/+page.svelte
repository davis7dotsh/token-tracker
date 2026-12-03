<script lang="ts">
  import { Redacted } from 'effect';
  import { onMount } from 'svelte';
  import { mountEffectUi } from '#lib/ui/mount';
  import { DashboardRpc } from '#lib/ui/services/dashboard-rpc';
  import { DataPage } from '#lib/ui/settings/DataPage';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  let container: HTMLDivElement;

  onMount(() => {
    const prefill = container.querySelector<HTMLInputElement>('#cursor-key')?.value ?? '';
    const mounted = mountEffectUi(
      container,
      DataPage,
      {
        cursorKeySaved: data.cursorKeySaved,
        initialMessage: form?.message ?? '',
        ...(prefill ? { initialCursorKey: Redacted.make(prefill) } : {}),
      },
      DashboardRpc.layer(),
      { key: 'settings-data' },
    );
    return () => mounted.dispose();
  });
</script>

<div bind:this={container}>
  <div class="data-page">
    <h1 class="settings-title">Data</h1>
    <details id="cursor" class="cursor-setup" open={data.cursorKeySaved !== null}>
      <summary>Cursor usage</summary>
      {#if data.cursorKeySaved !== null}
        <form method="POST" action="?/cursorKey">
          <label for="cursor-key">Cursor API key{data.cursorKeySaved ? ' · Saved' : ''}</label>
          <input
            id="cursor-key"
            name="key"
            type="password"
            autocomplete="new-password"
            maxlength="4096"
            required
            placeholder={data.cursorKeySaved ? 'Enter a replacement key' : 'Enter a key with agent read access'}
          />
          <button class="button" type="submit">Save key</button>
          <span role="status">{form?.message ?? ''}</span>
        </form>
      {/if}
    </details>
  </div>
</div>
