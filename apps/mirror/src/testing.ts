// Authored for lool. Not ported from upstream.
//
// Test helpers: plain node:http requests, so a test can trap
// globalThis.fetch while it talks to the server.

import { request } from 'node:http';

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export function req(
  port: number,
  method: string,
  path: string,
  body?: string,
  headers: Record<string, string> = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text })
      );
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

export const json = (r: Reply): unknown => JSON.parse(r.body);
