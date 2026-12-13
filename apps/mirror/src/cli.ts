#!/usr/bin/env node
// Authored for lool. Not ported from upstream.
//
// `lool-mirror poll` and `lool-mirror serve`: two processes, so the one
// the tunnel reaches never holds an edge URL.

import { parseArgs } from 'node:util';

export type Cli =
  | { command: 'poll'; loolUrl: string; competitionId: string; dataDir: string }
  | { command: 'serve'; port: number; dataDir: string };

const USAGE = `usage:
  lool-mirror poll --lool-url http://127.0.0.1:3200 --competition-id <id> --data-dir <dir>
  lool-mirror serve --port 3300 --data-dir <dir>`;

/** Strict: an option the command does not take is an error. */
export function parseCli(argv: string[]): Cli {
  const [command, ...args] = argv;
  if (command === 'poll') {
    const { values } = parseArgs({
      args,
      strict: true,
      options: {
        'lool-url': { type: 'string' },
        'competition-id': { type: 'string' },
        'data-dir': { type: 'string' },
      },
    });
    const loolUrl = values['lool-url'];
    const competitionId = values['competition-id'];
    const dataDir = values['data-dir'];
    if (!loolUrl || !competitionId || !dataDir) throw new Error(USAGE);
    return { command, loolUrl, competitionId, dataDir };
  }
  if (command === 'serve') {
    const { values } = parseArgs({
      args,
      strict: true,
      options: { port: { type: 'string' }, 'data-dir': { type: 'string' } },
    });
    const port = Number(values.port);
    const dataDir = values['data-dir'];
    if (!Number.isInteger(port) || port < 0 || port > 65_535 || !dataDir) throw new Error(USAGE);
    return { command, port, dataDir };
  }
  throw new Error(USAGE);
}

if (import.meta.main) {
  try {
    const cli = parseCli(process.argv.slice(2));
    // Each process loads only its own module.
    if (cli.command === 'poll') {
      const { runPoll } = await import('./poll.ts');
      runPoll(cli);
    } else {
      const { startServe } = await import('./serve.ts');
      const s = await startServe(cli);
      console.log(`serve: http://${s.address}:${s.port}`);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exit(2);
  }
}
