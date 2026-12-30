// Authored for lool. Not ported from upstream.
//
// Module-scoped runes store for two things that may differ:
//   - the competition on screen (`id`, `value`): the workspace context for
//     every comp-scoped surface. It follows the URL and sticks, so
//     "Tävlingar" and Inställningar keep it.
//   - the competition the readers send to (`readerId`, `reader`): one value
//     for the whole server, kept in the `config` table.
//
// Opening a competition never moves the readers from another one (issue #37):
// view() only claims them when no competition has them, and set() is the
// operator's choice. The layout polls refreshReader(), so a switch made
// elsewhere shows on open screens.

import type { CompetitionDTO } from '@lool-ing/shared-types';
import {
  ApiError,
  claimActiveCompetition,
  getActiveCompetition,
  setActiveCompetition,
  clearActiveCompetition,
  listCompetitions,
} from '../api/client.ts';

let _activeId = $state<string | null>(null);
let _viewedId = $state<string | null>(null);
// False until the edge has let this computer claim or set (ADR-0007).
let _canSwitch = $state(false);
let _claiming = $state(0);
// A reader poll older than a later claim or switch is dropped.
let _readerVersion = 0;
let _list = $state<CompetitionDTO[]>([]);
let _initialized = $state(false);
// A list read older than a later read or write is dropped.
let _version = 0;

export const activeCompetition = {
  get id(): string | null {
    return _viewedId ?? _activeId;
  },
  get value(): CompetitionDTO | null {
    const id = _viewedId ?? _activeId;
    return _list.find((c) => c.id === id) ?? null;
  },
  get readerId(): string | null {
    return _activeId;
  },
  get reader(): CompetitionDTO | null {
    return _list.find((c) => c.id === _activeId) ?? null;
  },
  get canSwitch(): boolean {
    return _canSwitch;
  },
  /** A claim is on its way: who has the readers is not settled. */
  get claiming(): boolean {
    return _claiming > 0;
  },
  get list(): CompetitionDTO[] {
    return _list;
  },
  get initialized(): boolean {
    return _initialized;
  },
  /** Fetch the persisted active competition + the full list from the
   * backend and populate the store. Idempotent — second call is a no-op
   * if already populated. Call this from +layout.svelte $effect so every
   * page sees the same hydrated state on first paint. */
  async init(): Promise<void> {
    if (_initialized) return;
    try {
      const [active, listed] = await Promise.all([getActiveCompetition(), listCompetitions()]);
      _list = listed.competitions;
      _activeId = active.competition_id;
    } catch {
      // Network error on first paint — the StationCard's reconnect path
      // already shows the operator that the edge is unreachable. Leave
      // the store empty; init() can be retried later.
    } finally {
      _initialized = true;
    }
  },
  /** Refresh the list (e.g. after creating a new competition). Keeps
   * the current ids untouched. */
  async refreshList(): Promise<void> {
    const mine = ++_version;
    try {
      const listed = await listCompetitions();
      // Unchanged is left alone: nothing on screen re-runs for it.
      if (mine === _version && JSON.stringify(listed.competitions) !== JSON.stringify(_list))
        _list = listed.competitions;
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
   * the active one. */
  forget(competitionId: string): void {
    _list = _list.filter((c) => c.id !== competitionId);
    if (_activeId === competitionId) _activeId = null;
    if (_viewedId === competitionId) _viewedId = null;
  },
  /** The operator's choice: move the readers here. Throws on backend error
   * so the caller can surface it. */
  async set(competitionId: string): Promise<void> {
    await setActiveCompetition(competitionId);
    _readerVersion++;
    _canSwitch = true;
    _activeId = competitionId;
    _viewedId = competitionId;
    // If the new id is not in our cached list (e.g. created in another
    // tab + selected from a deep link), refresh so the pill can render
    // its name.
    if (!_list.some((c) => c.id === competitionId)) {
      await this.refreshList();
    }
  },
  /** Clear the active competition. Used by the home picker when the
   * operator explicitly wants no scope (rare; mostly for tests). */
  async clear(): Promise<void> {
    await clearActiveCompetition();
    _activeId = null;
  },
  /** A /competition/:id/... page is on screen. The edge gives it the readers
   * only if no competition has them. */
  async view(competitionId: string): Promise<void> {
    _viewedId = competitionId;
    if (!_list.some((c) => c.id === competitionId)) void this.refreshList();
    _claiming++;
    try {
      const claimed = await claimActiveCompetition(competitionId);
      _readerVersion++;
      _canSwitch = true;
      _activeId = claimed.competition_id;
    } catch (e) {
      // A helper's computer may not (ADR-0007); it only reads who has them.
      if (e instanceof ApiError && e.status === 403) _canSwitch = false;
      await this.refreshReader();
    } finally {
      _claiming--;
    }
  },
  /** Ask who has the readers now. */
  async refreshReader(): Promise<void> {
    const mine = _readerVersion;
    try {
      const { competition_id } = await getActiveCompetition();
      if (mine !== _readerVersion) return;
      const moved = competition_id !== _activeId;
      _activeId = competition_id;
      // Only for a move: this runs every 2 s.
      if (moved && competition_id !== null && !_list.some((c) => c.id === competition_id))
        await this.refreshList();
    } catch {
      // Soft fail — the next poll asks again.
    }
  },
};
