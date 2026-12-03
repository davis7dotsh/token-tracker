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
<div bind:this={container}>
  <div class="pricing-settings">
    <div class="pricing-catalog-meta">
      <span>{data.catalog ? `Catalog updated ${data.catalog.info.updatedAt}` : 'Model prices'}</span>
    </div>
    {#if data.catalogError}
      <div class="pricing-feedback" role="alert"><span>{data.catalogError}</span></div>
    {:else if data.catalog}
      <div class="pricing-body">
        <div class="pricing-rule-list">
          {#if data.catalog.info.rules.length > 0}
            <div class="pricing-list-label">Saved rules <span>{data.catalog.info.rules.length}</span></div>
            {#each data.catalog.info.rules as rule (rule.model)}
              <div class="pricing-model-row">
                <strong>{rule.model}</strong>
                <span>
                  {rule.kind === 'alias'
                    ? `→ ${rule.target}`
                    : rule.kind === 'free'
                      ? 'Free'
                      : (rule.nickname ?? 'Custom rates')}
                </span>
              </div>
            {/each}
          {:else}
            <p class="pricing-list-empty">No saved custom pricing rules.</p>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>
