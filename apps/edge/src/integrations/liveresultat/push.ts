// Authored for lool. Not ported from upstream.
//
// One attempt to send the whole competition to Liveresultat
// (https://liveresultat.orientering.se/beta/docs, POST /upload). The caller
// (queue.ts) retries. fetchImpl lets tests answer in place of the network.

import type { LiveresultatUpload } from './upload.ts';

const DEFAULT_TIMEOUT_MS = 30_000;

export interface PushToLiveresultatOpts {
  url: string;
  /** Liveresultat's numeric competition id. */
  competitionId: string;
  password: string;
  upload: LiveresultatUpload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Throws when Liveresultat cannot be reached or does not accept the upload:
 * 401 is the wrong password, 404 an unknown competition. */
export async function pushToLiveresultat(opts: PushToLiveresultatOpts): Promise<void> {
  const res = await (opts.fetchImpl ?? fetch)(opts.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      eventid: Number(opts.competitionId),
      password: opts.password,
      ...opts.upload,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  // The status alone: the answer may repeat names or the password sent.
  if (!res.ok) throw new Error(`liveresultat answered ${res.status}`);
  const answer = (await res.json()) as { ok?: unknown };
  if (answer.ok !== true) throw new Error('liveresultat did not accept the upload');
}
