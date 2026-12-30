// Authored for lool. Not ported from upstream.
//
// Module-scoped runes store for two things that may differ:
//   - the competition on screen (`id`, `value`): what every comp-scoped
//     surface shows and acts on. The address decides it, at once. A page
//     without one ("Tävlingar", Inställningar) keeps the last one this tab
//     showed. `value` is null until the list has it: act on that, not on `id`.
//   - the competition the readers send to (`readerId`, `reader`): one value
//     for the whole server, kept in the `config` table.
//
// Looking at a competition never moves the readers from another one (issue
// #37). They move by set() ("Byt hit"), or when a competition is opened and
// none has them. All requests about the readers run one at a time, so an
// answer is never older than the one before it.

import type { CompetitionDTO } from '@lool-ing/shared-types';
import {
  ApiError,
  claimActiveCompetition,
  getActiveCompetition,
  setActiveCompetition,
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

/** The competition in the address. */
let _address = $state<string | null>(null);
/** Shown last, and not yet in a list: just created, unknown, or from before a reload. */
let _pending = $state<string | null>(loadKept());
/** The last one shown that the list has. null: it was deleted, and nothing
 * takes its place. undefined: none yet, so the readers' one may be it. */
let _kept = $state<string | null | undefined>(undefined);
/** null until the list has answered. */
let _list = $state<CompetitionDTO[] | null>(null);
// A list read older than a later read or write is dropped.
let _version = 0;
/** The newest list request on its way: the polls wait for a slow one. */
let _listing: Promise<void> | null = null;
/** undefined until the edge has said; null is "no competition". */
let _readerId = $state<string | null | undefined>(undefined);
/** Failed reads of it in a row. */
let _failures = $state(0);
/** May this computer move the readers (ADR-0007)? undefined until a claim has said. */
let _maySwitch = $state<boolean | undefined>(undefined);
/** The last request about the readers, and the sync that waits for its turn. */
let _queue: Promise<unknown> = Promise.resolve();
let _waiting: Promise<void> | null = null;

const row = (id: string | null | undefined): CompetitionDTO | null =>
  _list?.find((c) => c.id === id) ?? null;

/** Settle what a page without a competition in its address shows. */
function keep(): void {
  if (row(_pending)) {
    _kept = _pending;
    _pending = null;
  }
  if (_list !== null && _kept && !row(_kept)) _kept = null;
  if (_pending === null && _kept === undefined && row(_readerId)) _kept = _readerId;
  try {
    const id = _pending ?? _kept;
    if (id) sessionStorage.setItem(KEPT_KEY, id);
    else sessionStorage.removeItem(KEPT_KEY);
  } catch {
    // No storage: a reload starts from the readers' competition.
  }
}

function queued(job: () => Promise<void>): Promise<void> {
  const run = _queue.then(job);
  _queue = run.catch(() => {});
  return run;
}

/** The answer to a claim or a switch: who has the readers. A 403 holds until
 * a reload; any other failure says nothing, so the switch is offered. */
async function answerOf(request: Promise<{ competition_id: string }>): Promise<string> {
  try {
    const { competition_id } = await request;
    _maySwitch = true;
    return competition_id;
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) _maySwitch = false;
    else _maySwitch ??= true;
    throw e;
  }
}

/** Ask who has the readers. The competition in the address takes them when
 * none has; the first claim also says whether this computer may. */
async function readReaders(): Promise<void> {
  _waiting = null;
  try {
    let { competition_id: reader } = await getActiveCompetition();
    if (reader !== null) {
      _readerId = reader;
      _failures = 0;
    }
    const id = _address;
    // Not for one the list has said does not exist.
    const exists = id !== null && id === (_pending ?? _kept);
    if (exists && (_maySwitch === undefined || (_maySwitch && reader === null)))
      reader = await answerOf(claimActiveCompetition(id)).catch(() => reader);
    _readerId = reader;
    _failures = 0;
    keep();
  } catch {
    // The last answer stays; the next poll asks again.
    _failures++;
  }
}

async function readList(): Promise<void> {
  const mine = ++_version;
  try {
    const { competitions } = await listCompetitions(AbortSignal.timeout(20_000));
    if (mine !== _version) return;
    // Unchanged is left alone: nothing on screen re-runs for it.
    if (JSON.stringify(competitions) !== JSON.stringify(_list)) _list = competitions;
    // Opened before this list was asked for, and not in it: it does not exist.
    if (!row(_pending)) _pending = null;
    keep();
  } catch {
    // Soft fail — old list stays visible, the next poll asks again.
  }
}

export const activeCompetition = {
  get id(): string | null {
    return _address ?? _pending ?? _kept ?? null;
  },
  get value(): CompetitionDTO | null {
    return row(this.id);
  },
  get readerId(): string | null | undefined {
    return _readerId;
  },
  get reader(): CompetitionDTO | null {
    return row(_readerId);
  },
  /** Two reads in a row have failed (one alone is no news): `readerId` may be
   * old, so do not say that the readers are here. */
  get readerLost(): boolean {
    return _failures > 1;
  },
  get canSwitch(): boolean | undefined {
    return _maySwitch;
  },
  get list(): CompetitionDTO[] {
    return _list ?? [];
  },
  /** False while the list or the readers may still say which one to show. */
  get settled(): boolean {
    return _list !== null && _pending === null && (_kept !== undefined || _readerId === null);
  },
  /** Refresh the list now (e.g. after creating a new competition). */
  refreshList(): Promise<void> {
    const mine = readList().finally(() => {
      if (_listing === mine) _listing = null;
    });
    return (_listing = mine);
  },
  /** Refresh the list on a timer: joins the request on its way, so that two
   * timers do not keep dropping each other's answers. */
  pollList(): Promise<void> {
    return _listing ?? this.refreshList();
  },
  /** Put a competition the backend just returned into the cached list (a
   * start, reset or undo), so the screen shows it without a list refetch
   * that may fail. */
  update(competition: CompetitionDTO): void {
    // Only a row that is there: a read still on its way may bring it.
    if (!row(competition.id)) return;
    _version++;
    _list = _list!.map((c) => (c.id === competition.id ? competition : c));
  },
  /** Drop a deleted competition; the backend has already cleared it as
   * the readers' one. */
  forget(competitionId: string): void {
    _version++;
    _list = _list?.filter((c) => c.id !== competitionId) ?? null;
    if (_readerId === competitionId) _readerId = null;
    keep();
  },
  /** "Byt hit": move the readers, not what is on screen. Throws on backend
   * error so the caller can surface it. */
  set(competitionId: string): Promise<void> {
    return queued(async () => {
      _readerId = await answerOf(setActiveCompetition(competitionId));
      _failures = 0;
    });
  },
  /** The address changed; null is a page without a competition. */
  view(competitionId: string | null): Promise<void> {
    const opened = competitionId !== _address;
    _address = competitionId;
    if (competitionId !== null) {
      _pending = competitionId;
      // A list asked for before this was opened says nothing about it.
      if (opened && !row(competitionId)) _listing = null;
      // None had them; this page asks for them, so that may be over.
      if (_readerId === null && _maySwitch !== false) _readerId = undefined;
    }
    keep();
    return this.refreshReader();
  },
  /** Ask again who has the readers, and for the list when it lacks one that
   * is needed. The layout polls this. */
  async refreshReader(): Promise<void> {
    if (_list === null || _pending !== null || (_readerId && !row(_readerId))) void this.pollList();
    await Promise.all([_listing, (_waiting ??= queued(readReaders))]);
  },
};
