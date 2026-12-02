<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { TabAtomRegistryLayer, clearSharedAdminSecret } from '#lib/ui/atoms';
  import { mountEffectUi, type MountedEffectUi } from '#lib/ui/mount';
  import { SettingsNav, SettingsTopbar, settingsSections } from '#lib/ui/settings/SettingsChrome';

  let { children } = $props();
  let topbarEl: HTMLDivElement;
  let navEl: HTMLDivElement;
  let navMount: MountedEffectUi<{ readonly currentPath: string }> | undefined;

  const normalize = (pathname: string) => pathname.replace(/\/$/, '') || '/';
  const titleFor = (pathname: string) =>
    `${settingsSections.find((s) => s.href === pathname)?.label ?? 'Settings'} · Settings · Token tracker`;

  onMount(() => {
    const initialPath = normalize(page.url.pathname);
    document.title = titleFor(initialPath);
    const topbar = mountEffectUi(topbarEl, SettingsTopbar, {}, TabAtomRegistryLayer, { key: 'settings-topbar' });
    const nav = mountEffectUi(navEl, SettingsNav, { currentPath: initialPath }, TabAtomRegistryLayer, {
      key: 'settings-nav',
    });
    navMount = nav;
    return () => {
      navMount = undefined;
      clearSharedAdminSecret();
      nav.dispose();
      topbar.dispose();
    };
  });

  afterNavigate(({ to }) => {
    if (!to) return;
    const nextPath = normalize(to.url.pathname);
    document.title = titleFor(nextPath);
    navMount?.setProps({ currentPath: nextPath });
  });
</script>

<svelte:head><title>Settings · Token tracker</title></svelte:head>

<div class="workspace">
  <div bind:this={topbarEl} style="display: contents"></div>
  <main class="settings">
    <div bind:this={navEl} style="display: contents"></div>
    <div class="settings-content">
      {@render children()}
    </div>
  </main>
</div>
