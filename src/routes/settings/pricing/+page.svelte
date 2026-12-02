<script lang="ts">
  import { Layer } from 'effect';
  import { onMount } from 'svelte';
  import { TabAtomRegistryLayer } from '#lib/ui/atoms';
  import { mountEffectUi } from '#lib/ui/mount';
  import { DashboardRpc } from '#lib/ui/services/dashboard-rpc';
  import { PricingEditor, PricingSavesService } from '#lib/ui/settings/PricingEditor';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let container: HTMLDivElement;

  onMount(() => {
    const query = { range: 'all', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } as const;
    const mounted = mountEffectUi(
      container,
      PricingEditor,
      { initialCatalog: data.catalog, initialCatalogError: data.catalogError, query },
      Layer.mergeAll(DashboardRpc.layer(), PricingSavesService.layer, TabAtomRegistryLayer),
      { key: 'settings-pricing' },
    );
    return () => mounted.dispose();
  });
</script>

<h1 class="settings-title">Pricing</h1>
<div bind:this={container}></div>
