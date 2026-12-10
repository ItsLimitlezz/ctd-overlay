// The timeline (09 §9.3–9.6): a show runs itself. Each show has cues, actions at absolute
// instants, and the server fires them on its own clock, with every browser closed, through a
// restart mid-show.
//
//   store collection "cues"        one record per cue (id cue_…): { showId, at (epoch ms), time?,
//                                  night?, label?, action, status, order, generated?, key?,
//                                  edited?, removed?, firedAt?, error?, prev?, stepsDone? }
//   store collection "show_plans"  a show's configuration saved for a future date (id plan_…)
//
// Scheduler rules (09 §9.4): it ticks every second and fires each armed cue whose time has come;
// a cue more than five minutes late is marked missed, never fired, so a wrong date or a restart
// after downtime can't replay a night's graphics at once; a cue is written as fired before its
// effect is published, so a crash can't fire it twice; the operator can fire now, skip or re-arm
// (one cue, or every cue still to come at once), and each of those goes to the audit log
// (07 §7.12). What fell due while the platform was down waits a few seconds after startup, so the
// overlays' pages are back to see it, and its lateness is judged as of startup.
//
// One rule above the others: nothing that happened fires again by itself. A cue set at a time of
// the show ("01:00") belongs to the show's night: it moves when the show's date, zone or day
// boundary changes; a new night arms it again only for a time still to come (a past one is
// missed), and going back to a night gives back what happened on it. A cue set at an instant (an
// ISO date-time) stays where it is.
//
// A recipe (09 §9.5) generates cues from the lineup: at each slot's start, that act is on and its
// title card shows (the headliner's own intro instead, where the template has one); the Event
// Intro some minutes in; now-playing every few minutes until the next slot. Generated cues are
// kept by a key (the slot's time and act, and what the cue does), so a lineup edit rebuilds them:
// a cue that still exists keeps its status; one whose time has passed is never made again by a
// rebuild (only a night's first build catches up the last five minutes); one that no longer
// exists goes if it was still to come and stays as history if it happened; one the operator
// edited stays theirs, and one they deleted stays deleted. Only what the members' templates offer
// is generated: an action, or a timed scene played as one, which plays only while the show is on
// its program (it would take the operator off a BRB otherwise; fired by hand, it plays anyway).
// What the templates offer is read when the show changes or is built: after changing a member's
// template, build again. A cue made by hand does the same with an act: a title card or now-playing
// names it (args.name), and, to put the act on as it shows (v0's DJ cues), it is a sequence of the
// act's show.slot and then its card, at the same instant. Who's on is the operator's: a cue the
// timeline fires never takes it back to an act the night has moved past, nor shows a card about
// one, and an act put on skips what was still to come for the acts before it (actOn).
//
// A planned show (09 §9.6) is activated at the day boundary of its date, in the show's zone and
// with its boundary as they are then: its lineup and times become the show's, overlay settings it
// carries are applied to the show's members, and the timeline rebuilds. A plan never changes a
// show on air: it waits. Plans more than 14 days past are pruned, with the cues of past nights. A
// plan not yet applied can be replaced whole, or applied by hand before its day (v0's "Load now");
// one the show couldn't take (a lineup too large to send) is refused when saved, and by hand.
//
// The acts of every lineup, the shows' and their plans', are the names a lineup is offered (v0's
// roster), worked out on each read.
import { newId } from '../ids.js';
import { mediaUrl } from '../media/library.js';
import { jsonBytes, SAVED_BYTES, validateSettings } from '../templates/settings.js';
import { DEFAULT_RECIPE } from './recipe.js';
import { ShowError } from './registry.js';
import { isDate, isTime, nightBoundary, resolveTime, showDay } from './time.js';

export const TICK_MS = 1000;
export const GRACE_MS = 5 * 60 * 1000;
export const RECONNECT_MS = 5000; // overlay pages retry every 0.7 s while the server is down
export const PLAN_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export { DEFAULT_RECIPE };
export const MAX_CUES = 2000;
const MAX_STEPS = 20;
const LAST_SLOT_MS = 2 * 60 * 60 * 1000; // now-playing for the last act runs this long at most
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_RETRY_MS = 5 * 60 * 1000; // a plan whose show is on air looks again this often
const PLAN_AHEAD_DAYS = 3 * 366;
const LATER = { webhook: 'step 20, with webhooks' };
// What each type of action and a sequence's step take (a recipe: DEFAULT_RECIPE's fields), and
// nothing else: an unknown field is refused, never dropped (03 §3.1, 07 §7.11), so a misspelt
// "transiton" isn't a cue that quietly fades.
const ACTION_FIELDS = { 'show.scene': ['scene', 'transition'], 'overlay.action': ['name', 'args'], 'show.slot': ['slot'], 'media.play': ['mediaId'], 'media.stop': ['mediaId'], 'connector.action': ['connection', 'connector', 'name', 'args'], sequence: ['steps'] };
// The cards about an act (09 §9.3, the recipe's of §9.5, and now-playing held until hidden): a cue
// names the act in args.name (and who plays with them in args.b2b), as the recipe does; without
// it, the card is about whoever is on when it fires. An act is named as a lineup's is (at most 80
// characters); one not in the lineup shows by that name.
export const ACT_CARDS = ['titleCard', 'nowPlaying', 'nowPlayingHold'];
const ACT_CHARS = 80;
const CONNECTOR_ACTION = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const STEP_FIELDS = ['offsetMs', 'action'];
const ACTION_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const SCENE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const MEDIA_ID = /^med_[0-9A-Z]{26}$/;
const CUE_ID = /^cue_[0-9A-Z]{26}$/;
const OVERLAY_ID = /^ovl_[0-9A-Z]{26}$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))$/;
const MAX_DELAY = 2 ** 31 - 1;

// An act's name as names are told apart (letter case and spacing aside), and an act's place in the
// list of acts (GET /acts): latest night first (each digit of its date turned around), then by name.
const actName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
export const actKey = (a) => `${a.date.replace(/\d/g, (d) => String(9 - Number(d)))}|${actName(a.name)}`;

// connectors: the connector host (connectors/host.js), which checks and runs connector.action cues.
export function createTimeline({ store, shows, overlays, media, connectors, log, now = Date.now, timers = { setInterval, clearInterval, setTimeout, clearTimeout }, record = () => {} }) {
  const armed = new Map(); // cue id → { showId, at, order }: what the tick looks at
  const planTimers = new Map(); // plan id → timer
  const stepTimers = new Map(); // cue id → Set of timers for the later steps of its sequence
  let ticker = null;
  let lastPrune = 0;
  let startedAt = -Infinity;
  const heldAtStart = new Set(); // armed cues that fell due while the platform was down
  let resume = null; // the timer that goes on with sequences a stop cut short
  let stopped = false;

  function* list(collection) {
    for (let after = ''; ;) {
      const page = store.list(collection, { after, limit: 1000 });
      yield* page;
      if (page.length < 1000) break;
      after = page[page.length - 1].id;
    }
  }
  const cuesOf = (showId) => [...list('cues')].filter((c) => c.data.showId === showId);
  // Cues in time order: at one instant, by their order (a slot before its title card), then made first.
  const inOrder = (a, b) => a.data.at - b.data.at || (a.data.order || 0) - (b.data.order || 0) || (a.id < b.id ? -1 : 1);
  const bad = (msg) => { throw new ShowError(msg, 'invalid'); };
  // The API's own refusal of an unknown field (http/api.js), for a field of a fixed shape.
  const known = (value, fields, what, whose) => {
    const extra = Object.keys(value).filter((k) => !fields.includes(k));
    if (extra.length) throw new ShowError(`Unknown field${extra.length > 1 ? 's' : ''} in ${what}: ${extra.join(', ')}. ${whose} takes ${fields.join(', ')}.`, 'unknown-field');
  };
  const arm = (doc) => armed.set(doc.id, { showId: doc.data.showId, at: doc.data.at, order: doc.data.order || 0 });
  function stopSteps(id) {
    for (const h of stepTimers.get(id) || []) timers.clearTimeout(h);
    stepTimers.delete(id);
  }
  function drop(id) {
    store.delete('cues', id);
    armed.delete(id);
    stopSteps(id);
  }
  // Saves a cue and keeps the scheduler's view of it in step.
  function save(id, data) {
    const doc = store.put('cues', id, data);
    if (doc.data.status === 'armed' && !doc.data.removed) arm(doc);
    else armed.delete(id);
    return doc;
  }

  // ---- cues ----------------------------------------------------------------------------------
  // A cue as the API shows it (cue.schema.json): instants as ISO strings.
  function view(doc) {
    const d = doc.data;
    return {
      id: doc.id,
      rev: doc.rev,
      at: new Date(d.at).toISOString(),
      order: d.order || 0,
      ...(d.time ? { time: d.time } : {}),
      ...(d.clock ? { [d.clock === 'gap' ? 'clockGap' : 'clockOverlap']: true } : {}),
      ...(d.label ? { label: d.label } : {}),
      action: d.action,
      status: d.status,
      ...(d.generated ? { generated: true } : {}),
      ...(d.edited ? { edited: true } : {}),
      ...(d.firedAt ? { firedAt: new Date(d.firedAt).toISOString() } : {}),
      ...(d.action?.type === 'sequence' && Number.isInteger(d.stepsDone) ? { stepsDone: d.stepsDone } : {}),
      ...(d.error ? { error: d.error } : {}),
    };
  }

  function cleanAction(action, depth = 0) {
    if (!action || typeof action !== 'object' || Array.isArray(action)) bad('"action" must be an object with a "type".');
    const { type } = action;
    if (Object.hasOwn(LATER, type)) throw new ShowError(`"${type}" cues arrive in ${LATER[type]}.`, 'not-yet');
    if (Object.hasOwn(ACTION_FIELDS, type)) known(action, ['type', ...ACTION_FIELDS[type]], depth ? 'a step\'s "action"' : '"action"', `An action of type ${type}`);
    switch (type) {
      case 'show.scene':
        if (typeof action.scene !== 'string' || !SCENE_ID.test(action.scene)) bad('a show.scene cue needs "scene", a scene id.');
        if (action.transition !== undefined && (typeof action.transition !== 'string' || !SCENE_ID.test(action.transition))) bad('"transition" must be a transition id (cut, fade, or one the template declares).');
        return { type, scene: action.scene, ...(action.transition ? { transition: action.transition } : {}) };
      case 'overlay.action': {
        if (typeof action.name !== 'string' || !ACTION_ID.test(action.name)) bad('an overlay.action cue needs "name", an action id.');
        const args = action.args ?? {};
        let size = Infinity;
        try { size = Buffer.byteLength(JSON.stringify(args)); } catch { /* too deep to measure: too large */ }
        if (!args || typeof args !== 'object' || Array.isArray(args) || size > 4096) bad('"args" must be an object of at most 4096 bytes.');
        const kept = ACT_CARDS.includes(action.name) ? actArgs(args) : args;
        return { type, name: action.name, ...(Object.keys(kept).length ? { args: kept } : {}) };
      }
      case 'show.slot':
        // A position, or an act's name (which follows the act through lineup edits).
        if (typeof action.slot === 'string' ? !action.slot.trim() || action.slot.length > 80 : !Number.isInteger(action.slot) || action.slot < 0) bad('a show.slot cue needs "slot": an act\'s name, or a lineup position.');
        return { type, slot: typeof action.slot === 'string' ? action.slot.trim() : action.slot };
      case 'media.play': {
        const doc = typeof action.mediaId === 'string' && MEDIA_ID.test(action.mediaId) ? media.get(action.mediaId) : undefined;
        if (!doc) bad('a media.play cue needs "mediaId", an uploaded file (skp media list).');
        return { type, mediaId: action.mediaId };
      }
      case 'media.stop':
        if (action.mediaId !== undefined && (typeof action.mediaId !== 'string' || !MEDIA_ID.test(action.mediaId))) bad('"mediaId" is a media id (med_…).');
        return { type, ...(action.mediaId ? { mediaId: action.mediaId } : {}) };
      case 'connector.action': {
        // A connection's action (obs.setScene, 06 §6.9): named by the connection's id, or by its
        // connector when one connection of it is on (09 §9.3's { connector: "obs", … }).
        const ref = action.connection ?? action.connector;
        if ((action.connection === undefined) === (action.connector === undefined) || typeof ref !== 'string') bad('a connector.action cue names "connection" (its id) or "connector" (when one connection of it is on), not both.');
        if (typeof action.name !== 'string' || !CONNECTOR_ACTION.test(action.name)) bad('a connector.action cue needs "name", the action (setScene …).');
        const args = action.args ?? {};
        let size = Infinity;
        try { size = Buffer.byteLength(JSON.stringify(args)); } catch { /* too deep to measure: too large */ }
        if (!args || typeof args !== 'object' || Array.isArray(args) || size > 4096) bad('"args" must be an object of at most 4096 bytes.');
        if (!connectors) throw new ShowError('Connections aren\'t available here.', 'not-yet');
        try {
          connectors.checkAction(ref, action.name);
        } catch (err) {
          bad(`${err.message}`);
        }
        return { type, ...(action.connection !== undefined ? { connection: action.connection } : { connector: action.connector }), name: action.name, ...(Object.keys(args).length ? { args } : {}) };
      }
      case 'sequence': {
        if (depth > 0) bad('a sequence can\'t hold another sequence.');
        if (!Array.isArray(action.steps) || !action.steps.length || action.steps.length > MAX_STEPS) bad(`a sequence needs "steps": 1 to ${MAX_STEPS}.`);
        const steps = action.steps.map((s, i) => {
          if (!s || !Number.isInteger(s.offsetMs) || s.offsetMs < 0 || s.offsetMs > 60 * 60 * 1000) bad('each step needs "offsetMs", 0 to an hour.');
          known(s, STEP_FIELDS, `step ${i + 1}`, 'A step');
          return { offsetMs: s.offsetMs, action: cleanAction(s.action, depth + 1) };
        });
        return { type, steps: steps.sort((a, b) => a.offsetMs - b.offsetMs) };
      }
      default:
        return bad(`"action.type" must be one of show.scene, overlay.action, show.slot, media.play, media.stop, connector.action or sequence (${Object.keys(LATER).join(' and ')} comes later).`);
    }
  }

  // A card's act: its name and partner as text, trimmed; empty (or null) is whoever is on. Other
  // args are the template's, as they are.
  function actArgs(args) {
    const out = { ...args };
    for (const [key, what] of [['name', 'the act\'s name'], ['b2b', 'who plays with them']]) {
      if (out[key] === undefined || out[key] === null || (typeof out[key] === 'string' && !out[key].trim())) {
        delete out[key];
        continue;
      }
      if (typeof out[key] !== 'string' || out[key].length > ACT_CHARS) bad(`"args.${key}" is ${what}: text, at most ${ACT_CHARS} characters.`);
      out[key] = out[key].trim();
    }
    if (out.b2b && !out.name) bad('"args.b2b" goes with "args.name": who plays with that act.');
    return out;
  }

  function cleanLabel(label) {
    if (label === undefined || label === null || label === '') return undefined;
    if (typeof label !== 'string' || label.length > 120) bad('"label" is text, at most 120 characters.');
    return label.trim() || undefined;
  }

  // When a cue is: a time of the show ("01:00"), resolved like the lineup's (09 §9.2) and kept
  // with the night it is for, or an ISO date-time with its offset (a real one: no 30 February).
  function when(show, at) {
    if (typeof at === 'string' && isTime(at)) {
      const r = resolveTime(show.date, at, show);
      return { at: r.at, time: at, night: show.date, ...(r.gap ? { clock: 'gap' } : r.overlap ? { clock: 'overlap' } : {}) };
    }
    const m = typeof at === 'string' ? ISO.exec(at) : null;
    const t = m ? Date.parse(at) : NaN;
    const real = m && isDate(`${m[1]}-${m[2]}-${m[3]}`) && Number(m[4]) < 24 && Number(m[5]) < 60 && Number(m[6] ?? 0) < 60 && (!m[8] || (Number(m[8]) < 24 && Number(m[9]) < 60));
    if (!real || !Number.isFinite(t)) bad('"at" must be a time of the show (HH:MM) or an instant with its offset (2026-10-17T02:30:00Z).');
    return { at: t };
  }

  function add(showRef, input, { actor = 'operator' } = {}) {
    const show = shows.get(showRef);
    if (!input || typeof input !== 'object' || Array.isArray(input)) bad('A cue is an object: { at, action, label? }.');
    if (cuesOf(show.id).filter((c) => !c.data.removed).length >= MAX_CUES) throw new ShowError(`A show has at most ${MAX_CUES} cues.`, 'too-many', 409);
    const label = cleanLabel(input.label);
    const data = { showId: show.id, ...when(show, input.at), action: cleanAction(input.action), status: 'armed', order: 0, ...(label ? { label } : {}), actor };
    const doc = store.put('cues', newId('cue'), data, { ifRev: 0 });
    arm(doc);
    log.info('cue added', { show: show.id, cue: doc.id, at: new Date(data.at).toISOString(), action: data.action.type, actor });
    return view(doc);
  }

  function cueOf(showRef, cueId) {
    const show = shows.get(showRef);
    const doc = typeof cueId === 'string' && CUE_ID.test(cueId) ? store.get('cues', cueId) : undefined;
    if (!doc || doc.data.showId !== show.id || doc.data.removed) throw new ShowError(`The show has no cue "${cueId}".`, 'not-found', 404);
    return { show, doc };
  }

  // An edit by hand: a generated cue keeps its key (so a rebuild doesn't make it again) but the
  // recipe leaves it as the operator left it. An edit that changes nothing changes nothing.
  function update(showRef, cueId, patch) {
    const { show, doc } = cueOf(showRef, cueId);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) bad('The change is an object: { at?, action?, label? }.');
    if (doc.data.status === 'fired') throw new ShowError('That cue has fired; re-arm it to change it.', 'fired', 409);
    const next = { ...doc.data };
    if (patch.at !== undefined) {
      const w = when(show, patch.at);
      delete next.time;
      delete next.clock;
      if (!next.generated) delete next.night; // a generated cue stays the night's it was made for
      next.at = w.at;
      if (w.time) Object.assign(next, { time: w.time, night: show.date, ...(w.clock ? { clock: w.clock } : {}) });
    }
    if (patch.action !== undefined) next.action = cleanAction(patch.action);
    if (patch.label !== undefined) {
      const label = cleanLabel(patch.label);
      if (label) next.label = label;
      else delete next.label;
    }
    const same = JSON.stringify(next) === JSON.stringify(doc.data);
    if (same) return view(doc);
    if (next.generated) next.edited = true;
    return view(save(doc.id, next));
  }

  // A generated cue the operator deletes stays deleted (kept as a hidden marker, so a rebuild
  // doesn't make it again); any other is removed.
  function remove(showRef, cueId) {
    const { doc } = cueOf(showRef, cueId);
    stopSteps(doc.id);
    if (doc.data.generated) save(doc.id, { ...doc.data, removed: true });
    else drop(doc.id);
    return { id: doc.id };
  }

  // Operator overrides (09 §9.4), always available, and recorded. Skipping a sequence that is
  // playing stops its remaining steps.
  function override(showRef, cueId, op, { actor = 'operator' } = {}) {
    const { show, doc } = cueOf(showRef, cueId);
    let result;
    if (op === 'fire') result = fire(doc, { manual: true, actor });
    else if (op === 'skip') {
      if (doc.data.status === 'fired' && stepTimers.has(doc.id)) {
        stopSteps(doc.id);
        result = view(save(doc.id, { ...doc.data, stepsDone: doc.data.action.steps.length, error: 'its remaining steps were skipped' }));
      } else if (doc.data.status !== 'armed') {
        throw new ShowError(`Only an armed cue can be skipped; this one is ${doc.data.status}.`, 'not-armed', 409);
      } else result = view(save(doc.id, { ...doc.data, status: 'skipped' }));
    } else if (op === 'rearm') {
      const next = { ...doc.data, status: 'armed' };
      for (const k of ['firedAt', 'error', 'stepsDone']) delete next[k];
      stopSteps(doc.id);
      result = view(save(doc.id, next));
    } else throw new ShowError('The override is fire, skip or rearm.', 'invalid');
    log.info(`cue ${op === 'fire' ? 'fired by hand' : op === 'skip' ? 'skipped' : 're-armed'}`, { show: show.id, cue: doc.id, actor });
    record(`cue.${op}`, { actor, target: doc.id, show: show.id, type: doc.data.action.type });
    return result;
  }

  // Re-arm all (v0's "re-arm"), one override for the night: every cue still to come that isn't
  // armed (skipped, or fired early by hand) is armed again. A cue whose time has passed stays as
  // it is: armed, it would be missed, or fire at once within the grace window, so that is re-armed
  // one by one. Another night's generated cues are its history, and stay so.
  function rearmAll(showRef, { actor = 'operator' } = {}) {
    const show = shows.get(showRef);
    const t = now();
    const done = [];
    for (const doc of cuesOf(show.id)) {
      const d = doc.data;
      if (d.removed || d.status === 'armed' || d.at <= t || (d.generated && d.night !== show.date)) continue;
      const next = { ...d, status: 'armed' };
      for (const k of ['firedAt', 'error', 'stepsDone']) delete next[k];
      stopSteps(doc.id);
      done.push(save(doc.id, next));
    }
    log.info('cues re-armed', { show: show.id, cues: done.length, actor });
    record('cue.rearm-all', { actor, target: show.id, show: show.id, cues: done.length });
    return done.sort(inOrder).map(view);
  }

  // Fires a cue: written as fired first (durable before visible), then its effect.
  function fire(doc, { manual = false, actor = 'timeline' } = {}) {
    armed.delete(doc.id);
    stopSteps(doc.id);
    const data = { ...doc.data, status: 'fired', firedAt: now() };
    delete data.error;
    if (data.action.type === 'sequence') data.stepsDone = 0;
    else delete data.stepsDone;
    let saved = store.put('cues', doc.id, data);
    try {
      if (data.action.type === 'sequence') saved = runSteps(saved, { actor, manual });
      else later(doc.id, apply(doc.data.showId, doc.data.action, { actor, manual, key: recipeKey(doc.data) }));
      log.info('cue fired', { show: doc.data.showId, cue: doc.id, action: doc.data.action.type, manual, actor, lateMs: Math.max(0, now() - doc.data.at) });
    } catch (err) {
      saved = noteError(doc.id, err);
    }
    return view(saved);
  }

  // An action that finishes later (a connection's, which goes over the network): its failure is
  // the cue's error when it comes. A cue is fired when its action starts; nothing waits for it.
  function later(id, out, prefix = '') {
    if (!out || typeof out.then !== 'function') return;
    out.then(undefined, (err) => {
      if (stopped) return;
      try { noteError(id, err, prefix); } catch (e) { log.error('a cue\'s failure could not be recorded', { cue: id, err: e.message }); }
    });
  }

  function noteError(id, err, prefix = '') {
    const cur = store.get('cues', id);
    const error = `${prefix}${err instanceof ShowError ? err.message : `failed: ${err.message}`}`;
    if (err instanceof ShowError) log.warn('a cue fired but did nothing', { cue: id, err: error });
    else log.error('a cue\'s action failed', { cue: id, err });
    return cur ? store.put('cues', id, { ...cur.data, error: cur.data.error ? `${cur.data.error}; ${error}` : error }) : cur;
  }

  // A sequence's steps, each written as done before it is applied, so a restart in the middle
  // goes on from the next one (resume) and never repeats one; a step that fails doesn't stop the
  // others.
  function runSteps(doc, { actor, manual }) {
    const { steps } = doc.data.action;
    let cur = doc;
    for (let i = cur.data.stepsDone || 0; i < steps.length; i++) {
      const at = cur.data.firedAt + steps[i].offsetMs;
      if (at > now()) {
        schedule(cur.id, i, at, { actor, manual });
        continue;
      }
      if (now() - at > GRACE_MS) {
        cur = store.put('cues', cur.id, { ...cur.data, stepsDone: i + 1 });
        cur = noteError(cur.id, new ShowError('it was due while the platform was down', 'missed'), `step ${i + 1}: `);
        continue;
      }
      cur = store.put('cues', cur.id, { ...cur.data, stepsDone: i + 1 });
      try { later(cur.id, apply(cur.data.showId, steps[i].action, { actor, manual }), `step ${i + 1}: `); } catch (err) { cur = noteError(cur.id, err, `step ${i + 1}: `); }
    }
    return cur;
  }

  function schedule(id, i, at, { actor, manual }) {
    const h = timers.setTimeout(() => {
      stepTimers.get(id)?.delete(h);
      if (stepTimers.get(id)?.size === 0) stepTimers.delete(id);
      if (stopped) return;
      const cur = store.get('cues', id);
      if (!cur || cur.data.removed || cur.data.status !== 'fired' || (cur.data.stepsDone || 0) !== i) return;
      const saved = store.put('cues', id, { ...cur.data, stepsDone: i + 1 });
      try { later(id, apply(saved.data.showId, saved.data.action.steps[i].action, { actor, manual }), `step ${i + 1}: `); } catch (err) { noteError(id, err, `step ${i + 1}: `); }
      // The next one, now this one is done (its own timer may already be set).
      const next = store.get('cues', id);
      if (next && i + 1 < next.data.action.steps.length && !stepTimers.has(id)) runSteps(next, { actor, manual });
    }, Math.max(0, at - now()));
    h?.unref?.();
    if (!stepTimers.has(id)) stepTimers.set(id, new Set());
    stepTimers.get(id).add(h);
  }

  // key: a recipe's cue's (checkAct).
  function apply(showId, action, { actor, manual, key }) {
    switch (action.type) {
      case 'show.scene':
        shows.take(showId, action.scene, { transition: action.transition || 'fade', actor });
        return;
      case 'overlay.action': {
        if (!manual) checkAct(showId, action, key);
        // An action, or a timed scene played as one (the Event Intro, a headliner intro): that
        // takes the show's scene, so on its own it plays only from program.
        const offer = shows.offers(showId, action.name);
        if (!offer.action && offer.timed) {
          if (!offer.onProgram && !manual) throw new ShowError(`Not shown: the show was on "${offer.current}", and "${action.name}" plays from the program scene only.`, 'not-on-program');
          shows.take(showId, action.name, { transition: 'fade', actor });
        } else shows.trigger(showId, action.name, { args: action.args || {}, actor });
        return;
      }
      case 'show.slot':
        if (!manual) checkAct(showId, action, key);
        shows.setSlot(showId, action.slot);
        return;
      case 'media.play': {
        const doc = media.get(action.mediaId);
        if (!doc) throw new ShowError(`The clip ${action.mediaId} is no longer uploaded.`, 'no-media');
        if (doc.data.status !== 'ready') throw new ShowError(`The clip ${action.mediaId} isn't ready (${doc.data.status}).`, 'no-media');
        shows.media(showId, 'play', { mediaId: action.mediaId, url: mediaUrl(doc) });
        return;
      }
      case 'media.stop':
        shows.media(showId, 'stop', action.mediaId ? { mediaId: action.mediaId } : {});
        return;
      case 'connector.action':
        if (!connectors) throw new ShowError('Connections aren\'t available here.', 'not-yet');
        return connectors.runAction(action.connection ?? action.connector, action.name, action.args || {}, { actor });
      default:
        throw new ShowError(`a cue of type ${action.type} can't fire yet`, 'not-yet');
    }
  }

  // The scheduler: every armed cue whose time has come fires, in time order (at one instant, a
  // slot before its title card); one more than the grace window late is missed. What fell due
  // while the platform was down waits RECONNECT_MS after startup, judged late as of startup.
  function tick() {
    if (stopped) return;
    const t = now();
    const due = [...armed].filter(([, c]) => c.at <= t).sort(([ia, a], [ib, b]) => a.at - b.at || a.order - b.order || (ia < ib ? -1 : 1));
    for (const [id, c] of due) {
      const doc = store.get('cues', id);
      if (!doc || doc.data.status !== 'armed' || doc.data.removed) { armed.delete(id); continue; }
      if (doc.data.at !== c.at) { arm(doc); continue; } // moved meanwhile
      const whileDown = heldAtStart.has(id) && c.at < startedAt;
      const late = (whileDown ? startedAt : t) - c.at;
      if (late > GRACE_MS) {
        heldAtStart.delete(id);
        save(id, { ...doc.data, status: 'missed' });
        log.warn('a cue was more than five minutes late and was not fired', { show: c.showId, cue: id, at: new Date(c.at).toISOString() });
        continue;
      }
      if (whileDown && t < startedAt + RECONNECT_MS) continue; // the overlays' pages first
      heldAtStart.delete(id);
      fire(doc);
    }
  }

  // ---- who's on, and the cues about an act (09 §9.3) --------------------------------------------
  // The night's acts in order: by start, then lineup position. Each slot's id is its time and act
  // (a second slot of both: "#2"), which the recipe's cues are kept by.
  const nightOrder = (show) => show.lineup.map((s, index) => ({ ...s, index })).sort((a, b) => a.startAt - b.startAt || a.index - b.index);
  function slotIds(order) {
    const seen = new Map();
    return order.map((s) => {
      const base = `${s.time}|${s.name}`;
      seen.set(base, (seen.get(base) || 0) + 1);
      return seen.get(base) > 1 ? `${base}#${seen.get(base)}` : base;
    });
  }

  // Where the act an action is about stands, the act on now in mind: "past" (before it in the
  // night's order: the night has moved on), "ahead" (after it), "on", or undefined (nobody is on,
  // or the action is about no act of the lineup: another action, a guest's card). The act is the
  // one a recipe's cue was made for (key: any of its cues is its set's), else a show.slot's (the
  // first of its name, as who's on is set), or the one a card names (every slot of that name).
  function standing(show, action, key) {
    if (!Number.isInteger(show.currentSlot)) return undefined;
    const order = nightOrder(show);
    const on = order.findIndex((s) => s.index === show.currentSlot);
    const made = key ? slotIds(order).indexOf(key.slice(0, key.lastIndexOf(':'))) : -1;
    let places = [];
    if (made >= 0) places = [made];
    else if (action?.type === 'show.slot') {
      const index = typeof action.slot === 'string' ? show.lineup.findIndex((s) => s.name.toLowerCase() === action.slot.toLowerCase()) : action.slot;
      places = [order.findIndex((s) => s.index === index)].filter((p) => p >= 0);
    } else if (action?.type === 'overlay.action' && ACT_CARDS.includes(action.name) && typeof action.args?.name === 'string') {
      const name = actName(action.args.name);
      places = order.flatMap((s, p) => (actName(s.name) === name ? [p] : []));
    }
    if (on < 0 || !places.length) return undefined;
    if (places.every((p) => p < on)) return { where: 'past', on: order[on].name, act: order[places[0]].name };
    if (places.every((p) => p > on)) return { where: 'ahead', on: order[on].name, act: order[places[0]].name };
    return { where: 'on' };
  }

  // A cue the timeline fires never takes the night back: a show.slot for an act before the act on
  // does nothing, nor does a card about such an act; a recipe's cue (key, one the operator hasn't
  // edited) is about its act's set, so besides putting it on, it plays only while that act is on
  // (or nobody is picked yet: not after Nobody on). Fired by hand, a cue plays anyway. The
  // operator's Next act wins over the lineup's times: v0's DJ cues were fired by hand.
  function checkAct(showId, action, key) {
    const show = shows.get(showId);
    const s = standing(show, action, key);
    const shown = action.type === 'overlay.action' ? 'Not shown' : 'Not done';
    if (s?.where === 'past') throw new ShowError(`${shown}: ${s.on} was already on, after ${s.act} in the lineup.`, 'act-passed');
    if (!key || action.type === 'show.slot') return;
    if (s?.where === 'ahead') throw new ShowError(`${shown}: ${s.on} was still on, not ${s.act}.`, 'act-passed');
    if (show.nobodyOn === true) throw new ShowError(`${shown}: nobody was on (Nobody on).`, 'act-passed');
  }
  const recipeKey = (d) => (d.generated && !d.edited ? d.key : undefined);

  // The operator put an act on (PUT /slot): every cue still to come that is only about acts before
  // it (the recipe's for their sets; by hand, their slot and their cards) would do nothing now, so
  // it is skipped at once rather than wait on Live as next. Recorded as one override. A cue about
  // an act after it stays: that act's set is still to come. → { cues, acts }: the cues skipped,
  // and the acts they were about, in the night's order.
  function actOn(showRef, { actor = 'operator' } = {}) {
    const show = shows.get(showRef);
    const done = [];
    const acts = new Set();
    for (const doc of cuesOf(show.id)) {
      const d = doc.data;
      if (d.removed || d.status !== 'armed') continue;
      const steps = d.action.type === 'sequence' ? d.action.steps.map((s) => s.action) : [d.action];
      const where = steps.map((a) => standing(show, a, recipeKey(d)));
      if (!where.every((s) => s?.where === 'past')) continue;
      for (const s of where) acts.add(s.act);
      done.push(save(doc.id, { ...d, status: 'skipped' }));
    }
    if (done.length) {
      log.info('cues of the acts before the one put on skipped', { show: show.id, cues: done.length, actor });
      record('cue.skip-passed', { actor, target: show.id, show: show.id, cues: done.length });
    }
    const order = nightOrder(show).map((s) => s.name);
    return { cues: done.sort(inOrder).map(view), acts: [...acts].sort((a, b) => order.indexOf(a) - order.indexOf(b)) };
  }

  // ---- the recipe (09 §9.5) -------------------------------------------------------------------
  function cleanRecipe(recipe) {
    if (recipe === null) return null;
    if (recipe !== undefined && (typeof recipe !== 'object' || Array.isArray(recipe))) bad('"recipe" is an object, or null to stop generating.');
    if (recipe) known(recipe, Object.keys(DEFAULT_RECIPE), '"recipe"', 'A recipe');
    const r = { ...DEFAULT_RECIPE };
    for (const key of Object.keys(DEFAULT_RECIPE)) if (recipe?.[key] !== undefined) r[key] = recipe[key];
    if (typeof r.titleCard !== 'boolean' || typeof r.headliner !== 'boolean') bad('"titleCard" and "headliner" are true or false.');
    for (const key of ['introOffsetMin', 'nowPlayingEveryMin']) {
      if (r[key] !== null && (!Number.isInteger(r[key]) || r[key] < 1 || r[key] > 240)) bad(`"${key}" is whole minutes, 1 to 240, or null for none.`);
    }
    return r;
  }

  // The cues a recipe makes from the show's lineup, each with its key: the slot's time and act,
  // and what the cue does (now-playing by its minutes into the set, so another interval keeps
  // the ones it shares).
  function generated(show) {
    const r = show.recipe;
    if (!r) return [];
    const cache = new Map();
    const offered = (name) => {
      if (!cache.has(name)) {
        const o = shows.offers(show.id, name);
        cache.set(name, o.action || o.timed);
      }
      return cache.get(name);
    };
    const slots = nightOrder(show);
    const ids = slotIds(slots);
    const out = [];
    const cue = (key, at, label, action, order) => out.push({ key, at, label, action, order });
    slots.forEach((s, i) => {
      const id = ids[i];
      const end = slots.slice(i + 1).find((x) => x.startAt > s.startAt)?.startAt ?? s.startAt + LAST_SLOT_MS;
      // Who's on, by name: it stays the same act if slots are added or removed above it (a second
      // slot of the same act at the same time, by position).
      cue(`${id}:slot`, s.startAt, `${s.name} on`, { type: 'show.slot', slot: id !== `${s.time}|${s.name}` ? s.index : s.name }, 0);
      if (r.headliner && s.headliner && offered('headliner')) cue(`${id}:headliner`, s.startAt, `${s.name}: headliner intro`, { type: 'overlay.action', name: 'headliner' }, 1);
      else if (r.titleCard && offered('titleCard')) cue(`${id}:title`, s.startAt, `${s.name}: title card`, { type: 'overlay.action', name: 'titleCard', args: { name: s.name } }, 1);
      if (r.introOffsetMin !== null && offered('intro')) {
        const at = s.startAt + r.introOffsetMin * 60000;
        if (at < end) cue(`${id}:intro`, at, `${s.name}: Event Intro`, { type: 'overlay.action', name: 'intro' }, 2);
      }
      if (r.nowPlayingEveryMin !== null && offered('nowPlaying')) {
        for (let k = 1; k <= 100; k++) {
          const min = k * r.nowPlayingEveryMin;
          if (s.startAt + min * 60000 >= end) break;
          cue(`${id}:np@${min}`, s.startAt + min * 60000, `${s.name}: now playing`, { type: 'overlay.action', name: 'nowPlaying', args: { name: s.name } }, 3);
        }
      }
    });
    return out.sort((a, b) => a.at - b.at || a.order - b.order);
  }

  // Brings a show's cues in line with it after a change (see the rules at the top).
  function follow(showId) {
    let show;
    try { show = shows.get(showId); } catch { return; }
    const t = now();
    // 1. Cues at a time of the show follow its date and zone.
    for (const doc of cuesOf(show.id).filter((c) => c.data.time && !c.data.removed)) {
      const d = doc.data;
      if (d.night !== show.date && d.generated) continue; // another night's: below
      const r = resolveTime(show.date, d.time, show);
      const next = { ...d, at: r.at };
      delete next.clock;
      if (r.gap || r.overlap) next.clock = r.gap ? 'gap' : 'overlap';
      if (d.night !== show.date) {
        // Another night: what happened on this one is kept; going back to a night gives back
        // what happened on it; otherwise a time still to come is armed, and a past one missed.
        const happened = d.status === 'armed' ? undefined : { night: d.night, status: d.status, ...(d.firedAt ? { firedAt: d.firedAt } : {}), ...(d.error ? { error: d.error } : {}) };
        for (const k of ['firedAt', 'error', 'stepsDone', 'prev']) delete next[k];
        if (d.prev?.night === show.date) Object.assign(next, { status: d.prev.status }, d.prev.firedAt ? { firedAt: d.prev.firedAt } : {}, d.prev.error ? { error: d.prev.error } : {});
        else next.status = r.at > t ? 'armed' : 'missed';
        if (happened) next.prev = happened;
        next.night = show.date;
      } else if (d.status === 'missed' && r.at > t && r.at !== d.at) next.status = 'armed'; // moved to come again
      if (JSON.stringify(next) !== JSON.stringify(d)) save(doc.id, next);
    }
    // 2. Generated cues: another night's still to come go (what happened stays, as history).
    const own = cuesOf(show.id).filter((c) => c.data.generated);
    for (const doc of own.filter((c) => c.data.night !== show.date && c.data.status === 'armed' && !c.data.removed)) drop(doc.id);
    if (!show.recipe) return; // nothing is generated; build(null) cleared what was to come
    const tonight = own.filter((c) => c.data.night === show.date && store.get('cues', c.id));
    const rebuilding = tonight.length > 0;
    const want = new Map(generated(show).map((c) => [c.key, c]));
    for (const stale of tonight) {
      const doc = store.get('cues', stale.id); // as step 1 left it
      const d = doc.data;
      const w = d.key ? want.get(d.key) : undefined;
      if (d.key) want.delete(d.key);
      if (d.removed) continue;
      if (!w) {
        if (d.edited) {
          // Its slot is gone, but the operator's edit stands: theirs now.
          const next = { ...d };
          for (const k of ['generated', 'key', 'edited']) delete next[k];
          save(doc.id, next);
        } else if (d.status === 'armed') drop(doc.id);
        else if (d.key) {
          // It happened: kept as history, and no longer matched.
          const next = { ...d };
          delete next.key;
          save(doc.id, next);
        }
        continue;
      }
      if (d.edited) continue;
      const moved = d.at !== w.at || d.order !== w.order || d.label !== w.label || JSON.stringify(d.action) !== JSON.stringify(w.action);
      if (d.status === 'armed' && moved) save(doc.id, { ...d, at: w.at, order: w.order, label: w.label, action: w.action });
      else if (d.status === 'missed' && w.at > t) save(doc.id, { ...d, at: w.at, order: w.order, label: w.label, action: w.action, status: 'armed' });
    }
    // 3. What is new: armed if still to come; a night's first build also catches up the last
    // GRACE_MS; a rebuild never makes a cue whose time has passed.
    let room = MAX_CUES - cuesOf(show.id).filter((c) => !c.data.removed).length;
    for (const w of want.values()) {
      if (!(w.at > t || (!rebuilding && t - w.at <= GRACE_MS))) continue;
      if (room-- <= 0) {
        log.warn('a show\'s recipe makes more cues than a show can hold; the latest were left out', { show: show.id, max: MAX_CUES });
        break;
      }
      arm(store.put('cues', newId('cue'), { showId: show.id, at: w.at, night: show.date, label: w.label, action: w.action, status: 'armed', order: w.order, generated: true, key: w.key, actor: 'recipe' }, { ifRev: 0 }));
    }
  }

  // POST /shows/{id}/cues/build: sets the show's recipe (the one it has, or the default, unless
  // given) and builds. null stops generating: the generated cues still to come go (except ones the
  // operator edited), and what happened stays, as history.
  function build(showRef, recipe) {
    const show = shows.get(showRef);
    const r = cleanRecipe(recipe === undefined ? show.recipe || undefined : recipe);
    shows.setRecipe(show.id, r); // the show's change listener rebuilds
    if (r === null) {
      for (const c of cuesOf(show.id).filter((x) => x.data.generated && !x.data.edited && (x.data.status === 'armed' || x.data.removed))) drop(c.id);
    }
    return listCues(show.id);
  }

  function listCues(showRef) {
    const show = shows.get(showRef);
    return cuesOf(show.id).filter((c) => !c.data.removed).sort(inOrder).map(view);
  }

  // ---- planned shows (09 §9.6) ---------------------------------------------------------------
  const PLAN_FIELDS = ['goLive', 'dayBoundary', 'lineup'];
  // When a plan's day starts and ends: in the show's zone as it is now, with the day boundary its
  // go-live gives (the plan's, else the show's: time.js nightBoundary). dayBoundary is accepted
  // for older clients and left out (shows.validate).
  function dayOf(plan, show) {
    const goLive = plan.changes.goLive === undefined ? show.goLive : plan.changes.goLive;
    return showDay(plan.date, { timezone: show.timezone, dayBoundary: nightBoundary(goLive || undefined) });
  }
  // A plan keeps its overlay settings by overlay id, which never changes: an overlay renamed before
  // the day still gets them, and a new one that took the old slug doesn't. They are shown by each
  // overlay's slug now; one deleted since, by the slug it had when the plan was saved (kept beside
  // the ids, `overlaySlugs`), unless another overlay has that slug now: then by its id, so the label
  // never names an overlay it isn't. (Plans saved before were keyed by slug, and still are.)
  const slugOf = (key, saved) => {
    if (!OVERLAY_ID.test(key)) return key;
    const was = saved?.[key];
    return store.get('overlays', key)?.data.slug || (was && !overlays.resolve(was) ? was : key);
  };
  function planView(doc) {
    const d = doc.data;
    let activateAt = d.activateAt;
    try { activateAt = dayOf(d, shows.get(d.showId)).start; } catch { /* the show is gone */ }
    return {
      id: doc.id,
      rev: doc.rev,
      date: d.date,
      ...d.changes,
      ...(d.overlaySettings ? { overlaySettings: Object.fromEntries(Object.entries(d.overlaySettings).map(([k, v]) => [slugOf(k, d.overlaySlugs), v])) } : {}),
      activateAt: new Date(activateAt).toISOString(),
      ...(d.activatedAt ? { activatedAt: new Date(d.activatedAt).toISOString() } : {}),
      ...(d.error ? { error: d.error } : {}),
      ...(d.warnings?.length ? { warnings: d.warnings } : {}),
    };
  }

  // A plan as it is saved, from what a client sends (a new one, or one replaced whole: was), checked
  // as the show would check the change (a lineup too large to send to its overlays included), its
  // day still to come and no other plan for its date.
  function cleanPlan(show, input, { was } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !isDate(input.date)) bad('A plan needs "date", YYYY-MM-DD.');
    const unknown = Object.keys(input).filter((k) => k !== 'date' && k !== 'overlaySettings' && !PLAN_FIELDS.includes(k));
    if (unknown.length) bad(`A plan carries ${PLAN_FIELDS.join(', ')} and overlaySettings; not ${unknown.join(', ')}.`);
    const picked = {};
    for (const k of PLAN_FIELDS) if (input[k] !== undefined) picked[k] = input[k];
    const changes = shows.validate(show.id, picked, { date: input.date }); // refused as the show would refuse it
    let overlaySettings;
    let overlaySlugs;
    // The settings as they were read, sent back with the rest of a plan: kept as they are, so one
    // for an overlay that has left the show since doesn't stop the lineup being changed.
    if (was?.data.overlaySettings && input.overlaySettings !== undefined && JSON.stringify(input.overlaySettings) === JSON.stringify(planView(was).overlaySettings)) {
      ({ overlaySettings, overlaySlugs } = was.data);
    } else if (input.overlaySettings !== undefined) {
      if (!input.overlaySettings || typeof input.overlaySettings !== 'object' || Array.isArray(input.overlaySettings)) bad('"overlaySettings" maps overlay slugs to their settings.');
      overlaySettings = {};
      overlaySlugs = {};
      for (const [slug, settings] of Object.entries(input.overlaySettings)) {
        if (!show.members.includes(slug)) bad(`"${slug}" isn't one of the show's overlays.`);
        const r = overlays.resolve(slug); // a member: it resolves
        const problems = !settings || typeof settings !== 'object' || Array.isArray(settings) ? [{ path: '', message: 'must be an object' }]
          : jsonBytes(settings) > SAVED_BYTES ? [{ path: '', message: `is over ${SAVED_BYTES / 1024} KiB` }]
            : r?.template ? validateSettings(r.template.manifest, settings) : [];
        if (problems.length) bad(`The settings for "${slug}" don't fit its template: ${problems.map((p) => `${p.path} ${p.message}`.trim()).join('; ')}.`);
        overlaySettings[r.doc.id] = settings;
        overlaySlugs[r.doc.id] = slug; // its label, should it be deleted before the day
      }
    }
    const plan = { showId: show.id, date: input.date, changes, ...(overlaySettings ? { overlaySettings, overlaySlugs } : {}) };
    const day = dayOf(plan, show);
    if (day.end <= now()) bad('That date is over; a plan is for a show still to come.');
    if (day.start - now() > PLAN_AHEAD_DAYS * DAY_MS) bad('A plan is for the next three years at most.');
    const clash = [...list('show_plans')].find((p) => p.id !== was?.id && p.data.showId === show.id && p.data.date === input.date && !p.data.activatedAt);
    if (clash) throw new ShowError(`The show already has a plan for ${input.date}: change that one, or delete it first.`, 'plan-exists', 409);
    return { ...plan, activateAt: day.start };
  }

  function addPlan(showRef, input) {
    const show = shows.get(showRef);
    const doc = store.put('show_plans', newId('plan'), cleanPlan(show, input), { ifRev: 0 });
    log.info('show planned', { show: show.id, plan: doc.id, date: doc.data.date, activateAt: new Date(doc.data.activateAt).toISOString() });
    armPlan(doc);
    return planView(store.get('show_plans', doc.id) || doc);
  }

  function planOf(showRef, planId) {
    const show = shows.get(showRef);
    const doc = typeof planId === 'string' && /^plan_[0-9A-Z]{26}$/.test(planId) ? store.get('show_plans', planId) : undefined;
    if (!doc || doc.data.showId !== show.id) throw new ShowError(`The show has no plan "${planId}".`, 'not-found', 404);
    return { show, doc };
  }

  // A plan replaced whole (PUT, If-Match): what it carries is what is sent; what is left out the
  // show keeps of its own on that day. One already applied is history: plan the date again.
  function replacePlan(showRef, planId, input) {
    const { show, doc } = planOf(showRef, planId);
    if (doc.data.activatedAt) throw new ShowError(`The plan for ${doc.data.date} has been applied already: plan that date again to change it.`, 'applied', 409);
    const saved = store.put('show_plans', doc.id, cleanPlan(show, input, { was: doc }), { ifRev: doc.rev });
    log.info('show plan changed', { show: show.id, plan: doc.id, date: saved.data.date, activateAt: new Date(saved.data.activateAt).toISOString() });
    armPlan(saved);
    return planView(store.get('show_plans', doc.id) || saved);
  }

  // A plan made the show now, before its day (v0's "Load now"), as its day boundary would: never
  // while the show is live, and recorded (07 §7.12). One the show can't take as it is now (a
  // lineup too large to send) is refused first and stays as it was, to change or apply later.
  function applyPlan(showRef, planId, { actor = 'operator' } = {}) {
    const { show, doc } = planOf(showRef, planId);
    if (doc.data.activatedAt) throw new ShowError(`The plan for ${doc.data.date} has been applied already.`, 'applied', 409);
    if (show.live) throw new ShowError('The show is live: a plan never changes a show on air. Apply it once REC is reset or the show has ended.', 'live', 409);
    shows.validate(show.id, doc.data.changes, { date: doc.data.date });
    timers.clearTimeout(planTimers.get(doc.id));
    planTimers.delete(doc.id);
    activate(doc.id);
    const done = store.get('show_plans', doc.id);
    log.info('planned show applied by hand', { show: show.id, plan: doc.id, date: doc.data.date, actor, ...(done.data.error ? { err: done.data.error } : {}) });
    record('plan.apply', { actor, target: doc.id, show: show.id, date: doc.data.date, ...(done.data.error ? { error: done.data.error } : {}) });
    return planView(done);
  }

  function listPlans(showRef) {
    const show = shows.get(showRef);
    return [...list('show_plans')].filter((p) => p.data.showId === show.id).sort((a, b) => (a.data.date < b.data.date ? -1 : a.data.date > b.data.date ? 1 : 0)).map(planView);
  }

  function dropPlan(id) {
    store.delete('show_plans', id);
    timers.clearTimeout(planTimers.get(id));
    planTimers.delete(id);
  }

  function removePlan(showRef, planId) {
    const { doc } = planOf(showRef, planId);
    dropPlan(doc.id);
    return { id: doc.id };
  }

  // The plan becomes the show: its date and changes, its members' settings, REC and who's on back
  // to before the show; the timeline rebuilds (the show notifies). Never while the show is live.
  function activate(planId) {
    planTimers.delete(planId);
    if (stopped) return;
    const doc = store.get('show_plans', planId);
    if (!doc || doc.data.activatedAt) return;
    const d = doc.data;
    let before;
    try { before = shows.get(d.showId); } catch { return; }
    if (before.live) {
      log.info('a planned show waits for the show to be off air', { show: d.showId, plan: planId });
      const h = timers.setTimeout(() => activate(planId), PLAN_RETRY_MS);
      h?.unref?.();
      planTimers.set(planId, h);
      return;
    }
    // Marked first: the show's change below notifies, and must not activate this plan again.
    const marked = store.put('show_plans', planId, { ...d, activatedAt: now() });
    const warnings = [];
    try {
      // The show's change checked before anything changes: a plan the show can't take leaves its
      // settings, REC and who's on as they were.
      shows.validate(d.showId, d.changes, { date: d.date });
      for (const [key, settings] of Object.entries(d.overlaySettings || {})) {
        const id = OVERLAY_ID.test(key) ? key : overlays.resolve(key)?.doc.id;
        const slug = slugOf(key, d.overlaySlugs);
        if (!id || !before.overlays.includes(id)) {
          warnings.push(`${slug}: no longer one of the show's overlays; its settings were left alone`);
          continue;
        }
        try { overlays.updateSettings(id, settings); } catch (err) { warnings.push(`${slug}: ${err.message}`); }
      }
      if (before.recStartedAt !== undefined) shows.rec(d.showId, 'reset');
      if (before.currentSlot !== undefined || before.nobodyOn) shows.setSlot(d.showId, null, { cleared: true });
      shows.update(d.showId, { ...d.changes, date: d.date });
      if (warnings.length) store.put('show_plans', planId, { ...marked.data, warnings });
      log.info('planned show activated', { show: d.showId, plan: planId, date: d.date, warnings: warnings.length });
    } catch (err) {
      store.put('show_plans', planId, { ...marked.data, error: err.message, ...(warnings.length ? { warnings } : {}) });
      log.warn('a planned show was not activated', { show: d.showId, plan: planId, err: err.message });
    }
  }

  // Arms a plan for the start of its day as the show is now. If its day has begun (the platform
  // was down at the boundary): now, if the day isn't over, else it is marked as passed.
  function armPlan(doc) {
    timers.clearTimeout(planTimers.get(doc.id));
    planTimers.delete(doc.id);
    if (stopped || doc.data.activatedAt) return;
    let day;
    try { day = dayOf(doc.data, shows.get(doc.data.showId)); } catch { return; }
    if (day.start !== doc.data.activateAt) doc = store.put('show_plans', doc.id, { ...doc.data, activateAt: day.start });
    const wait = day.start - now();
    if (wait <= 0) {
      if (day.end > now()) activate(doc.id);
      else store.put('show_plans', doc.id, { ...doc.data, activatedAt: now(), error: 'its day passed while the platform was down' });
      return;
    }
    const h = wait > MAX_DELAY
      ? timers.setTimeout(() => { planTimers.delete(doc.id); const cur = store.get('show_plans', doc.id); if (cur) armPlan(cur); }, MAX_DELAY)
      : timers.setTimeout(() => activate(doc.id), wait);
    h?.unref?.();
    planTimers.set(doc.id, h);
  }

  // A show's plans, in date order; of those whose day has already begun, only the latest is the
  // show (the others are marked as passed by it).
  function armPlans(showId) {
    const mine = [...list('show_plans')].filter((p) => (!showId || p.data.showId === showId) && !p.data.activatedAt).sort((a, b) => (a.data.date < b.data.date ? -1 : 1));
    const begun = new Map(); // show id → its latest plan whose day has begun
    for (const p of mine) {
      let day;
      try { day = dayOf(p.data, shows.get(p.data.showId)); } catch { continue; }
      if (day.start <= now() && day.end > now()) begun.set(p.data.showId, p.id);
    }
    for (const p of mine) {
      const latest = begun.get(p.data.showId);
      if (latest && p.id !== latest && p.data.date < store.get('show_plans', latest).data.date) {
        timers.clearTimeout(planTimers.get(p.id));
        planTimers.delete(p.id);
        store.put('show_plans', p.id, { ...p.data, activatedAt: now(), error: `the plan for ${store.get('show_plans', latest).data.date} came after it while the platform was down` });
        continue;
      }
      armPlan(store.get('show_plans', p.id));
    }
  }

  // Plans past their keep, and generated cues and history of nights more than PLAN_KEEP_MS ago.
  function prune() {
    lastPrune = now();
    for (const p of [...list('show_plans')]) if (p.data.activateAt + PLAN_KEEP_MS < now()) dropPlan(p.id);
    for (const c of [...list('cues')]) {
      if (c.data.status !== 'armed' && c.data.at + PLAN_KEEP_MS < now() && (c.data.generated || c.data.removed)) drop(c.id);
    }
  }

  // ---- acts (v0's roster) ---------------------------------------------------------------------
  // The names to suggest for a lineup: every act of the shows' lineups and their plans, partners
  // too, kept nowhere of its own. One entry per name (letter case and spacing aside), spelled as on
  // its latest night, with that night's date and the latest logo the act had; latest night first.
  function acts() {
    const byName = new Map();
    const note = (name, date, logo) => {
      if (typeof name !== 'string' || !name.trim()) return;
      const key = actName(name);
      const was = byName.get(key);
      const entry = !was || date > was.date ? { name: name.trim(), date, logo: was?.logo, logoDate: was?.logoDate } : was;
      if (logo && !(entry.logoDate > date)) Object.assign(entry, { logo, logoDate: date });
      byName.set(key, entry);
    };
    const nights = [
      ...shows.list().map((s) => ({ date: s.date, lineup: s.lineup })),
      ...[...list('show_plans')].map((p) => ({ date: p.data.date, lineup: p.data.changes?.lineup })),
    ];
    for (const { date, lineup } of nights) {
      for (const s of Array.isArray(lineup) ? lineup : []) {
        note(s.name, date, s.logo);
        note(s.b2b, date);
      }
    }
    return [...byName.values()].map(({ name, date, logo }) => ({ name, date, ...(logo ? { logo } : {}) })).sort((a, b) => (actKey(a) < actKey(b) ? -1 : 1));
  }

  // ---- startup -------------------------------------------------------------------------------
  for (const c of list('cues')) if (c.data.status === 'armed' && !c.data.removed) arm(c);
  const unlisten = shows.onChanged((showId, { removed } = {}) => {
    if (removed) {
      for (const c of cuesOf(showId)) drop(c.id);
      for (const p of [...list('show_plans')].filter((x) => x.data.showId === showId)) dropPlan(p.id);
      return;
    }
    follow(showId);
    if (!stopped && ticker) armPlans(showId); // its zone or boundary may have moved its plans
  });

  return {
    list: listCues,
    get: (showRef, cueId) => view(cueOf(showRef, cueId).doc),
    add,
    update,
    remove,
    override,
    rearmAll,
    actOn,
    build,
    plans: { list: listPlans, get: (showRef, planId) => planView(planOf(showRef, planId).doc), add: addPlan, replace: replacePlan, apply: applyPlan, remove: removePlan },
    acts,
    // How late a step or cue still plays after a restart (H5): media still has a use until then.
    graceMs: GRACE_MS,
    tick,
    // Ticks every second (09 §9.4), from now. Sequences cut short by a stop go on once the
    // overlays' pages are back, plans are armed, and old plans and nights' cues are pruned hourly.
    start() {
      if (stopped || ticker) return;
      startedAt = now();
      for (const [id, c] of armed) if (c.at < startedAt) heldAtStart.add(id);
      prune();
      armPlans();
      resume = timers.setTimeout(() => {
        resume = null;
        if (stopped) return;
        for (const c of list('cues')) {
          const d = c.data;
          if (d.status === 'fired' && d.action.type === 'sequence' && !d.removed && (d.stepsDone || 0) < d.action.steps.length && !stepTimers.has(c.id)) runSteps(c, { actor: 'timeline', manual: false });
        }
      }, RECONNECT_MS);
      resume?.unref?.();
      tick();
      ticker = timers.setInterval(() => {
        tick();
        if (now() - lastPrune >= 60 * 60 * 1000) prune();
      }, TICK_MS);
      ticker?.unref?.();
    },
    stop() {
      stopped = true;
      timers.clearInterval(ticker);
      ticker = null;
      timers.clearTimeout(resume);
      resume = null;
      for (const h of planTimers.values()) timers.clearTimeout(h);
      planTimers.clear();
      for (const id of [...stepTimers.keys()]) stopSteps(id);
      unlisten();
    },
  };
}
