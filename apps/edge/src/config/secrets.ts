// Authored for lool. Not ported from upstream.
//
// Secrets: the Eventor API key, the MeOS password, the cookie signing
// secret and each competition's liveresultat password. They live in
// `secrets.json` next to the database (mode 0600), not in it, so a copied
// database or backup carries no credentials (ADR-0007). An environment
// variable of the same name wins over the file, so headless installs that
// export EVENTOR_API_KEY or MEOS_PASSWORD keep working.
//
// Start-up (bin/lool.ts, openSecretsFile): a fresh install (no database
// yet) creates the file with a new cookie secret. An existing database
// with the file missing or unreadable stops with an error that says how to
// recover; it never makes a new file by itself, which would silently log
// out every helper and drop the stored keys. A file the operator recreates
// as `{}` gets a new cookie secret on first use (getOrCreateSigningSecret).
// A file other users can read stops the start too, with the chmod to run.
//
// Empty strings are absent on both sides: `EVENTOR_API_KEY=` must not
// shadow a stored value, and storing '' deletes the key.

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';

import type { DbHandle } from '../db/index.ts';
import { config as configTable } from '../db/schema.ts';

/** Where a secret came from. 'config' means stored by ⅃ooL (the secrets
 * file); the name is the settings screen's existing contract. */
export type SecretSource = 'env' | 'config' | 'absent';

export interface SecretsStore {
  get(key: string): string | undefined;
  /** '' or null deletes the key. */
  set(key: string, value: string | null): void;
  /** The file, or null for the in-memory store tests use. */
  readonly path: string | null;
}

/** The cookie signing secret for event codes (ADR-0007). */
export const COOKIE_SECRET_KEY = 'LOOL_COOKIE_SECRET';

/** A competition's liveresultat upload password. */
export function liveresultatPwdKey(competitionId: string): string {
  return `LIVERESULTAT_PWD_${competitionId}`;
}

/** Secrets held in memory only (tests, scripts on a throwaway database). */
export function memorySecrets(initial: Record<string, string> = {}): SecretsStore {
  const data = { ...initial };
  return {
    path: null,
    get: (key) => data[key] || undefined,
    set: (key, value) => {
      if (value) data[key] = value;
      else delete data[key];
    },
  };
}

/** Open `secrets.json` next to the database at `dbPath`. `dbExisted`: the
 * database file was there before this start. Throws with a recovery hint
 * when an existing database has no readable secrets file. */
export function openSecretsFile(dbPath: string, dbExisted: boolean): SecretsStore {
  const file = path.join(path.dirname(dbPath), 'secrets.json');
  const write = (data: Record<string, string>): void => {
    // A new file each time, created 0600 under a name nobody can have left
    // there ('wx': never a stale file or a symlink), synced, then renamed
    // over the old one.
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  };
  let data: Record<string, string>;
  if (existsSync(file)) {
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0)
      throw new Error(
        `The secrets file ${file} can be read by other users of this machine. Make it ` +
          `private, then start again: chmod 600 ${file}`
      );
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('not a JSON object');
      data = parsed as Record<string, string>;
    } catch (e) {
      // The parser's message quotes the file; only an fs error code is safe.
      const why = (e as NodeJS.ErrnoException).code ?? 'not a JSON object';
      // eslint-disable-next-line preserve-caught-error -- the cause would quote a secret
      throw new Error(
        `Cannot read the secrets file ${file}: ${why}. Fix it or restore it ` +
          `from the backup made with the database (${dbPath}).`
      );
    }
  } else if (dbExisted) {
    throw new Error(
      `The secrets file ${file} is missing, but the database ${dbPath} exists. Restore ` +
        `secrets.json from the backup made with the database. If it is lost, start with an ` +
        `empty one: echo '{}' > ${file} && chmod 600 ${file}. Helpers then enter their event ` +
        `codes again, and the Eventor API key, MeOS password and liveresultat passwords must ` +
        `be entered again in the settings.`
    );
  } else {
    data = { [COOKIE_SECRET_KEY]: randomBytes(32).toString('hex') };
    write(data);
  }
  return {
    path: file,
    get: (key) => data[key] || undefined,
    set: (key, value) => {
      const next = { ...data };
      if (value) next[key] = value;
      else delete next[key];
      write(next);
      data = next;
    },
  };
}

/** Resolve a secret: process.env > the secrets file > undefined. */
export function resolveSecret(handle: DbHandle, key: string): string | undefined {
  const envValue = process.env[key];
  if (envValue !== undefined && envValue.length > 0) return envValue;
  return handle.secrets.get(key);
}

/** Where resolveSecret's value comes from, for the settings screen. */
export function resolveSecretSource(handle: DbHandle, key: string): SecretSource {
  const envValue = process.env[key];
  if (envValue !== undefined && envValue.length > 0) return 'env';
  return handle.secrets.get(key) !== undefined ? 'config' : 'absent';
}

/** MeOS integration (GET /mip, POST /mop) password, and the operator's
 * explicit choice to run without one (revised 2026-10-05). The password is
 * a secret (env > file); the choice is a plain setting in the config table
 * (env MEOS_ALLOW_WITHOUT_PASSWORD wins), so it survives a lost secrets
 * file. */
export const MEOS_PASSWORD_KEY = 'MEOS_PASSWORD';
export const MEOS_ALLOW_WITHOUT_PASSWORD_KEY = 'MEOS_ALLOW_WITHOUT_PASSWORD';

export interface MeosAccessConfig {
  password: string | undefined;
  allowWithoutPassword: boolean;
}

export function resolveMeosAccess(handle: DbHandle): MeosAccessConfig {
  const env = process.env[MEOS_ALLOW_WITHOUT_PASSWORD_KEY];
  const allow =
    env !== undefined && env.length > 0
      ? env
      : handle.db
          .select({ value: configTable.value })
          .from(configTable)
          .where(eq(configTable.key, MEOS_ALLOW_WITHOUT_PASSWORD_KEY))
          .get()?.value;
  return {
    password: resolveSecret(handle, MEOS_PASSWORD_KEY),
    allowWithoutPassword: allow === 'true',
  };
}
