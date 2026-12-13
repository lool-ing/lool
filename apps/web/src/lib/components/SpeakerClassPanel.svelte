<!--
  Authored for lool. Not ported from upstream.

  One class on the speaker screen: who is on
  the way in, then every runner with a time (place and time behind at each
  radio control and the finish; the leader at a point is its "1."), and the
  rest folded into counts. Scrolls only inside itself; names wrap, never cut.
-->
<script lang="ts">
  import type { SpeakerClass, SpeakerRunner, SpeakerSplit } from '@lool-ing/shared-types';
  import { formatClockTime } from '@lool-ing/shared-types';
  import { t } from '#lib/i18n/index.ts';
  import { formatElapsed } from '#lib/screens/readout-types.ts';
  import { passedCounts, speakerPanel } from '#lib/screens/speaker.ts';

  interface Props {
    cls: SpeakerClass;
    nowMs: number;
    offsetMin: number;
  }

  let { cls, nowMs, offsetMin }: Props = $props();

  const panel = $derived(speakerPanel(cls, nowMs));
  const passed = $derived(passedCounts(cls));
  const finished = $derived(passed.at(-1) ?? 0);
  const out = $derived(
    panel.inForest + panel.rows.filter((r) => r.status !== 'OK' && r.radio_finish_ms === null).length
  );
  const pointLabel = (code: number | null): string =>
    code === null ? t('spk.finish') : t('spk.control', { code });
  const behind = (s: SpeakerSplit): string =>
    s.behind_ms === 0 ? '' : `+${formatElapsed(s.behind_ms)}`;
  const lastPassing = (r: SpeakerRunner): { code: number; s: SpeakerSplit } | null => {
    const j = r.passings.findLastIndex((p) => p !== null);
    return j < 0 ? null : { code: cls.controls[j]!, s: r.passings[j]! };
  };
  let headH = $state(0);
</script>

<!-- A scrolling region must take focus so the keyboard can scroll it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<section
  class="panel"
  tabindex="0"
  aria-labelledby="spk-h-{cls.class_id}"
  data-testid="spk-panel"
  style:--head-h="{headH}px"
>
  <header class="head" bind:clientHeight={headH}>
    <h2 id="spk-h-{cls.class_id}">{cls.class_name}</h2>
    <p class="counts">
      {t('spk.finishedCount', { n: finished })} · {t('spk.inForest', { n: out })}
    </p>
  </header>

  {#if panel.onWay.length > 0}
    <div class="onway">
      <h3>{t('spk.onWay')}</h3>
      <ul>
        {#each panel.onWay as r (r.competitor_id)}
          {@const lp = lastPassing(r)}
          <li data-testid="spk-onway">
            <span class="nm" data-testid="spk-name">{r.name}</span>
            {#if r.club}<span class="club">{r.club}</span>{/if}
            {#if lp}
              <span class="mono">
                {pointLabel(lp.code)}
                {lp.s.place}. {behind(lp.s)}
              </span>
            {/if}
            {#if r.expected_finish_ms !== null}
              <span class="mono exp">
                {t('spk.expected', { time: formatClockTime(r.expected_finish_ms, offsetMin) })}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if panel.rows.length > 0}
    <table class="tbl" style:--cols={cls.controls.length + 1}>
      <thead>
        <tr>
          <th scope="col">{t('spk.name')}</th>
          {#each [...cls.controls, null] as code, i (i)}
            <th scope="col" class="num">
              {pointLabel(code)}
              <span class="bh">{t('spk.passed', { n: passed[i] })}</span>
            </th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each panel.rows as r (r.competitor_id)}
          <tr data-testid="spk-row">
            <th scope="row" class="who">
              <span class="nm" data-testid="spk-name">{r.name}</span>
              {#if r.club}<span class="club">{r.club}</span>{/if}
            </th>
            {#each r.passings as p, i (i)}
              <td class="num">
                {#if p}
                  <span class="plc">{p.place}.</span>
                  {formatElapsed(p.elapsed_ms)}
                  <span class="bh">{behind(p)}</span>
                {/if}
              </td>
            {/each}
            <td class="num">
              {#if r.finish}
                <span class="plc">{r.finish.place}.</span>
                {formatElapsed(r.finish.elapsed_ms)}
                <span class="bh">{behind(r.finish)}</span>
              {:else if r.status === 'OK'}
                {t('status.OK')}
              {:else if r.radio_finish_ms !== null}
                {formatElapsed(r.radio_finish_ms)}
                <span class="bh">{t('spk.notRead')}</span>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p class="muted">{t('spk.noTimes')}</p>
  {/if}

  {#if panel.notStarted.length > 0 || panel.out.length > 0}
    <details class="folded" data-testid="spk-folded">
      <summary>
        {#if panel.notStarted.length > 0}
          <span>{t('spk.notStarted')} {panel.notStarted.length}</span>
        {/if}
        {#each panel.out as g (g.status)}
          <span>{t(`status.${g.status}`)} {g.runners.length}</span>
        {/each}
      </summary>
      {#if panel.notStarted.length > 0}
        <p>
          <strong>{t('spk.notStarted')}:</strong>
          {panel.notStarted.map((r) => r.name).join(', ')}
        </p>
      {/if}
      {#each panel.out as g (g.status)}
        <p>
          <strong>{t(`status.${g.status}`)}:</strong>
          {g.runners.map((r) => r.name).join(', ')}
        </p>
      {/each}
    </details>
  {/if}
</section>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: var(--space-md);
    background: var(--bg-elev);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    font-size: 18px;
    container-type: inline-size;
    --head-h: 0px;
  }
  /* The class name and the column headings stay in view while the panel scrolls. */
  .head {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--bg-elev);
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
  h2 {
    margin: 0;
    font-size: var(--fs-display);
    font-weight: 700;
  }
  h3 {
    margin: 0 0 4px;
    font-size: var(--fs-body);
    font-weight: 700;
  }
  .counts,
  .muted {
    margin: 0;
    color: var(--fg-muted);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .onway li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px var(--space-sm);
    padding: 4px 0;
    border-bottom: 1px solid var(--border);
  }
  .onway {
    padding: var(--space-xs) var(--space-sm);
    border: 2px solid var(--fg);
    border-radius: var(--radius);
  }
  .onway .exp {
    margin-left: auto;
    font-weight: 700;
  }
  .who {
    display: flex;
    flex-direction: column;
    text-align: left;
    font-weight: 400;
  }
  .nm {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .club {
    font-size: var(--fs-label);
    color: var(--fg-muted);
    overflow-wrap: anywhere;
  }
  .mono,
  .num {
    font-family: var(--font-mono);
    font-feature-settings: 'tnum' 1;
  }
  .tbl {
    --cols: 1;
    width: 100%;
    border-collapse: collapse;
  }
  .tbl th,
  .tbl td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  .tbl thead {
    position: sticky;
    top: var(--head-h);
    z-index: 1;
    background: var(--bg-elev);
  }
  .tbl thead th {
    font-size: var(--fs-label);
    color: var(--fg-muted);
    text-align: left;
  }
  .tbl .num {
    text-align: right;
    white-space: nowrap;
  }
  .plc {
    font-weight: 700;
  }
  /* A narrow panel (four in a row on a 1920 px screen): three radio
     controls and the finish do not fit beside the name, so the name gets
     the line above the times. Every row has the same columns, each wide
     enough for a place and a time ("10. 16:19"), so a time stays under
     its heading; a panel too narrow for them scrolls sideways. */
  @container (max-width: 520px) {
    .tbl tr {
      display: grid;
      grid-template-columns: repeat(var(--cols), minmax(5.4em, 1fr));
    }
    .tbl .who,
    .tbl thead th:first-child {
      grid-column: 1 / -1;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0 var(--space-sm);
      padding-bottom: 0;
      border-bottom: 0;
    }
    .tbl td,
    .tbl thead .num {
      padding-left: 0;
    }
  }
  .bh {
    display: block;
    font-size: var(--fs-label);
    color: var(--fg-muted);
  }
  .folded summary {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    min-height: var(--hit);
    align-items: center;
    cursor: pointer;
    color: var(--fg-muted);
  }
  .folded p {
    margin: 4px 0;
    overflow-wrap: anywhere;
  }
</style>
