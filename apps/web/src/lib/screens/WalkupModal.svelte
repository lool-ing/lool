<!--
  Authored for lool. Not ported from upstream.

  WalkupModal — overlay-on-readout walk-up registration.
  Mounted by ReadoutView when ?walkup=<cardNumber> is present in the
  URL. There is NO standalone /walkup route file.

  Form:
   - Namn (required, min 2, autofocus)
   - Klubb (optional, ClubAutocomplete)
   - Klass (required, select from props.classes)
   - Bricka (pre-filled from props.cardNumber, editable, int ≥ 1)
   - Consent (checkbox, unticked until the secretary confirms —
     decided 2026-10-10)
   - Födelseår (optional, filled from Eventor) and the fee to pay (SOFT
     TR 4.12.4, 4.12.6; screens/fees.ts, the same rule the edge records).
     In an open class the birth year decides the youth fee.

  On Spara: POST /api/competitors with consent: true AND
  consent_status='explicit' (matches schema default). On 201 →
  goto(/competition/<id>/readout) which strips the ?walkup param so
  the overlay unmounts naturally. On 409 'card_taken' → banner with a
  "Korrigera bricka" affordance that re-submits with
  replace_card_for_competitor_id (route).

  Avbryt / Esc → same goto, no POST. The Esc binding is owned by
  ReadoutView so we don't duplicate it here.

  Before the form: "Är det någon som är anmäld?" (EnteredRunnerStep). An
  entered runner who reads out with a new card gets the card on their
  entry (onRebound reports it so the parent can offer undo); only a runner
  who is not entered continues to the form.

  Notes:
  - overlay-on-readout, no /walkup route
-->
<script lang="ts">
  import { resolve } from '$app/paths';
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    createCompetitor,
    getFees,
    hasResultOf,
    listCompetitors,
    lookupEventorBySiCard,
    replaceCard,
    type FeesResponse,
  } from '#lib/api/client.ts';
  import { parseBirthYear, walkupFee } from '#lib/screens/fees.ts';
  import { t } from '#lib/i18n/index.ts';
  import { userMessage } from '#lib/api/userMessage.ts';
  import Button from '#lib/ui/Button.svelte';
  import Field from '#lib/ui/Field.svelte';
  import Input from '#lib/ui/Input.svelte';
  import HiredContactFields from '#lib/components/HiredContactFields.svelte';
  import Select from '#lib/ui/Select.svelte';
  import SmartRunnerSearch from '#lib/components/SmartRunnerSearch.svelte';
  import SmartClubSearch from '#lib/components/SmartClubSearch.svelte';
  import EnteredRunnerStep from '#lib/components/EnteredRunnerStep.svelte';
  import { eventorFullName } from '#lib/components/runnerName.ts';
  import type { CardRebind } from '#lib/api/client.ts';
  import { emailValid, phoneValid, type EventorClubSuggestion } from '@lool-ing/shared-types';
  import { ApiError, getCompetitor } from '#lib/api/client.ts';
  import type {
    ClassDTO,
    CompetitorDTO,
    EventorLookupHit,
    EventorLookupMany,
    EventorLookupCandidate,
    EventorNameSuggestion,
  } from '@lool-ing/shared-types';

  interface Props {
    cardNumber: number;
    competitionId: string;
    classes: ClassDTO[];
    /** Optional SI card firmware-side name hint. When non-null, pre-fills
     * the name field so the operator only confirms instead of re-typing.
     * Empty string is treated the same as null. */
    cardHolderHint?: string | null;
    /** Optional Eventor-cache pre-fill (the result
     * of `lookupEventorBySiCard(cardNumber)`). When `hit: true`, the name
     * AND klubb fields populate from this — wins over `cardHolderHint`.
     * When null OR `hit: false`, the
     * cardHolderHint fallback applies.
     * Also accepts EventorLookupMany — when hit: 'many', the
     * picker auto-opens so the operator chooses the correct person. When
     * hit: true and alternatives > 0, a +N andra chip appears. */
    eventorHint?: EventorLookupHit | EventorLookupMany | null;
    /** Parent-driven close callback. When
     * supplied (RegistrationView), `close()` calls
     * this INSTEAD of `goto(/readout)` so the parent can drive
     * auto-advance to the next queued card without a router round-trip.
     * When null (v1 /readout path), close() falls back to the
     * existing `goto(/competition/<id>/readout)` URL-strip behavior. */
    /** Close handler. The `saved` arg lets the parent distinguish a
     * successful save (true) from Avbryt (false). RegistrationView then
     * keeps the cancelled card on the desk so it can be opened again.
     * A save of a new runner also passes who was saved and in which class,
     * so the parent can say so. */
    onClose?: ((saved: boolean, runner?: { name: string; className: string }) => void) | null;
    /** An entered runner got this card instead (the "anmäld?" step). */
    onRebound?: ((r: CardRebind) => void) | null;
  }

  let {
    cardNumber,
    competitionId,
    classes,
    cardHolderHint = null,
    eventorHint = null,
    onClose = null,
    onRebound = null,
  }: Props = $props();

  /** 'entered' first: is the runner already entered? Then the form. */
  let step = $state<'entered' | 'form'>('entered');
  /** False once this modal is gone (Avbryt, the parent moved on): a
   * replacement that answers later must not close the next card's modal. */
  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });
  function onReboundDone(r: CardRebind): void {
    onRebound?.(r);
    if (mounted) close(true);
  }

  const fullName = eventorFullName;

  // --- form state -----------------------------------------------------------
  // Pre-fill name from Eventor cache when available (wins nuance),
  // otherwise from the SI card's card_holder field when the firmware
  // carried one (rental fleet cards usually didn't; personal cards often
  // did). Operator can still edit before submit.
  function initialName(): string {
    if (eventorHint && eventorHint.hit === true) {
      return fullName(eventorHint);
    }
    if (cardHolderHint && cardHolderHint.length > 0) return cardHolderHint;
    return '';
  }
  function initialClub(): string {
    if (eventorHint && eventorHint.hit === true && eventorHint.club_name) {
      return eventorHint.club_name;
    }
    return '';
  }
  let name = $state(initialName());
  let club = $state(initialClub());
  /** Federation club_id once a club is locked — either via the SmartClubSearch
   * picker, via an Eventor name pick that carried a club, or via the
   * card-scan eventorHint. When non-null, SmartRunnerSearch narrows its
   * FTS5 query to this club (drowns-by-rank fix for common names).
   * Cleared when the operator types freely into Klubb. */
  let selectedClubId = $state<number | null>(null);

  // +N andra chip state.
  // When the Eventor lookup resolves to hit: true with alternatives > 0,
  // the chip shows "+N andra" beside the pre-filled name. When the result
  // is hit: 'many' (same-competition shared card), the picker auto-opens
  // so the operator must disambiguate before continuing.
  let showAlternativesPicker = $state(
    untrack(() => eventorHint?.hit === 'many')
  );
  let alternativesCandidates = $state<EventorLookupCandidate[]>(
    untrack(() => {
      if (eventorHint?.hit === 'many') return eventorHint.candidates;
      if (eventorHint?.hit === true && eventorHint.alternatives > 0) return eventorHint.allCandidates;
      return [];
    })
  );

  // When eventorHint arrives asynchronously after mount (the parent
  // ReadoutView fetches the lookup in an $effect), reflect the cached
  // values into the form state as long as the operator hasn't already
  // typed something. This makes the late-arriving hit "win" over the
  // empty initial state without clobbering operator edits.
  $effect(() => {
    if (eventorHint && eventorHint.hit === true) {
      if (name.trim() === '') {
        name = fullName(eventorHint);
      }
      if (club.trim() === '' && eventorHint.club_name) {
        club = eventorHint.club_name;
      }
      if (selectedClubId === null && eventorHint.club_id !== null) {
        selectedClubId = eventorHint.club_id;
      }
      if (eventorFillNote === null) eventorFillNote = t('walk.eventor.fill');
      // Update candidates list when hint arrives asynchronously.
      if (eventorHint.alternatives > 0 && alternativesCandidates.length === 0) {
        alternativesCandidates = eventorHint.allCandidates;
      }
    } else if (eventorHint && eventorHint.hit === 'many') {
      // Same-competition shared card → auto-open picker.
      showAlternativesPicker = true;
      alternativesCandidates = eventorHint.candidates;
    }
  });
  // --- a runner entered already ------------------------------------------
  // ADR-0011 rule 1: before the save, say that the person picked from
  // Eventor is entered already, and offer the new card for that entry
  // instead of a second competitor. The same Eventor person when the entry
  // has one, else the same name (also the old "Family, Given" form) and club.
  let alreadyEntered = $state<CompetitorDTO | null>(null);
  /** The check is out: Spara waits for it, so no second entry slips by. */
  let checking = $state(false);
  let checks = 0;
  /** The Eventor person the form was last filled with. */
  let picked: Parameters<typeof checkEntered>[0] | null = null;
  /** The operator picked that person; a card hit alone is not a choice. */
  let chosen = false;
  const norm = (s: string | null) => (s ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('sv');
  async function checkEntered(p: {
    person_id: number;
    given_name: string;
    family_name: string;
    club_name: string | null;
  }): Promise<void> {
    picked = p;
    const mine = ++checks;
    alreadyEntered = null;
    checking = true;
    try {
      const { competitors } = await listCompetitors(competitionId);
      if (mine !== checks) return;
      const names = [fullName(p), `${p.family_name}, ${p.given_name}`].map(norm);
      const byName = competitors.filter(
        (c) =>
          c.eventor_person_id == null &&
          names.includes(norm(c.name)) &&
          norm(c.club) === norm(p.club_name)
      );
      alreadyEntered =
        competitors.find((c) => c.eventor_person_id === p.person_id) ??
        (byName.length === 1 ? byName[0]! : null);
    } catch {
      // Soft fail: the form still saves.
    } finally {
      if (mine === checks) checking = false;
    }
  }
  /** Only for the person the form names: a hint for someone else, after
   * the operator typed or picked another, offers nobody's entry. */
  function checkIfNamed(p: Parameters<typeof checkEntered>[0]): void {
    // A card hit never replaces a namesake the operator picked.
    const who = chosen && picked !== null ? picked : p;
    if (named(who)) void checkEntered(who);
  }
  const named = (p: { given_name: string; family_name: string }): boolean =>
    norm(name) === norm(fullName(p));
  $effect(() => {
    const h = eventorHint;
    if (h && h.hit === true) untrack(() => checkIfNamed(h));
  });
  const enteredText = $derived.by(() => {
    const c = alreadyEntered;
    if (c === null) return '';
    const className = classes.find((k) => k.id === c.class_id)?.name ?? '';
    return c.card_number !== null
      ? t('walk.dup.withCard', { name: c.name, className, card: c.card_number })
      : t('walk.dup.noCard', { name: c.name, className });
  });

  let classId = $state('');
  // The initial cardNumber prop is the URL's ?walkup=<n> coercion; we copy
  // it once into local state so the operator can edit (Bricka editable to correct a misread). Wrapped in a function-
  // form initializer so svelte-check doesn't flag the prop reference as
  // captured-at-init (warning state_referenced_locally).
  const initialCard: number | '' = untrack(() => (cardNumber > 0 ? cardNumber : ''));
  let cardNumberLocal = $state<number | ''>(initialCard);
  // WA-2 (decided 2026-10-10): unticked, so consent is an active choice.
  let consent = $state(false);

  // Hyrbricka checkbox + expandable contact fields.
  // The contact fields appear only when hiredCard=true; validate() enforces
  // "at least phone OR email" before save (server is authoritative; UI is
  // best-effort UX so the operator doesn't round-trip to discover the gate).
  let hiredCard = $state(false);
  // Paid at the desk: the edge records the whole charge shown as paid.
  let paidMethod = $state<'' | 'cash' | 'swish'>('');
  let contactName = $state('');
  let contactPhone = $state('');
  let contactEmail = $state('');
  let contactNote = $state('');
  /** Set by a save press: shows the contact errors of fields never visited. */
  let contactSubmitted = $state(false);

  // SOFT TR 4.12.6 — the fees, to show what the runner pays. In an open
  // class the runner's birth year decides the fee and the surcharge.
  let fees = $state<FeesResponse | null>(null);
  const initialBirthYear: string = untrack(() =>
    eventorHint?.hit === true && eventorHint.birth_year != null
      ? String(eventorHint.birth_year)
      : ''
  );
  let birthYearText = $state(initialBirthYear);
  const birthYear = $derived(parseBirthYear(birthYearText));
  // A card hit that arrives after mount fills an empty year once. Only the
  // hint is tracked, so clearing the year (another runner picked) does not
  // bring the hint's year back.
  $effect(() => {
    const y = eventorHint?.hit === true ? (eventorHint.birth_year ?? null) : null;
    if (y === null) return;
    untrack(() => {
      if (birthYearText.trim() === '') birthYearText = String(y);
    });
  });
  /** The year of the runner just picked; none known clears it, so a
   * previous runner's year never stays. */
  const pickedYear = (y: number | null | undefined): string => (y == null ? '' : String(y));
  $effect(() => {
    getFees(competitionId).then(
      (f) => (fees = f),
      () => (fees = null)
    );
  });
  const fee = $derived(
    fees === null || classId === ''
      ? null
      : walkupFee(fees, classId, birthYear ?? null, hiredCard, Date.now())
  );

  // Lightweight info note when the form was pre-filled from the Eventor
  // cache. Cleared on first edit so it doesn't linger.
  let eventorFillNote = $state<string | null>(
    untrack(() => (eventorHint && eventorHint.hit === true ? t('walk.eventor.fill') : null))
  );

  // --- ui state -------------------------------------------------------------
  let saving = $state(false);
  /** Inline error for field validation. */
  let fieldError = $state<string | null>(null);
  /** Banner on 409 — captures the existing competitor so the operator can
   * trigger a replace-card flow on the SAME row. */
  let cardTakenExistingId = $state<string | null>(null);
  /** What the banner says: the holder when we could fetch them. */
  let cardTakenMsg = $state('');
  /** Counts saves, so a holder lookup that answers after the modal moved
   * on (closed, or another save started) is dropped. */
  let saveSeq = 0;
  /** Level-A mobile resilience (2026-05-17): raw network failures get a
   * dedicated prominent banner with a "Försök igen" CTA, separate from
   * the small fieldError surface so a volunteer on a phone notices
   * immediately when the save didn't land. The form stays populated. */
  let networkError = $state(false);

  function close(saved: boolean = false, runner?: { name: string; className: string }): void {
    // when the parent supplies onClose (the
    // registration desk drives auto-advance), invoke it with the saved
    // flag so the parent can decide whether to push the card back into
    // the queue (saved=false) or drop it (saved=true). The v1
    // /readout path leaves onClose null and falls through to the
    // URL-strip goto; the saved flag is irrelevant there.
    if (onClose !== null) {
      if (runner) onClose(saved, runner);
      else onClose(saved);
      return;
    }
    void goto(resolve('/competition/[id]/readout', { id: competitionId }));
  }

  function onNameChange(next: string): void {
    name = next;
    eventorFillNote = null;
    // Edited: what was picked from Eventor no longer applies, also if the
    // name is typed back.
    picked = null;
    chosen = false;
    checks++;
    alreadyEntered = null;
    checking = false;
  }

  /** The new card for the entry instead of a second competitor. */
  async function bindToEntered(): Promise<void> {
    const c = alreadyEntered;
    if (c === null || typeof cardNumberLocal !== 'number') return;
    contactSubmitted = true;
    fieldError = contactError();
    if (fieldError !== null) return;
    saving = true;
    try {
      const done = await replaceCard({
        competition_id: competitionId,
        competitor_id: c.id,
        card_number: cardNumberLocal,
        hired_card: hiredCard,
        hired_contact: hiredCard
          ? {
              name: contactName.trim() === '' ? c.name : contactName.trim(),
              phone: contactPhone.trim() === '' ? null : contactPhone.trim(),
              email: contactEmail.trim() === '' ? null : contactEmail.trim(),
              note: contactNote.trim() === '' ? null : contactNote.trim(),
            }
          : null,
      });
      onReboundDone(done);
    } catch (e) {
      const warned = hasResultOf(e);
      const code = e instanceof ApiError ? (e.body as { error?: string } | undefined)?.error : undefined;
      fieldError =
        warned !== null
          ? t('walk.entered.err.hasResult', { name: warned.name })
          : code === 'card_taken'
            ? t('walk.err.cardTaken', { card: String(cardNumberLocal) })
            : userMessage(e);
    } finally {
      saving = false;
    }
  }

  /** Eventor picker callback — SmartRunnerSearch (unlike the old datalist
   * autocomplete) doesn't write back into the input, so we set the
   * name here, "Given Family". Also lift club_name into the
   * klubb field, and pre-fill the bricka if the cache row has one. */
  function onEventorPick(s: EventorNameSuggestion): void {
    name = fullName(s);
    if (s.club_name) club = s.club_name;
    if (s.si_card !== null && cardNumberLocal === '') {
      cardNumberLocal = s.si_card;
    }
    birthYearText = pickedYear(s.birth_year);
    eventorFillNote = t('walk.eventor.fill');
    chosen = true;
    void checkEntered({ ...s, club_name: s.club_name });
  }

  function onClubPick(s: EventorClubSuggestion): void {
    club = s.name;
    selectedClubId = s.club_id;
  }
  function onClubChange(v: string): void {
    club = v;
    // Free-text editing invalidates the picked club_id — without this clear
    // a stale selectedClubId would keep narrowing the name search to a
    // club the operator has moved past.
    selectedClubId = null;
  }

  function validate(): string | null {
    if (name.trim().length < 2) return t('walk.err.name');
    if (!classId) return t('walk.err.classRequired');
    if (typeof cardNumberLocal !== 'number' || cardNumberLocal < 1) {
      return t('walk.err.cardRequired');
    }
    if (birthYear === undefined) return t('walk.err.birthYear');
    if (!consent) return t('walk.err.consent');
    return contactError();
  }

  function contactError(): string | null {
    // at least phone OR email required when Hyrbricka set.
    if (hiredCard && contactPhone.trim() === '' && contactEmail.trim() === '') {
      return t('walk.err.hyrbrickaContact');
    }
    if (hiredCard && contactPhone.trim() !== '' && !phoneValid(contactPhone)) {
      return t('walk.err.hyrbrickaPhone');
    }
    if (hiredCard && contactEmail.trim() !== '' && !emailValid(contactEmail)) {
      return t('walk.err.hyrbrickaEmail');
    }
    return null;
  }

  async function onSave(): Promise<void> {
    fieldError = null;
    contactSubmitted = true;
    cardTakenExistingId = null;
    networkError = false;
    const seq = ++saveSeq;
    if (checking) return;
    const err = validate();
    if (err !== null) {
      fieldError = err;
      return;
    }

    saving = true;
    try {
      await createCompetitor({
        competition_id: competitionId,
        name: name.trim(),
        club: club.trim() === '' ? null : club.trim(),
        class_id: classId,
        card_number: cardNumberLocal as number,
        consent: true,
        consent_status: 'explicit',
        birth_year: birthYear ?? null,
        // Saved past the "entered already" warning it is another person.
        ...(picked !== null && alreadyEntered === null
          ? { eventor_person_id: picked.person_id }
          : {}),
        hired_card: hiredCard,
        ...(paidMethod !== '' && fee !== null && fee.total > 0 ? { paid_method: paidMethod } : {}),
        ...(hiredCard
          ? {
              hired_contact: {
                name: contactName.trim() === '' ? null : contactName.trim(),
                phone: contactPhone.trim() === '' ? null : contactPhone.trim(),
                email: contactEmail.trim() === '' ? null : contactEmail.trim(),
                note: contactNote.trim() === '' ? null : contactNote.trim(),
              },
            }
          : { hired_contact: null }),
      });
      // Success — back to readout, query param cleared. Pass saved=true so
      // a parent that tracks unsaved cards (RegistrationView) drops this
      // one rather than re-queueing it.
      close(true, {
        name: name.trim(),
        className: classes.find((c) => c.id === classId)?.name ?? '',
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const body = e.body as { error?: string; existing_competitor_id?: string } | undefined;
        if (body && body.error === 'card_taken' && typeof body.existing_competitor_id === 'string') {
          const holderId = body.existing_competitor_id;
          const card = String(cardNumberLocal);
          let msg = t('walk.err.cardTaken', { card });
          try {
            const competitor = await getCompetitor(competitionId, holderId);
            const holderClass = classes.find((c) => c.id === competitor.class_id)?.name;
            if (holderClass !== undefined) {
              msg = t('walk.err.cardTakenBy', { card, name: competitor.name, class: holderClass });
            }
          } catch {
            // The plain message stands.
          }
          if (!mounted || seq !== saveSeq) return;
          cardTakenMsg = msg;
          cardTakenExistingId = holderId;
        } else {
          // card_taken without a holder to name: the plain card message.
          // Any other code is the server's, not for the secretary.
          if (body?.error === 'card_taken') {
            fieldError = t('walk.err.cardTaken', { card: String(cardNumberLocal) });
          } else {
            console.warn('walk-up save: unmapped 409', body?.error);
            fieldError = t('common.unknownError');
          }
        }
      } else if (e instanceof ApiError && e.status === 400) {
        const body = e.body as { error?: string } | undefined;
        if (body && body.error === 'hyrbricka_contact_required') {
          // Server-side authoritative gate.
          fieldError = t('walk.err.hyrbrickaContact');
        } else {
          fieldError = userMessage(e);
        }
      } else if (e instanceof ApiError) {
        // Other ApiError (5xx etc.): plain words, the raw text goes to the console.
        fieldError = userMessage(e);
      } else {
        // Not an ApiError → raw fetch failure even after the client's
        // built-in 1-shot retry. The form stays populated; the operator
        // gets the prominent banner with an explicit Försök-igen CTA.
        networkError = true;
      }
    } finally {
      saving = false;
    }
  }

  // when the operator changes the bricka number
  // (rare in walkup; usually inherited from props), debounce a lookup
  // against the Eventor cache and pre-fill name + club on a hit. Keeps
  // the existing pre-fill behaviour additive — never overwrites a field
  // the operator has already typed in.
  let cardLookupTimer: ReturnType<typeof setTimeout> | null = null;
  function onCardEdit(): void {
    // Another card: only a person the operator picked still stands.
    if (!chosen) picked = null;
    if (cardLookupTimer) clearTimeout(cardLookupTimer);
    cardLookupTimer = setTimeout(() => {
      void doCardLookup();
    }, 200);
  }
  async function doCardLookup(): Promise<void> {
    if (typeof cardNumberLocal !== 'number' || cardNumberLocal < 1) return;
    try {
      const card = cardNumberLocal;
      const r = await lookupEventorBySiCard(card, competitionId);
      if (card !== cardNumberLocal) return;
      if (r.hit === true) {
        // Resolved single winner (unique or recency/context). Auto-fill name
        // and club; show chip when alternatives > 0.
        if (name.trim() === '') name = fullName(r);
        if (club.trim() === '' && r.club_name) club = r.club_name;
        if (birthYearText.trim() === '' && r.birth_year != null)
          birthYearText = String(r.birth_year);
        eventorFillNote = t('walk.eventor.fill');
        checkIfNamed(r);
        if (r.alternatives > 0) {
          alternativesCandidates = r.allCandidates;
        }
      } else if (r.hit === 'many') {
        // Same-competition shared card → open picker so operator disambiguates.
        showAlternativesPicker = true;
        alternativesCandidates = r.candidates;
      }
      // r.hit === false (miss) → leave form untouched.
    } catch {
      // Soft fail — the form still works without the cache.
    }
  }

  /** Pick a candidate from the alternatives picker (called from the chip popover
   * or the auto-opened same-competition disambiguation picker). */
  function onAlternativePick(candidate: EventorLookupCandidate): void {
    name = fullName(candidate);
    if (candidate.club_name) club = candidate.club_name;
    selectedClubId = candidate.club_id;
    birthYearText = pickedYear(candidate.birth_year);
    eventorFillNote = t('walk.eventor.fill');
    showAlternativesPicker = false;
    chosen = true;
    void checkEntered(candidate);
  }

  /** 409 replace-card path: re-issue the POST with
   * replace_card_for_competitor_id set. This corrects a misread where the
   * previous walk-up was for the SAME runner under a wrong card number. */
  async function onCorrectCard(): Promise<void> {
    if (cardTakenExistingId === null) return;
    fieldError = null;
    saving = true;
    try {
      await createCompetitor({
        competition_id: competitionId,
        club: null,
        card_number: cardNumberLocal as number,
        hired_card: hiredCard,
        ...(paidMethod !== '' && fee !== null && fee.total > 0 ? { paid_method: paidMethod } : {}),
        replace_card_for_competitor_id: cardTakenExistingId,
      });
      // Same as the main save path — saved=true so the parent's queue
      // logic drops this card.
      close(true);
    } catch (e) {
      fieldError = userMessage(e);
    } finally {
      saving = false;
    }
  }
</script>

<!-- ADR-0011 rule 3: a tap outside does not close it, the card would go
     with it. Only Avbryt does. -->
<div class="walkup-scrim" role="presentation" data-testid="walkup-overlay">
  <div
    class="walkup-modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="walkup-title"
    data-testid="walkup-modal"
    tabindex={-1}
  >
    <header class="head">
      {#if step === 'entered'}
        <h2 id="walkup-title">{t('walk.entered.title')}</h2>
      {:else}
        <h2 id="walkup-title">{t('walk.title')}</h2>
        <p class="desc">{t('walk.desc')}</p>
      {/if}
    </header>

    {#if step === 'entered'}
      <EnteredRunnerStep
        {competitionId}
        {cardNumber}
        onRebound={onReboundDone}
        onNotEntered={() => (step = 'form')}
        onCancel={() => close(false)}
      />
    {:else}
    <form
      class="body"
      novalidate
      onsubmit={(e) => {
        e.preventDefault();
        void onSave();
      }}
    >
      <Field label={t('walk.name')} htmlFor="walkup-name">
        <SmartRunnerSearch
          id="walkup-name"
          value={name}
          placeholder={t('walk.name.ph')}
          clubId={selectedClubId}
          onValue={onNameChange}
          onPick={onEventorPick}
        />
      </Field>

      {#if eventorFillNote}
        <p class="info" data-testid="walkup-eventor-fill">{eventorFillNote}</p>
      {/if}

      {#if alreadyEntered !== null}
        <div class="banner entered" role="status" data-testid="walkup-duplicate">
          <p>{enteredText}</p>
          {#if typeof cardNumberLocal === 'number' && alreadyEntered.card_number !== cardNumberLocal}
            <Button
              variant="primary"
              disabled={saving}
              onclick={() => void bindToEntered()}
              data-testid="walkup-duplicate-bind"
            >
              {t('walk.dup.bind', { name: alreadyEntered.name, card: cardNumberLocal })}
            </Button>
          {/if}
          <p class="hint">{t('walk.dup.other')}</p>
        </div>
      {/if}

      {#if eventorHint?.hit === true && eventorHint.alternatives > 0}
        <!-- +N andra chip: operator confirmed the recency pick but can override -->
        <button
          type="button"
          class="alternatives-chip"
          data-testid="walkup-alternatives-chip"
          onclick={() => {
            showAlternativesPicker = !showAlternativesPicker;
          }}
        >
          {t('walk.alternatives.chip', { n: String(eventorHint.alternatives) })}
        </button>
      {/if}

      {#if showAlternativesPicker && alternativesCandidates.length > 0}
        <!-- Alternatives picker: shown for +N chip or auto-opened for 'many' -->
        <div class="alternatives-picker" data-testid="walkup-alternatives-picker" role="listbox" aria-label={t('walk.alternatives.picker.title')}>
          <p class="alternatives-picker-title">{t('walk.alternatives.picker.title')}</p>
          {#each alternativesCandidates as candidate (candidate.person_id)}
            <div
              class="alternatives-candidate"
              data-testid="walkup-alternative-{candidate.person_id}"
              role="option"
              aria-selected={false}
              tabindex="0"
              onclick={() => onAlternativePick(candidate)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onAlternativePick(candidate);
                }
              }}
            >
              <span class="alt-name">{fullName(candidate)}</span>
              {#if candidate.club_name}
                <span class="alt-club">{candidate.club_name}</span>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      <Field label={t('walk.club')} htmlFor="walkup-club">
        <SmartClubSearch
          id="walkup-club"
          value={club}
          placeholder={t('walk.club.ph')}
          onValue={onClubChange}
          onPick={onClubPick}
        />
      </Field>

      <Field label={t('walk.bana')} htmlFor="walkup-class">
        <Select id="walkup-class" data-testid="walkup-class" bind:value={classId} required>
          <option value="" disabled>{t('walk.banaPlaceholder')}</option>
          {#each classes as cls (cls.id)}
            <option value={cls.id}>{cls.name}</option>
          {/each}
        </Select>
      </Field>

      <Field label={t('walk.card')} hint={t('hint.cardNumber')} htmlFor="walkup-card">
        <Input
          id="walkup-card"
          data-testid="walkup-card"
          type="number"
          min={1}
          step={1}
          bind:value={cardNumberLocal}
          oninput={onCardEdit}
          required
        />
      </Field>

      <Field label={t('walk.birthYear')} hint={t('hint.birthYear')} htmlFor="walkup-birth-year">
        <Input
          id="walkup-birth-year"
          data-testid="walkup-birth-year"
          inputmode="numeric"
          placeholder={t('walk.birthYear.ph')}
          bind:value={birthYearText}
        />
      </Field>

      <label class="consent-row">
        <input type="checkbox" data-testid="walkup-consent" bind:checked={consent} />
        <span>{t('walk.consent')}</span>
      </label>

      <!-- Hyrbricka checkbox + expandable contact fields. -->
      <label class="consent-row">
        <input type="checkbox" data-testid="walkup-hired" bind:checked={hiredCard} />
        <span>{t('walk.hyrbricka')}</span>
      </label>

      {#if hiredCard}
        <div class="hired-fields" data-testid="walkup-hired-fields">
          <HiredContactFields
            bind:name={contactName}
            bind:phone={contactPhone}
            bind:email={contactEmail}
            bind:note={contactNote}
            prefix="walkup-hc"
            submitted={contactSubmitted}
          />
        </div>
      {/if}

      {#if fee !== null}
        <p class="fee-line" data-testid="walkup-fee" aria-live="polite">
          {t('walk.fee.total', { total: fee.total })}
          <span class="fee-parts"
            >({[
              fee.entry > 0 ? t('walk.fee.entry', { amount: fee.entry }) : null,
              fee.late > 0 ? t('walk.fee.late', { amount: fee.late }) : null,
              fee.card > 0 ? t('walk.fee.card', { amount: fee.card }) : null,
            ]
              .filter((p) => p !== null)
              .join(', ')})</span
          >
        </p>
      {/if}

      {#if fee !== null && fee.total > 0}
        <label class="field">
          <span>{t('walk.paid')}</span>
          <select bind:value={paidMethod} data-testid="walkup-paid">
            <option value="">{t('walk.paid.none')}</option>
            <option value="cash">{t('walk.paid.cash')}</option>
            <option value="swish">{t('walk.paid.swish')}</option>
          </select>
        </label>
      {/if}

      {#if fieldError}
        <p class="err" data-testid="walkup-error">{fieldError}</p>
      {/if}

      {#if cardTakenExistingId}
        <p class="banner" data-testid="walkup-card-taken">
          {cardTakenMsg}
        </p>
      {/if}

      {#if networkError}
        <div class="net-err" role="alert" data-testid="walkup-network-error">
          <strong class="net-err-title">{t('err.networkPersistent.title')}</strong>
          <p class="net-err-body">{t('err.networkPersistent.body')}</p>
        </div>
      {/if}

      <footer class="foot">
        <Button
          variant="ghost"
          type="button"
          onclick={() => close(false)}
          disabled={saving}
          data-testid="walkup-cancel"
        >
          {t('walk.cancel')}
        </Button>
        {#if cardTakenExistingId}
          <Button
            variant="danger"
            type="button"
            onclick={() => void onCorrectCard()}
            disabled={saving}
            data-testid="walkup-correct-card"
          >
            {t('walk.err.replaceCard')}
          </Button>
        {:else if networkError}
          <Button
            variant="primary"
            type="submit"
            disabled={saving}
            data-testid="walkup-network-retry"
          >
            {t('err.networkPersistent.retry')}
          </Button>
        {:else}
          <Button
            variant="primary"
            type="submit"
            disabled={saving || checking}
            data-testid="walkup-save"
            aria-busy={checking ? 'true' : undefined}
          >
            {t('walk.save')}
          </Button>
        {/if}
      </footer>
    </form>
    {/if}
  </div>
</div>

<style>
  .walkup-scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-lg);
    z-index: 50;
  }
  .walkup-modal {
    background: var(--bg-elev);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    width: min(560px, 100%);
    max-height: calc(100vh - 48px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .head {
    padding: 18px 22px 8px;
    border-bottom: 1px solid var(--border);
  }
  @media (max-width: 480px) {
    .walkup-scrim {
      padding: var(--space-sm);
    }
    .head {
      padding: 14px 16px 6px;
    }
    .body {
      padding: 14px 16px;
    }
  }
  .head h2 {
    margin: 0 0 4px;
    font-size: var(--fs-heading);
    font-weight: 600;
  }
  .desc {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-body);
  }
  .body {
    padding: 18px 22px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    overflow: auto;
  }
  .consent-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: var(--hit);
    font-size: var(--fs-body);
    color: var(--fg-muted);
    line-height: 1.4;
    cursor: pointer;
  }
  .consent-row input[type='checkbox'] {
    width: 24px;
    height: 24px;
    margin: 0;
    flex-shrink: 0;
  }
  .err {
    margin: 0;
    color: var(--dnf);
    font-size: var(--fs-label);
  }
  .fee-line {
    margin: 0;
    font-size: var(--fs-body);
    font-weight: 600;
  }
  .fee-parts {
    display: inline-block;
    font-weight: 400;
    color: var(--fg-muted);
  }
  .info {
    margin: 0;
    color: var(--fg-muted);
    font-size: var(--fs-label);
    font-style: italic;
  }
  .hired-fields {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px 12px;
    background: var(--bg-sunken);
    border-radius: var(--radius);
  }
  .banner.entered {
    display: grid;
    gap: var(--space-sm);
    justify-items: start;
  }
  .banner.entered p {
    margin: 0;
  }
  .banner {
    margin: 0;
    background: var(--dnf-soft);
    color: var(--dnf);
    padding: 10px 12px;
    border-radius: var(--radius);
    font-size: var(--fs-label);
  }
  /* Level-A mobile resilience banner — visually heavier than .banner so a
     volunteer on a phone notices it across the room. Survives until the
     next Save attempt clears `networkError`. */
  .net-err {
    margin: 4px 0 0;
    background: var(--dnf);
    color: var(--accent-fg);
    padding: 12px 14px;
    border-radius: var(--radius);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .net-err-title {
    font-size: var(--fs-body);
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .net-err-body {
    margin: 0;
    font-size: var(--fs-label);
    line-height: 1.35;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    padding-top: 6px;
  }
  /* +N andra chip — indicates recency-resolved duplicate, lets operator override */
  .alternatives-chip {
    display: inline-flex;
    align-items: center;
    min-height: var(--hit);
    padding: 2px 14px;
    background: var(--mp-soft);
    border: 1px solid var(--mp);
    border-radius: 99px;
    color: var(--mp-fg);
    font-size: var(--fs-label);
    font-weight: 600;
    cursor: pointer;
    align-self: flex-start;
    line-height: 1.4;
  }
  .alternatives-chip:hover {
    background: var(--mp-soft);
  }
  /* Alternatives picker — inline popover listing all candidates */
  .alternatives-picker {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .alternatives-picker-title {
    margin: 0;
    padding: 8px 12px;
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--fg-muted);
    border-bottom: 1px solid var(--border);
  }
  .alternatives-candidate {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: var(--hit);
    padding: 8px 12px;
    cursor: pointer;
    gap: 2px;
  }
  .alternatives-candidate:hover {
    background: var(--bg-sunken);
  }
  .alternatives-candidate + .alternatives-candidate {
    border-top: 1px solid var(--border);
  }
  .alt-name {
    font-size: var(--fs-label);
    font-weight: 500;
    color: var(--fg);
  }
  .alt-club {
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
</style>
