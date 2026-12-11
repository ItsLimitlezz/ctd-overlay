// "Acts tonight" on a TAKEOVER overlay's own page (issue #34): the simple way to say "these acts at
// these times". An overlay whose template reads who's on (readsLineup, show-from-overlay.js) gets
// a time and a name per act, added and removed, with the night's date and go-live on one line.
//
// - In a show: it edits that show's lineup (and its date and go-live), with the show's If-Match as
//   the show's page sends it (H16). A slot's other fields (B2B, logo, headliner, closer) stay as
//   they are. "More: the show's page" opens the show's Lineup, for all of it.
// - In no show: saving makes one behind the scenes, as "Make a show from this overlay" would
//   (show-from-overlay.js): named after the template, one no show has; tonight, in this browser's
//   zone; with this overlay and the other overlays of its template in no show (its vertical twin).
//   One POST: the show and its lineup together. Its overlays keep what feeds them.
//
// Acts are saved in the order of the night (from its day boundary, so 01:00 comes after 23:00).
//
//   actsCard(ctx, { overlay, manifest, show, shows, overlays, onSaved }) → { el, unsaved() } or
//   undefined when there is nothing to show (not a TAKEOVER, or a role that can neither read
//   shows nor make one).
import * as api from './api.js';
import { field, h, mount, run, toast } from './dom.js';
import { nightBoundary } from './night.js';
import { freeName, readsLineup, twinsOf } from './show-from-overlay.js';
import { browserZone, dateLabel, showDayNow } from './show-day.js';
import { timeInput, timeProblem } from './time-field.js';

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_FIELDS = ['time', 'name', 'b2b', 'headliner', 'closer', 'logo'];
const list = (v) => (Array.isArray(v) ? v : []);
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const andList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
// A slot as the API takes it: nothing the server added (startAt, clock flags).
const slotOf = (s) => Object.fromEntries(SLOT_FIELDS.filter((k) => s?.[k] !== undefined && s[k] !== '').map((k) => [k, s[k]]));
// What this card edits of a show, to tell an edit made elsewhere from one that touched it.
const editedOf = (s) => JSON.stringify([list(s?.lineup).map(slotOf), s?.date, s?.goLive || null]);
class Problem extends Error {
  constructor(message, el) {
    super(message);
    this.el = el;
  }
}

export function actsCard(ctx, { overlay, manifest, show, shows = [], overlays = [], onSaved } = {}) {
  if (!overlay || !readsLineup(manifest) || !ctx.can('timeline:read')) return undefined;
  const canWrite = ctx.can('timeline:write');
  if (!show && !canWrite) return undefined;
  const card = h('section.card.stack.acts-tonight');
  let base = show; // the show as read (its If-Match), or none yet
  let rows = [];
  let saved = '';
  let dateInput;
  let goLiveInput;
  const zone = () => base?.timezone || browserZone();

  const current = () => JSON.stringify([rows.map((r) => [r.slot.time || '', String(r.slot.name || '').trim()]), dateInput?.value, goLiveInput?.value || '']);
  const unsaved = () => (canWrite && current() !== saved ? 'Your changes to tonight\'s acts are lost.' : '');

  function draw() {
    rows = list(base?.lineup).map((s) => ({ slot: slotOf(s) }));
    dateInput = h('input', { type: 'date', value: base?.date || showDayNow(zone()), required: true, disabled: !canWrite });
    goLiveInput = timeInput({ value: base?.goLive || '', disabled: !canWrite });
    paint();
    saved = current();
  }

  function paint() {
    const body = h('div.stack');
    const drawRows = () => mount(body, rows.length
      ? rows.map((r, i) => rowEl(r, i, drawRows))
      : h('p.muted', canWrite ? 'No acts yet: add the night\'s acts with their start times.' : 'No acts yet.'));
    drawRows();
    const add = canWrite ? h('button.btn', { type: 'button', onclick: () => {
      rows.push({ slot: { time: '', name: '' } });
      drawRows();
      body.querySelector('.act-row:last-child input')?.focus();
    } }, 'Add act') : null;
    const save = canWrite ? h('button.btn.primary', { type: 'button', onclick: () => run(save, submit) }, base ? 'Save acts' : 'Save acts and make the show') : null;
    const more = base ? h('a', { href: `#/shows/${api.seg(base.id)}?tab=lineup` }, 'More: the show\'s page') : null;
    const twins = base ? [] : twinsOf(overlay, overlays);
    mount(card,
      h('div.card-head', h('h2', 'Acts tonight'), more ? h('div.actions', more) : null),
      h('p.small.muted', base
        ? `Who plays when, in "${base.name}": its overlays show who's on from these times.`
        : `Type who plays when. Saving makes a show for ${andList([overlay.slug, ...twins.map((o) => o.slug)].map((s) => `"${s}"`))}, so ${twins.length ? 'they show' : 'it shows'} who's on.`),
      h('div.inline-form.acts-night',
        field('Date', dateInput),
        field('Goes live at', goLiveInput),
        h('span.small.muted', zone().replace(/_/g, ' '))),
      body,
      canWrite ? h('div.row', add, save) : null);
  }

  function rowEl(r, i, redraw) {
    const time = timeInput({ value: r.slot.time || '', required: true, disabled: !canWrite, 'aria-label': `Act ${i + 1}: start time`, dataset: { field: 'time' }, oninput: (e) => { r.slot.time = e.target.value; } });
    const name = h('input', { type: 'text', value: r.slot.name || '', maxlength: 80, autocomplete: 'off', placeholder: 'Act', disabled: !canWrite, 'aria-label': `Act ${i + 1}: name`, dataset: { field: 'name' }, oninput: (e) => { r.slot.name = e.target.value; } });
    const remove = canWrite ? h('button.btn.small', { type: 'button', 'aria-label': `Remove act ${i + 1}${r.slot.name ? `, ${r.slot.name}` : ''}`, onclick: () => {
      rows.splice(i, 1);
      redraw();
    } }, 'Remove') : null;
    return h('div.row.act-row', time, name, remove);
  }

  // The acts as they are to be saved, in the night's order; a time or name missing says which act.
  function lineup() {
    const out = [];
    const boxes = [...card.querySelectorAll('.act-row')];
    rows.forEach((r, i) => {
      const slot = r.slot;
      const named = String(slot.name || '').trim();
      if (!slot.time && !named) return; // an empty row: left out
      const who = `Act ${i + 1}${named ? `, ${named}` : ''}`;
      const problem = timeProblem(slot.time, who, { missing: `${who} needs a start time.` });
      if (problem) throw new Problem(problem, boxes[i]?.querySelector('[data-field="time"]'));
      if (!named) throw new Problem(`${who} needs a name.`, boxes[i]?.querySelector('[data-field="name"]'));
      out.push({ ...slot, name: named });
    });
    const b = nightBoundary(TIME.test(goLiveInput.value) ? goLiveInput.value : undefined);
    const key = (s) => (minutes(s.time) - minutes(b) + 1440) % 1440;
    return out.map((s, i) => ({ s, i })).sort((x, y) => key(x.s) - key(y.s) || x.i - y.i).map((x) => x.s);
  }

  async function submit() {
    let acts;
    try {
      if (!DATE.test(dateInput.value)) throw new Problem('Pick the date of the show.', dateInput);
      const late = timeProblem(goLiveInput.value, 'The go-live time');
      if (late) throw new Problem(late, goLiveInput);
      acts = lineup();
    } catch (err) {
      err.el?.focus();
      toast(err.message, { kind: 'error' });
      return;
    }
    if (!base) {
      const twins = twinsOf(overlay, overlays);
      const made = await api.post('/api/v1/shows', {
        name: freeName(manifest?.name || overlay.slug, shows),
        overlays: [overlay.id, ...twins.map((o) => o.id)],
        date: dateInput.value,
        timezone: zone(),
        ...(goLiveInput.value ? { goLive: goLiveInput.value } : {}),
        lineup: acts,
      });
      saved = current();
      toast(`Saved ${acts.length === 1 ? '1 act' : `${acts.length} acts`} in the new show "${made.name}" (${dateLabel(made.date)}), with ${andList(list(made.members))}.`, { ms: 6000 });
      onSaved?.(made);
      return;
    }
    const patch = { lineup: acts };
    if (dateInput.value !== base.date) patch.date = dateInput.value;
    if ((goLiveInput.value || null) !== (base.goLive || null)) patch.goLive = goLiveInput.value || null;
    let out;
    try {
      out = await api.patch(`/api/v1/shows/${api.seg(base.id)}`, patch, { ifMatch: base });
    } catch (err) {
      if (err?.status === 404) {
        toast(`"${base.name}" was deleted meanwhile (someone else, or another tab): nothing was saved.`, { kind: 'error', ms: 10000 });
        onSaved?.();
        return;
      }
      if (err?.status !== 412) throw err;
      // Edited meanwhile (H16). What this card edits as it was: the edit was elsewhere, so the
      // acts here stay, to save again; else the latest is shown, to make the change on.
      const before = editedOf(base);
      const fresh = await api.get(`/api/v1/shows/${api.seg(base.id)}`);
      if (editedOf(fresh) === before) {
        base = fresh;
        toast('The show was edited since this page read it, but not its acts, date or go-live. Your acts are still here: save again.', { kind: 'error', ms: 10000 });
      } else {
        base = fresh;
        draw();
        toast('Tonight\'s acts changed since this page read them: this is the latest. Make your change again.', { kind: 'error', ms: 10000 });
      }
      return;
    }
    base = out;
    draw();
    toast(`Saved tonight's acts in "${out.name}": its overlays show them now.`);
  }

  draw();
  return { el: card, unsaved };
}
