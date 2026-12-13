// Authored for lool. Not ported from upstream.
//
// Client hooks. Only the public app demo (vite.app-demo.config.ts, mode
// "demo") uses one: it puts a recording of the server in place of the
// server before the app starts. In the installed app the branch is dead
// code and the build drops it.

export async function init(): Promise<void> {
  if (import.meta.env.MODE === 'demo') await (await import('./demo/app/start.ts')).startDemo();
}
