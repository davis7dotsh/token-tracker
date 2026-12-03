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
      queueMicrotask(clearSharedAdminSecret);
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
  <div bind:this={topbarEl} style="display: contents">
    <header class="topbar">
      <a class="wordmark" href="/"
        ><svg class="brand-mark" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true"
          ><rect x="5" y="18" width="5" height="9" rx="1.5" /><rect
            x="13.5"
            y="11"
            width="5"
            height="16"
            rx="1.5"
          /><rect x="22" y="5" width="5" height="22" rx="1.5" /></svg
        >Token tracker<span class="brand-dot">.</span></a
      >
      <div class="topbar-right">
        <a class="icon-button active" href="/settings" aria-label="Settings" aria-current="page" title="Settings"
          >Settings</a
        >
      </div>
    </header>
  </div>
  <main class="settings">
    <div bind:this={navEl} style="display: contents">
      <nav class="settings-nav" aria-label="Settings">
        {#each settingsSections as section (section.href)}
          <a href={section.href} aria-current={normalize(page.url.pathname) === section.href ? 'page' : undefined}
            >{section.label}</a
          >
        {/each}
      </nav>
    </div>
    <div class="settings-content">
      {@render children()}
    </div>
  </main>
</div>
