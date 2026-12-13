// Authored for lool. Not ported from upstream.
//
// PrinterSink that writes one JSON line per print() to stdout. Works
// without a /dev/usb/lp0; the real ESC/POS driver sits behind the same
// interface.
//
// Line shape (anything that parses the output depends on it):
//   { "kind": "print", "schema_version": 1, "template": "...",
//     "competition_id": "...", "card_number": <n>, "data": {...} }
//
// snake_case at the I/O boundary, including the kind +
// schema_version envelope fields. The `out` injection lets tests capture
// the emit without monkey-patching process.stdout.

import type { PrinterSink, PrintEnvelope } from './sink.ts';

export interface CreateStdoutPrinterSinkOpts {
  /** Override the line writer (tests). Defaults to process.stdout.write
   * + a trailing newline. */
  out?: (line: string) => void;
}

export function createStdoutPrinterSink(opts: CreateStdoutPrinterSinkOpts = {}): PrinterSink {
  const out = opts.out ?? ((line: string) => process.stdout.write(line + '\n'));
  return {
    async isPrinterConnected(): Promise<boolean> {
      return true;
    },
    async print(envelope: PrintEnvelope): Promise<void> {
      out(
        JSON.stringify({
          kind: 'print',
          schema_version: 1,
          template: envelope.template,
          competition_id: envelope.competition_id,
          card_number: envelope.card_number,
          data: envelope.data,
        })
      );
    },
  };
}
