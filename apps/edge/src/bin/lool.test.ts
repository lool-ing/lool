// Authored for lool. Not ported from upstream.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { FastifyInstance } from 'fastify';
import { SerialTransport, SiMainStation } from '@lool-ing/sportident';
import { openDatabase } from '../db/index.ts';
import { BridgeLifecycle, loadEnvFile, parseArgs, resolvePrinterConfig } from './lool.ts';

describe('resolvePrinterConfig', () => {
  test('defaults to the Star CUPS queue', () => {
    assert.deepEqual(resolvePrinterConfig({}), {
      kind: 'cups',
      queueName: 'TSP143--STR_T-001-',
    });
  });

  test('supports stdout sink for dev and CI', () => {
    assert.deepEqual(resolvePrinterConfig({ LOOL_PRINTER: 'stdout' }), { kind: 'stdout' });
  });

  test('supports direct raw sink for compatible ESC/POS devices', () => {
    assert.deepEqual(resolvePrinterConfig({ LOOL_PRINTER: 'direct', LOOL_PRINTER_TYPE: 'epson' }), {
      kind: 'direct',
      printerType: 'epson',
    });
  });

  test('a direct printer can be named: a USB device or a network printer', () => {
    assert.deepEqual(
      resolvePrinterConfig({
        LOOL_PRINTER: 'direct',
        LOOL_PRINTER_TYPE: 'epson',
        LOOL_PRINTER_DEVICE: 'tcp://192.0.2.10:9100',
      }),
      { kind: 'direct', printerType: 'epson', devicePath: 'tcp://192.0.2.10:9100' }
    );
  });

  test('a direct printer is never an ordinary file: printing would overwrite it', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'lool-printer-')), 'lool.db');
    writeFileSync(file, 'data');
    assert.throws(
      () => resolvePrinterConfig({ LOOL_PRINTER: 'direct', LOOL_PRINTER_DEVICE: file }),
      /LOOL_PRINTER_DEVICE/
    );
  });

  test('supports overriding the CUPS queue name', () => {
    assert.deepEqual(resolvePrinterConfig({ LOOL_PRINTER: 'cups', LOOL_CUPS_QUEUE: 'Star' }), {
      kind: 'cups',
      queueName: 'Star',
    });
  });
});

describe('parseArgs', () => {
  // CI 2026-05-19 regression: `pnpm --filter X dev -- --port=3001` forwarded
  // the bare `--` separator into the script's argv on the runner's pnpm 9,
  // which made parseArgs throw "Unknown argument: --" before the bridge ever
  // bound a port → playwright webServer timed out.
  test('treats POSIX `--` end-of-options as a no-op', () => {
    const opts = parseArgs(['--', '--port=3001']);
    assert.equal(opts.port, 3001);
  });

  test('still rejects truly unknown flags', () => {
    assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/);
  });

  test('--radio-serial is repeatable and separate from the reader ports', () => {
    const opts = parseArgs([
      '--serial',
      '/dev/ttyUSB0',
      '--radio-serial',
      '/dev/ttyUSB1',
      '--radio-serial=/dev/ttyUSB2',
    ]);
    assert.deepEqual(opts.radioSerialPaths, ['/dev/ttyUSB1', '/dev/ttyUSB2']);
    assert.deepEqual(parseArgs([]).radioSerialPaths, []);
  });

  test('--radio-serial on a reader port is refused, also the default reader port', () => {
    assert.throws(
      () => parseArgs(['--serial', '/dev/ttyUSB1', '--radio-serial', '/dev/ttyUSB1']),
      /also the SI reader's port/
    );
    assert.throws(() => parseArgs(['--radio-serial', '/dev/ttyUSB0']), /also the SI reader's port/);
    // Without a reader the port is free.
    assert.deepEqual(
      parseArgs(['--no-bridge', '--radio-serial', '/dev/ttyUSB0']).radioSerialPaths,
      ['/dev/ttyUSB0']
    );
  });

  // -----------------------------------------------------------------------
  // multi-serial --serial flag with path:position syntax
  // -----------------------------------------------------------------------

  test('--serial with position produces serialPaths entry with correct position', () => {
    const opts = parseArgs(['--serial', '/dev/ttyUSB0:left']);
    assert.equal(opts.serialPaths.length, 1);
    assert.equal(opts.serialPaths[0]!.path, '/dev/ttyUSB0');
    assert.equal(opts.serialPaths[0]!.position, 'left');
  });

  test('--serial without position produces position=null', () => {
    const opts = parseArgs(['--serial', '/dev/ttyUSB0']);
    assert.equal(opts.serialPaths.length, 1);
    assert.equal(opts.serialPaths[0]!.path, '/dev/ttyUSB0');
    assert.equal(opts.serialPaths[0]!.position, null);
  });

  test('multiple --serial flags produce multiple serialPaths entries', () => {
    const opts = parseArgs(['--serial', '/dev/ttyUSB0:left', '--serial', '/dev/ttyUSB1:right']);
    assert.equal(opts.serialPaths.length, 2);
    assert.equal(opts.serialPaths[0]!.path, '/dev/ttyUSB0');
    assert.equal(opts.serialPaths[0]!.position, 'left');
    assert.equal(opts.serialPaths[1]!.path, '/dev/ttyUSB1');
    assert.equal(opts.serialPaths[1]!.position, 'right');
  });

  test('default serialPaths when no serial flag is given', () => {
    const opts = parseArgs([]);
    assert.equal(opts.serialPaths.length, 1);
    assert.equal(opts.serialPaths[0]!.path, '/dev/ttyUSB0');
    assert.equal(opts.serialPaths[0]!.position, null);
  });

  test('duplicate serial path exits with fatal error', () => {
    // parseArgs calls process.exit(1) on duplicate paths — mock it.
    const exitCalls: number[] = [];
    const stderrCalls: string[] = [];
    const origExit = process.exit.bind(process);
    const origWrite = process.stderr.write.bind(process.stderr);
    process.exit = ((code: number) => {
      exitCalls.push(code);
    }) as typeof process.exit;
    process.stderr.write = ((msg: string) => {
      stderrCalls.push(msg);
      return true;
    }) as typeof process.stderr.write;
    try {
      parseArgs(['--serial', '/dev/ttyUSB0:left', '--serial', '/dev/ttyUSB0:right']);
    } finally {
      process.exit = origExit;
      process.stderr.write = origWrite;
    }
    assert.ok(exitCalls.includes(1), 'process.exit(1) should have been called');
    assert.ok(
      stderrCalls.some((m) => m.includes('duplicate serial path')),
      `stderr should mention duplicate path, got: ${JSON.stringify(stderrCalls)}`
    );
  });
});

test('env file: ~/.env.lool fills the environment; set variables win', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'lool-env-'));
  assert.equal(loadEnvFile({}, home), null);
  writeFileSync(path.join(home, '.env.lool'), 'export EVENTOR_API_KEY=key\nMEOS_PASSWORD=pw\n');
  const env: Record<string, string | undefined> = { MEOS_PASSWORD: 'set' };
  assert.equal(loadEnvFile(env, home), path.join(home, '.env.lool'));
  assert.deepEqual(env, { EVENTOR_API_KEY: 'key', MEOS_PASSWORD: 'set' });
});

describe('BridgeLifecycle reconnect', () => {
  test('a card removed mid-read reconnects once, not in a loop', async (t) => {
    const handle = openDatabase(':memory:');
    t.after(() => handle.close());
    let opens = 0;
    t.mock.method(SerialTransport.prototype, 'open', async () => {
      opens++;
    });
    t.mock.method(SerialTransport.prototype, 'close', async () => {});
    t.mock.method(SiMainStation.prototype, 'readCards', async () => {});
    // Like the real station, closing reports connectionChanged('closed').
    t.mock.method(SiMainStation.prototype, 'close', async function (this: SiMainStation) {
      this.emit('connectionChanged', 'closed');
    });
    const log = { info() {}, warn() {} };
    const app = { log, wsBroadcast() {}, bridgeState: 'closed' } as unknown as FastifyInstance;
    const bridge = new BridgeLifecycle(app, handle, 'node', '/dev/lool-test-no-reader');
    t.after(() => bridge.stop());

    await bridge.start();
    assert.equal(opens, 1);
    bridge.getStation()!.emit('error', new Error('card removed during read'));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(opens, 2, 'one reconnect after the error, then it stays open');
  });
});
