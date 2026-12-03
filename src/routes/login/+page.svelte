<script lang="ts">
  import { Layer, Redacted } from 'effect';
  import { onMount } from 'svelte';
  import { mountEffectUi } from '#lib/ui/mount';
  import { LoginPage } from '#lib/ui/login/LoginPage';
  import type { PageProps } from './$types';

  let { form }: PageProps = $props();
  let container: HTMLDivElement;

  onMount(() => {
    const prefill = container.querySelector<HTMLInputElement>('#passcode')?.value ?? '';
    const mounted = mountEffectUi(
      container,
      LoginPage,
      {
        initialMessage: form?.message ?? '',
        ...(prefill ? { initialPasscode: Redacted.make(prefill) } : {}),
      },
      Layer.empty,
      { key: 'login' },
    );
    return () => mounted.dispose();
  });
</script>

<svelte:head><title>Sign in · Token tracker</title><meta name="robots" content="noindex" /></svelte:head>
<div bind:this={container}>
  <main class="login">
    <form method="POST">
      <h1>Token tracker<span>.</span></h1>
      <label for="passcode">Passcode</label>
      <input id="passcode" name="passcode" type="password" autocomplete="current-password" required maxlength="1024" />
      <p class="message" role="status">{form?.message ?? ''}</p>
      <button type="submit">Sign in</button>
    </form>
  </main>
</div>
