// Authored for lool. Not ported from upstream.
//
// "Ny tävling" asks for the level (ADR-0012): the from-wizard request carries it,
// so the edge can store it before the courses import.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));

const { default: NewCompetitionWizard } = await import('./NewCompetitionWizard.svelte');

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
  flushSync();
};
const byId = <T extends HTMLElement>(id: string): T =>
  document.querySelector<T>(`[data-testid="${id}"]`)!;
const type = (id: string, value: string): void => {
  const el = byId<HTMLInputElement>(id);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('wizard level (ADR-0012)', () => {
  let component: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (component) void unmount(component);
    component = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const choose = (id: string, value: string): void => {
    const select = byId<HTMLSelectElement>(id);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const fetchFromEventor = async (): Promise<void> => {
    type('wiz-evqs-input', '7');
    await settle();
    byId<HTMLButtonElement>('wiz-evqs-fetch').click();
    await settle();
  };

  const create = async (
    level: string | null,
    eventor?: { level: string | null; distance: string | null }
  ): Promise<Record<string, unknown>> => {
    sessionStorage.clear();
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/competitions/from-wizard') {
        bodies.push(JSON.parse(init!.body as string));
        return new Response(JSON.stringify({ competition_id: 'c1', kind: 'CourseData' }), {
          status: 201,
        });
      }
      if (url === '/api/eventor/events/7') {
        return new Response(
          JSON.stringify({ eventId: 7, name: 'Test', startDate: '2026-05-19', ...eventor }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    type('wiz-name', 'Test');
    type('wiz-date', '2026-05-19');
    if (level !== null) choose('wiz-level', level);
    if (eventor) await fetchFromEventor();
    await settle();
    byId<HTMLButtonElement>('wiz-next').click();
    await settle();
    const xml =
      '<CourseData xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0"></CourseData>';
    await vi.waitFor(() => expect(byId('drop-zone-input')).not.toBeNull());
    const input = byId<HTMLInputElement>('drop-zone-input');
    Object.defineProperty(input, 'files', {
      value: [new File([xml], 'course.xml', { type: 'text/xml' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    await vi.waitFor(() => expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(false));
    byId<HTMLButtonElement>('wiz-start').click();
    await settle();
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    return bodies[0]!;
  };

  it('sends the chosen level', async () => {
    expect((await create('niva2')).level).toBe('niva2');
  });

  it('sends null when no level is chosen', async () => {
    expect((await create(null)).level).toBeNull();
  });

  it('preselects level and distance from the Eventor event', async () => {
    const body = await create(null, { level: 'traning', distance: 'sprint' });
    expect(body.level).toBe('traning');
    expect(body.distance).toBe('sprint');
  });

  it('leaves no level or distance when Eventor says neither', async () => {
    const body = await create('niva2', { level: null, distance: null });
    expect(body.level).toBeNull();
    expect(body.distance).toBeNull();
  });

  it('explains the levels (SOFT TR 3.3.1)', async () => {
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    expect(document.body.textContent).toContain('TR 3.3.1');
  });

  it('waits for the Eventor answer before Nästa, so it cannot change a level unseen', async () => {
    sessionStorage.clear();
    global.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    type('wiz-name', 'Test');
    type('wiz-date', '2026-05-19');
    await settle();
    expect(byId<HTMLButtonElement>('wiz-next').disabled).toBe(false);
    await fetchFromEventor();
    expect(byId<HTMLButtonElement>('wiz-next').disabled).toBe(true);
  });

  it.each(['wiz-level', 'wiz-distance'])('asks before dropping a choice in %s', async (id) => {
    sessionStorage.clear();
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    choose(id, id === 'wiz-level' ? 'niva3' : 'lang');
    await settle();
    byId('wizard-scrim').click();
    await settle();
    expect(byId('wizard-discard-confirm')).not.toBeNull();
    sessionStorage.clear();
  });

  it('creates the competition without a course file', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/competitions/from-wizard') {
        bodies.push(JSON.parse(init!.body as string));
        return new Response(JSON.stringify({ competition_id: 'c1', kind: null }), {
          status: 201,
        });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    type('wiz-name', 'Gissa tiden');
    type('wiz-date', '2026-12-12');
    await settle();
    byId<HTMLButtonElement>('wiz-next').click();
    await settle();
    expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(false);
    byId<HTMLButtonElement>('wiz-start').click();
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.name).toBe('Gissa tiden');
    expect(bodies[0]).not.toHaveProperty('xml_file');
    // Creating never moves the readers: opening the new competition does, and
    // only when no other has them (issue #37).
    await settle();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).not.toContain(
      '/api/sessions/active-competition'
    );
  });

  it('Skapa tävling waits while a chosen file is read', async () => {
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    type('wiz-name', 'Gissa tiden');
    type('wiz-date', '2026-12-12');
    await settle();
    byId<HTMLButtonElement>('wiz-next').click();
    await settle();
    const xml =
      '<CourseData xmlns="http://www.orienteering.org/datastandard/3.0" iofVersion="3.0"></CourseData>';
    const input = byId<HTMLInputElement>('drop-zone-input');
    Object.defineProperty(input, 'files', {
      value: [new File([xml], 'course.xml', { type: 'text/xml' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(true);
    await settle();
    expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(false);
  });

  it('a rejected file can be removed, and the competition created without one', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/competitions/from-wizard') {
        bodies.push(JSON.parse(init!.body as string));
        return new Response(JSON.stringify({ competition_id: 'c1', kind: null }), {
          status: 201,
        });
      }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    type('wiz-name', 'Gissa tiden');
    type('wiz-date', '2026-12-12');
    await settle();
    byId<HTMLButtonElement>('wiz-next').click();
    await settle();
    const input = byId<HTMLInputElement>('drop-zone-input');
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'anmalda.csv', { type: 'text/csv' })],
    });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(true);
    byId<HTMLButtonElement>('wiz-file-remove').click();
    await settle();
    expect(byId<HTMLButtonElement>('wiz-start').disabled).toBe(false);
    byId<HTMLButtonElement>('wiz-start').click();
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty('xml_file');
  });

  it('keeps the chosen level in the draft, as name and date', async () => {
    sessionStorage.clear();
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    choose('wiz-level', 'niva3');
    choose('wiz-distance', 'lang');
    await settle();
    void unmount(component);
    document.body.innerHTML = '';
    component = mount(NewCompetitionWizard, { target: document.body });
    await settle();
    expect(byId<HTMLSelectElement>('wiz-level').value).toBe('niva3');
    expect(byId<HTMLSelectElement>('wiz-distance').value).toBe('lang');
    sessionStorage.clear();
  });
});
