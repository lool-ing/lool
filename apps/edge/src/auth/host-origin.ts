// Authored for lool. Not ported from upstream.
//
// Which Host and Origin headers reach the server (GAP R21, ADR-0007).
//
// Host: the loopback names; with --allow-lan also this machine's interface
// addresses and its name (`hostname`, `hostname.local`). A DNS-rebinding
// name never matches, so a foreign page cannot read the API through it.
//
// Origin: the page's own origin (the same host:port as the allowed Host it
// was sent to), or a dev/e2e Vite server on loopback, whose proxy forwards
// the browser's Origin unchanged. Nothing else: not any private-IP origin.

import { hostname, networkInterfaces } from 'node:os';

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** Vite dev (5173), the e2e Vite (5174) and `vite preview` (4173). */
export const DEV_ORIGINS = LOOPBACK.flatMap((h) =>
  [5173, 5174, 4173].map((port) => `http://${h}:${port}`)
);

function interfaceHosts(): string[] {
  return Object.values(networkInterfaces()).flatMap((addrs) =>
    (addrs ?? []).map((a) => (a.family === 'IPv6' ? `[${a.address}]` : a.address))
  );
}

export interface HostGuard {
  /** The normalised host[:port] of an allowed Host header, else null. */
  allowedHost(hostHeader: string | undefined): string | null;
  /** True when `origin` is the page's own (allowed) host, or a dev server. */
  originAllowed(origin: string, hostHeader: string | undefined): boolean;
}

export function createHostGuard(allowLan: boolean): HostGuard {
  const names = new Set(LOOPBACK);
  if (allowLan) {
    const name = hostname().toLowerCase();
    names.add(name);
    names.add(`${name}.local`);
    for (const h of interfaceHosts()) names.add(h);
  }
  // Re-read the interfaces on a miss: an address DHCP hands out mid-event
  // works without a restart.
  const nameAllowed = (h: string): boolean =>
    names.has(h) || (allowLan && interfaceHosts().includes(h));

  const allowedHost = (hostHeader: string | undefined): string | null => {
    if (!hostHeader) return null;
    try {
      const u = new URL(`http://${hostHeader}`);
      return nameAllowed(u.hostname) ? u.host : null;
    } catch {
      return null;
    }
  };

  return {
    allowedHost,
    originAllowed(origin, hostHeader) {
      if (DEV_ORIGINS.includes(origin)) return true;
      const host = allowedHost(hostHeader);
      return host !== null && origin === `http://${host}`;
    },
  };
}
