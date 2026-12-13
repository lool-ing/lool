<!--
  Authored for lool. Not ported from upstream.

  /installningar route — SvelteKit wrapper that mounts SettingsView
  under the App shell. The component is the surface; this file is
  the 3-line entry point so SvelteKit's file-system router picks it
  up.
-->
<script lang="ts">
  import SettingsView from '#lib/screens/SettingsView.svelte';
</script>

<SettingsView />
