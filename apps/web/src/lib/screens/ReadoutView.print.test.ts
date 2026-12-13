// Authored for lool. Not ported from upstream.
//
// Print in the readout prints the shown read again, also with auto-print on:
// the edge printed it once by itself, the operator asks for one more.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/competition/c1/readout') },
}));
const { goto } = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => ({ goto }));

const { default: ReadoutView } = await import('./ReadoutView.svelte');

function row(name: string, seq: number) {
  return {
    event_time_ms: 1_778_749_200_000 + seq,
    local_seq: seq,
    card_number: 1000 + seq,
    card_type: 'SI10',
    competitor_id: `id-${seq}`,
    competitor_name: name,
    status: 'OK',
    unmatched: false,
    punches: [],
    finish_seconds_in_half_day: null,
    finish_half_day: null,
    start_seconds_in_half_day: null,
    start_half_day: null,
    card_holder_hint: null,
    hired_card_open: null,
    missing_codes: [],
    extra_codes: [],
    out_of_order_codes: [],
    expected_codes: [],
    manual_status: null,
    start_time_ms: null,
    elapsed_time_ms: null,
    missing_start: false,
    suggested_start_ms: null,
    suggested_start_offset_ms: null,
    finish_ms: null,
    late_start_ms: null,
    early_start_ms: null,
    first_last: { start: null, finish: null },
    start_source: null,
    manual_finish_ms: null,
    manual_finish_reason: null,
    manual_punches: [],
    time_addition_min: 0,
    time_addition_reason: null,
    class_place: null,
    class_behind_leader_ms: null,
    class_finished_count: 0,
    class_starters_count: 1,
  };
}

const readoutBody = (name: string, seq: number) => ({
  competition_id: 'c1',
  active: true,
  current_read: row(name, seq),
  history: [row(name, seq)],
  pending_unknown_cards: [],
  voided_codes: [],
  clock_offset_min: 120,
});

let sockets: FakeWebSocket[];
let posts: string[];

class FakeWebSocket {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose = null;
  onerror = null;
  constructor() {
    sockets.push(this);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  send(): void {}
  close(): void {}
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
};

describe('ReadoutView — print with auto-print on', () => {
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    goto.mockClear();
    sockets = [];
    posts = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      if (init?.method === 'POST' && url.endsWith('/print-receipt')) {
        posts.push(String(init.body));
        return json({ queued: true, queue_position: 0 });
      }
      if (url.endsWith('/radio/status')) return json({ settings: { enabled: false } });
      if (url.endsWith('/readout')) return json(readoutBody('Anna Ek', 1));
      if (url.endsWith('/c1/competitors')) return json({ competitors: [] });
      if (url.endsWith('/api/competitions/c1'))
        return json({
          competition: {
            id: 'c1',
            name: 'C',
            date: '2026-05-14',
            receipt_template: 'classic',
            auto_print: true,
          },
          classes: [],
          courses: [],
        });
      return json({ hit: false, suggestions: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('one click on Print sends exactly one print request', async () => {
    component = mount(ReadoutView, { target: document.body, props: { competitionId: 'c1' } });
    await settle();
    const button = document.querySelector<HTMLButtonElement>('[data-testid="print-btn"]')!;
    expect(button.disabled).toBe(false);
    button.click();
    await settle();
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!)).toMatchObject({ competitor_id: 'id-1' });
  });
});
