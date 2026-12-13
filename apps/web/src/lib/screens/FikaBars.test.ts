// Authored for lool. Not ported from upstream.
//
// The fika board as bars (ADR-0019): one row per guest, most eaten first,
// a segment per item with its icon and count, widths against the leader.

import { describe, it, expect, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { FIKA_ITEMS, type FikaBoardDTO, type FikaItem } from '@lool-ing/shared-types';
import FikaBars from './FikaBars.svelte';

const counts = (c: Partial<Record<FikaItem, number>>) =>
  Object.fromEntries(FIKA_ITEMS.map((i) => [i, c[i] ?? 0])) as Record<FikaItem, number>;
const guest = (id: string, name: string, c: Partial<Record<FikaItem, number>>) => {
  const all = counts(c);
  return {
    competitor_id: id,
    name,
    counts: all,
    total: Object.values(all).reduce((a, b) => a + b, 0),
  };
};

describe('FikaBars', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
  });
  const show = (board: FikaBoardDTO) => {
    component = mount(FikaBars, { target: document.body, props: { board } });
    flushSync();
  };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="fika-row"]')];

  it('orders by total, then name, whatever order the board has', () => {
    show({
      items: FIKA_ITEMS,
      guests: [
        guest('a', 'Ada Prov', { grot: 1 }),
        guest('b', 'Bo Prov', { glogg: 2, pepparkaka: 3 }),
        guest('c', 'Ceci Prov', { lussebulle: 1 }),
      ],
    });
    expect(rows().map((r) => r.dataset['id'])).toEqual(['b', 'a', 'c']);
    expect(rows()[0]!.textContent).toContain('5');
  });

  it("a bar as long as the guest's share of the leader, each item by its count", () => {
    show({
      items: FIKA_ITEMS,
      guests: [
        guest('a', 'Ada Prov', { pepparkaka: 100 }),
        guest('b', 'Bo Prov', {
          pepparkaka: 1,
          grot: 1,
          glogg: 1,
          mandlar_russin: 1,
          lussebulle: 1,
        }),
      ],
    });
    const bar = (i: number) => rows()[i]!.querySelector<HTMLElement>('[data-testid="fika-bar"]')!;
    expect(bar(0).style.width).toBe('100%');
    // Five kinds of one each is still 5 of 100, however many labels.
    expect(bar(1).style.width).toBe('5%');
    const segs = [...rows()[1]!.querySelectorAll<HTMLElement>('[data-testid="fika-seg"]')];
    expect(segs.map((s) => s.dataset['item'])).toEqual([...FIKA_ITEMS]);
    expect(segs.map((s) => s.style.flexGrow)).toEqual(['1', '1', '1', '1', '1']);
    const ada = rows()[0]!.querySelector<HTMLElement>('[data-testid="fika-seg"]')!;
    expect(ada.querySelector('img')!.getAttribute('src')).toBe('/fika/pepparkaka.webp');
    expect(ada.querySelector('img')!.getAttribute('alt')).toBe('Pepparkakor');
    expect(ada.textContent).toContain('100');
  });
});
