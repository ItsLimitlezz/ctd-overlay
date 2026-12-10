// A show that found its stream (09 §9.1, src/shows/find-stream.js), as Live says it: CTD Relay
// went live near the show's go-live, so the show started then, and one tap undoes it for 10
// minutes. And a stream that went live as near to two shows: neither started, the operator picks.
//
//   foundKey(show)                 what the line shows, for drawing it again only when it changes
//   foundLine(ctx, show, { onDone }) "Went live at 9:30 PM (planned 9:35 PM) — matched to Relay ·
//                                  DPRTMNT", with Undo while it can be undone; null when there is
//                                  nothing to say (the show isn't live, and Undo is over)
//   matchesKey(matches), matchesNotice(ctx, matches, { onDone })  the streams near two shows
//                                  (GET /stream-matches), each with "Use this show" per show and
//                                  "Neither"
import * as api from './api.js';
import { clock, h, notice, run, toast } from './dom.js';
import { formatTime, twelveHour } from './time-field.js';

const instant = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : undefined; };
const hm = (t) => formatTime(t, { h12: twelveHour() });
const undoable = (f) => instant(f?.undoUntil) !== undefined && instant(f.undoUntil) > api.serverNow();

export function foundKey(show) {
  const f = show?.foundStream;
  if (!f || !(show.live || undoable(f))) return '';
  return JSON.stringify([show.id, f.at, f.goLive, f.plannedGoLive, f.goLiveKept, f.name, show.timezone, show.goLive, undoable(f)]);
}

// The line in words, without the button.
export function foundWords(show) {
  const f = show.foundStream;
  const at = clock(f.at, show.timezone);
  const planned = f.plannedGoLive && f.plannedGoLive !== f.goLive ? ` (planned ${hm(f.plannedGoLive)})` : '';
  const by = f.matchedBy === 'chosen' ? `picked for ${f.name || 'CTD Relay'}` : `matched to ${f.name || 'CTD Relay'}`;
  const kept = f.goLiveKept && show.goLive ? ` Its go-live stays at ${hm(show.goLive)}: moved, a set time would fall on another day.` : '';
  return `Went live at ${at}${planned} — ${by}.${kept}`;
}

export function foundLine(ctx, show, { onDone } = {}) {
  if (!foundKey(show)) return null;
  const f = show.foundStream;
  const canUndo = undoable(f) && ctx.can('overlays:control');
  const undo = canUndo ? h('button.btn.small', { type: 'button', 'aria-label': `Undo: ${show.name} back to its planned go-live`, onclick: () => run(undo, async () => {
    let out;
    try {
      out = await api.post(`/api/v1/shows/${api.seg(show.id)}/found-stream/undo`, {});
    } catch (err) {
      if (err?.status !== 409) throw err;
      toast(err.message, { kind: 'error', ms: 8000 });
      onDone?.();
      return;
    }
    toast(`Undone: "${out.name}" ${out.goLive ? `goes live at ${hm(out.goLive)} again` : 'has no go-live again'}, and REC is as it was.`);
    onDone?.(out);
  }) }, 'Undo') : null;
  const hint = canUndo && f.fedByAll ? h('p.small.muted', `Its overlays take every connection, so any stream going live near the go-live finds it. To match only ${f.name || 'this profile'}, set Fed by to it.`) : null;
  return h('div.found-stream', h('div.row', h('span.small', foundWords(show)), undo), hint);
}

export const matchesKey = (matches) => JSON.stringify((matches || []).map((m) => [m.id, m.shows.map((s) => s.id)]));

export function matchesNotice(ctx, matches, { onDone } = {}) {
  if (!matches?.length) return null;
  const canControl = ctx.can('overlays:control');
  return h('div.stack', matches.map((m) => {
    const tz = m.shows[0]?.timezone;
    const names = m.shows.map((s) => `${s.name}${s.goLiveAt ? ` (goes live ${clock(s.goLiveAt, s.timezone || tz)})` : ''}`);
    const use = (s) => {
      const b = h('button.btn.small.primary', { type: 'button', 'aria-label': `Use this show: ${s.name}`, onclick: () => run(b, async () => {
        const out = await api.post(`/api/v1/stream-matches/${api.seg(m.id)}/use`, { show: s.id });
        toast(`"${out.name}" started: its go-live is when ${m.name} went live, and REC runs from then.`);
        onDone?.();
      }) }, 'Use this show');
      return h('div.row', h('span', s.name), b);
    };
    const neither = canControl ? h('button.btn.small', { type: 'button', onclick: () => run(neither, async () => {
      await api.del(`/api/v1/stream-matches/${api.seg(m.id)}`);
      toast('Neither show started.');
      onDone?.();
    }) }, 'Neither') : null;
    const el = notice([
      h('p', `${m.name} went live at ${clock(m.at, tz)}, as near to ${names.join(' as to ')}. Neither started. Which show is it?`),
      canControl ? h('div.stack', m.shows.map(use), h('div.row', neither)) : h('p.small.muted', 'An operator picks the show.'),
    ], 'warn');
    el.classList.add('stream-match');
    return el;
  }));
}
