// Authored for lool. Not ported from upstream.
//
// The secrets file (config/secrets.ts): API keys, the MeOS password, the
// cookie signing secret and liveresultat passwords live in a 0600 JSON
// file next to the database, not in it. Environment variables win.

import { describe, test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { openDatabase, type DbHandle } from '../db/index.ts';
import {
  COOKIE_SECRET_KEY,
  memorySecrets,
  openSecretsFile,
  resolveSecret,
  resolveSecretSource,
} from './secrets.ts';

const TEST_KEY = 'EVENTOR_API_KEY';

describe('resolveSecret', () => {
  const SAVED = process.env[TEST_KEY];
  let handle: DbHandle;

  beforeEach(() => {
    handle = openDatabase(':memory:', memorySecrets());
    delete process.env[TEST_KEY];
  });

  afterEach(() => {
    handle.close();
    if (SAVED === undefined) delete process.env[TEST_KEY];
    else process.env[TEST_KEY] = SAVED;
  });

  test('env set + file set → env wins (precedence)', () => {
    process.env[TEST_KEY] = 'ENV-WINS';
    handle.secrets.set(TEST_KEY, 'FILE-LOSES');
    assert.equal(resolveSecret(handle, TEST_KEY), 'ENV-WINS');
    assert.equal(resolveSecretSource(handle, TEST_KEY), 'env');
  });

  test('env undefined + file set → the file', () => {
    handle.secrets.set(TEST_KEY, 'FROM-UI');
    assert.equal(resolveSecret(handle, TEST_KEY), 'FROM-UI');
    assert.equal(resolveSecretSource(handle, TEST_KEY), 'config');
  });

  test('neither set → undefined + source absent', () => {
    assert.equal(resolveSecret(handle, TEST_KEY), undefined);
    assert.equal(resolveSecretSource(handle, TEST_KEY), 'absent');
  });

  test('an empty env string does not shadow the file; an empty value clears it', () => {
    process.env[TEST_KEY] = '';
    handle.secrets.set(TEST_KEY, 'FROM-UI');
    assert.equal(resolveSecret(handle, TEST_KEY), 'FROM-UI');
    handle.secrets.set(TEST_KEY, '');
    assert.equal(resolveSecret(handle, TEST_KEY), undefined);
    assert.equal(resolveSecretSource(handle, TEST_KEY), 'absent');
  });

  test('nothing secret is written to the config table', () => {
    handle.secrets.set(TEST_KEY, 'FROM-UI');
    const rows = handle.sqlite.prepare(`SELECT key, value FROM config`).all();
    assert.ok(!JSON.stringify(rows).includes('FROM-UI'));
  });
});

describe('the secrets file', () => {
  let dir: string;
  let dbPath: string;
  let file: string;
  const mode = (p: string) => statSync(p).mode & 0o777;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'lool-secrets-'));
    dbPath = path.join(dir, 'lool.db');
    file = path.join(dir, 'secrets.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a fresh install creates it, mode 0600, with a cookie signing secret', () => {
    const secrets = openSecretsFile(dbPath, false);
    assert.equal(secrets.path, file);
    assert.ok(existsSync(file));
    if (process.platform !== 'win32') assert.equal(mode(file), 0o600);
    const stored = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    assert.match(stored[COOKIE_SECRET_KEY] ?? '', /^[0-9a-f]{64}$/);
  });

  test('values written survive a restart and the file stays 0600', () => {
    openSecretsFile(dbPath, false).set('MEOS_PASSWORD', 'hemligt');
    const again = openSecretsFile(dbPath, true);
    assert.equal(again.get('MEOS_PASSWORD'), 'hemligt');
    if (process.platform !== 'win32') assert.equal(mode(file), 0o600);
  });

  test('an existing database without the file: a clear error with a recovery hint, nothing created', () => {
    assert.throws(
      () => openSecretsFile(dbPath, true),
      (e: Error) =>
        e.message.includes(file) &&
        e.message.includes(dbPath) &&
        e.message.includes(`echo '{}' > ${file}`) &&
        e.message.includes('chmod 600')
    );
    assert.equal(existsSync(file), false, 'never silently regenerated');
  });

  test('an unreadable file is an error too, not a reset', () => {
    writeFileSync(file, 'not json', { mode: 0o600 });
    assert.throws(
      () => openSecretsFile(dbPath, true),
      (e: Error) => e.message.includes(file)
    );
    assert.equal(readFileSync(file, 'utf8'), 'not json');
  });

  test('broken JSON: the error names the file and quotes nothing from it', () => {
    writeFileSync(file, '{"EVENTOR_API_KEY": sk-synthetic-0451}', { mode: 0o600 });
    assert.throws(
      () => openSecretsFile(dbPath, true),
      (e: Error) =>
        e.message.includes(file) &&
        !`${e.message} ${String(e.cause)} ${e.stack}`.includes('sk-synth') &&
        e.cause === undefined
    );
  });

  test('a secrets file other users can read is refused, with the chmod that fixes it', () => {
    if (process.platform === 'win32') return;
    writeFileSync(file, '{}');
    chmodSync(file, 0o644);
    assert.throws(
      () => openSecretsFile(dbPath, true),
      (e: Error) => e.message.includes(`chmod 600 ${file}`)
    );
  });

  test('a write makes a new private file: a stale open .tmp or a symlink is never used', () => {
    if (process.platform === 'win32') return;
    const secrets = openSecretsFile(dbPath, false);
    writeFileSync(`${file}.tmp`, '');
    chmodSync(`${file}.tmp`, 0o644);
    secrets.set('MEOS_PASSWORD', 'hemligt');
    assert.equal(mode(file), 0o600);
    const elsewhere = path.join(dir, 'elsewhere');
    rmSync(`${file}.tmp`);
    symlinkSync(elsewhere, `${file}.tmp`);
    secrets.set('MEOS_PASSWORD', 'annat');
    assert.equal(lstatSync(file).isSymbolicLink(), false);
    assert.equal(existsSync(elsewhere), false, 'nothing written through the link');
    assert.equal(mode(file), 0o600);
    assert.equal(openSecretsFile(dbPath, true).get('MEOS_PASSWORD'), 'annat');
    assert.deepEqual(
      readdirSync(dir).filter((f) => f.endsWith('.tmp') && f !== 'secrets.json.tmp'),
      [],
      'no temp file left behind'
    );
  });
});
