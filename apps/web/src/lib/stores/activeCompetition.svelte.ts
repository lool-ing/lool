// Authored for lool. Not ported from upstream.
//
// Module-scoped runes store for two things that may differ:
//   - the competition on screen (`id`, `value`): the workspace context for
//     every comp-scoped surface. The address decides it. A page without one
//     ("Tävlingar", Inställningar) keeps the one this tab showed last.
//   - the competition the readers send to (`readerId`, `reader`): one value
//     for the whole server, kept in the `config` table.
//
// Looking at a competition never moves the readers from another one (issue
// #37): view() only claims them when no competition has them, and set() is
// "Byt hit". The layout polls refreshReader(), so a switch made elsewhere
// shows on open screens.

import type { CompetitionDTO } from '@lool-ing/shared-types';
import {
  ApiError,
  claimActiveCompetition,
  getActiveCompetition,
  setActiveCompetition,
  clearActiveCompetition,
  listCompetitions,
} from '../api/client.ts';

/** Per tab, so a reload of Inställningar stays where it was. */
const KEPT_KEY = 'lool.viewedCompetition';
function loadKept(): string | null {
  try {
    return sessionStorage.getItem(KEPT_KEY);
  } catch {
    return null;
  }
}

// undefined until the edge has said; null is "no competition".
let _readerId = $state<string | null | undefined>(undefined);
/** The competition in the address, known to exist or not. */
let _onScreen = $state<string | null>(null);
/** The last one shown that the list has. */
let _kept = $state<string | null>(loadKept());
let _refused = $state(false);
let _claiming = $state(false);
/** The claim for the page on screen failed and may work next time. */
let _retry = false;
// A claim answered after another page came on screen is dropped, and so is
// a reader poll older than a later claim or switch.
let _page = 0;
let _readerVersion = 0;
let _list = $state<CompetitionDTO[]>([]);
let _initialized = $state(false);
/** The list has answered at least once; an empty one then means none exist. */
let _listed = false;
// A list read older than a later read or write is dropped.
let _version = 0;

/** Keep what is on screen once the list confirms it exists, drop it when the
 * list no longer does, and else take the readers' as the one to stay on. */
function keep(): void {
  // No list yet says nothing about what exists.
  if (!_listed) return;
  const listed = (id: string | null | undefined) => _list.some((c) => c.id === id);
  _kept = [_onScreen, _kept, _readerId].find(listed) ?? null;
  try {
    if (_kept === null) sessionStorage.removeItem(KEPT_KEY);
    else sessionStorage.setItem(KEPT_KEY, _kept);
  } catch {
    // No storage: a reload starts from the readers' competition.
  }
}

async function readers(competitionId: string | null): Promise<void> {
  const moved = competitionId !== _readerId;
  _readerId = competitionId;
  keep();
  // Only for a move: the poll runs every 2 s.
  if (moved && competitionId !== null && !_list.some((c) => c.id === competitionId))
    await activeCompetition.refreshList();
}

async function claim(competitionId: string): Promise<void> {
  const page = _page;
  try {
    const claimed = await claimActiveCompetition(competitionId);
    if (page !== _page) return;
    _retry = false;
    _refused = false;
    _readerVersion++;
    await readers(claimed.competition_id);
  } catch (e) {
    if (page !== _page) return;
    // A helper's computer may not (ADR-0007). Another 4xx will not come
    // right by asking again.
    _refused = e instanceof ApiError && e.status === 403;
    _retry = !(e instanceof ApiError && e.status < 500);
  }
}

async function readReader(): Promise<void> {
  const mine = _readerVersion;
  try {
    const { competition_id } = await getActiveCompetition();
    if (mine === _readerVersion) await readers(competition_id);
  } catch {
    // Soft fail — the next poll asks again.
  }
}

export const activeCompetition = {
  get id(): string | null {
    return _onScreen ?? _kept;
  },
  get value(): CompetitionDTO | null {
    const id = _onScreen ?? _kept;
    return _list.find((c) => c.id === id) ?? null;
  },
  get readerId(): string | null | undefined {
    return _readerId;
  },
  get reader(): CompetitionDTO | null {
    return _list.find((c) => c.id === _readerId) ?? null;
  },
  /** False once the edge has said this computer may not move the readers. */
  get canSwitch(): boolean {
    return !_refused;
  },
  /** The claim for this page is on its way: who has the readers is not settled. */
  get claiming(): boolean {
    return _claiming;
  },
  get list(): CompetitionDTO[] {
    return _list;
  },
  get initialized(): boolean {
    return _initialized;
  },
  /** Read the competition list and who has the readers. Idempotent — second
   * call is a no-op. Call this from +layout.svelte $effect so every page sees
   * the same hydrated state on first paint. */
  async init(): Promise<void> {
    if (_initialized) return;
    // Both soft-fail: the StationCard already shows an unreachable edge.
    await this.refreshList();
    await readReader();
    _initialized = true;
  },
  /** Refresh the list (e.g. after creating a new competition). */
  async refreshList(): Promise<void> {
    const mine = ++_version;
    try {
      const listed = await listCompetitions();
      if (mine !== _version) return;
      // Unchanged is left alone: nothing on screen re-runs for it.
      if (JSON.stringify(listed.competitions) !== JSON.stringify(_list))
        _list = listed.competitions;
      _listed = true;
      keep();
    } catch {
      // Soft fail — old list stays visible.
    }
  },
  /** Put a competition the backend just returned into the cached list (a
   * start, reset or undo), so the screen shows it without a list refetch
   * that may fail. */
  update(competition: CompetitionDTO): void {
    // Only a row that is there: a read still on its way may bring it.
    if (_list.some((c) => c.id === competition.id)) _version++;
    _list = _list.map((c) => (c.id === competition.id ? competition : c));
  },
  /** Drop a deleted competition; the backend has already cleared it as
   * the readers' one. */
  forget(competitionId: string): void {
    _list = _list.filter((c) => c.id !== competitionId);
    if (_readerId === competitionId) _readerId = null;
    if (_kept === competitionId) _kept = null;
    keep();
  },
  /** "Byt hit": move the readers, not what is on screen. Throws on backend
   * error so the caller can surface it. */
  async set(competitionId: string): Promise<void> {
    await setActiveCompetition(competitionId);
    _retry = false;
    _refused = false;
    _readerVersion++;
    await readers(competitionId);
  },
  /** Leave the readers with no competition. */
  async clear(): Promise<void> {
    await clearActiveCompetition();
    _readerVersion++;
    _readerId = null;
  },
  /** The address changed; null is a page without a competition. The edge
   * gives a competition the readers only if no other has them. */
  async view(competitionId: string | null): Promise<void> {
    _onScreen = competitionId;
    const page = ++_page;
    _retry = false;
    _claiming = competitionId !== null;
    keep();
    if (competitionId === null) return;
    if (!_list.some((c) => c.id === competitionId)) void this.refreshList();
    await claim(competitionId);
    // Refused or failed: ask who has them instead.
    if (page === _page && (_refused || _retry)) await readReader();
    if (page === _page) _claiming = false;
  },
  /** Poll who has the readers, after trying a failed claim again. */
  async refreshReader(): Promise<void> {
    if (_retry && _onScreen !== null) await claim(_onScreen);
    await readReader();
  },
};
