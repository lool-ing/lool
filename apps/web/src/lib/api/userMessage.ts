// Authored for lool. Not ported from upstream.
//
// What a failed request says on screen: plain words, never the server's own
// text. The raw error goes to the console for whoever is debugging.
import { t } from '#lib/i18n/index.ts';
import { ApiError } from './client.ts';

export function userMessage(e: unknown): string {
  console.error(e);
  // An answer from the server vs. no answer at all.
  if (
    e instanceof ApiError &&
    (e.body as { error?: unknown } | null)?.error === 'secretariat_required'
  )
    return t('err.secretariatRequired');
  // The public demo (src/demo/app) refuses every write in its own words.
  if (e instanceof ApiError && (e.body as { demo?: unknown } | null)?.demo === true)
    return e.message;
  return e instanceof ApiError ? t('common.unknownError') : t('err.network');
}
