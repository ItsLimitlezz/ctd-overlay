// Shows that find their stream (a show's `findsStream`, 09 §9.1): when a CTD Relay profile goes
// live, the show it belongs to is found by itself, and starts: "the stream went live at 9:30, the
// show was to go live at 9:35: the same night, so that is it".
//
// Watched every `everyMs` from every Relay profile's status (streams.js of("all"): each profile of
// the connections connected now, with its status and startedAt). Only a change counts: a profile
// from not live (offline, starting, stopping) to live. The first look at a profile never counts
// (the platform started, or its connection came back, mid-stream), so a restart changes nothing.
//
// The show a profile belongs to, among the shows it feeds (their members' bindings, "Fed by"):
//   (a) one fed by exactly that profile (its members name it, "<connection>/<profile>", or a
//       connection that follows only it), not live, on tonight's night (now within its day, or its
//       go-live within WINDOW_MS); among several, the one whose go-live is nearest;
//   (b) else the one whose go-live is nearest to the stream's start, within WINDOW_MS either side,
//       not live; fed by every connection ("all") or by that profile among others.
// "Not live": REC isn't running, or runs only because the show's go-live came while it was on
// "auto" (the countdown ended by the clock: a stream starting late, 9:40 for 9:35), not because
// a stream found it. Two shows equally near (to the minute): neither starts; the server log warns
// and Live lists both with "Use this show" for CHOICE_MS (pending(), use(), dismiss()).
//
// The show found starts only when it finds its stream (findsStream: on for a show made since, off
// for one saved before): shows.foundStream moves its go-live to the stream's start (the profile's
// startedAt when it is from the last five minutes, else now), keeps the planned one, starts REC
// from 0:00 then, and records it (show.found-stream). Bindings are never changed: a show fed by
// every connection is only noted so (fedByAll).
//
// REC follows CTD Relay (rec-follow.js) runs after each look (`after(acted)`), skipping the shows
// this look started, so a show with both settings has REC started once.
import { newId } from '../ids.js';
import { ShowError } from './registry.js';
import { showDay } from './time.js';

export const WINDOW_MS = 90 * 60 * 1000;
export const CHOICE_MS = 10 * 60 * 1000;
const RECENT_MS = 5 * 60 * 1000;
const MINUTE = 60 * 1000;
const keyOf = (p) => `${p.connection}/${p.profile}`;

export function createFindStream({ shows, streams, now = Date.now, timers = { setInterval, clearInterval }, log, everyMs = 2000, after }) {
  const was = new Map(); // "<connection>/<profile>" → whether it was live at the last look
  const choices = new Map(); // id → { id, profile, name, at, shows: [show ids], until }
  let timer;

  // Its REC runs only because its go-live came on "auto" (by the clock), near `at`.
  const liveByClock = (s, at) => typeof s.goLiveAt === 'number' && s.recStartedAt === s.goLiveAt
    && !(s.foundStream && s.foundStream.at === s.recStartedAt) && Math.abs(at - s.goLiveAt) <= WINDOW_MS;
  const startable = (s, at) => !s.live || liveByClock(s, at);
  function tonight(s, at, dist) {
    if (dist !== undefined && dist <= WINDOW_MS) return true;
    try {
      const day = showDay(s.date, { timezone: s.timezone, dayBoundary: s.dayBoundary || '12:00' });
      return at >= day.start && at < day.end;
    } catch {
      return false;
    }
  }

  // The show the profile `key` belongs to, for a stream started at `at`: { show, by, all } (all:
  // its overlays take every connection), { tied: [shows], by }, or undefined.
  function match(key, at) {
    const m = Math.floor(at / MINUTE) * MINUTE;
    const exact = [];
    const near = [];
    for (const s of shows.list()) {
      let fed;
      let binding;
      try {
        fed = (streams.ofShow(s).profiles || []).filter((p) => p.status !== 'missing').map(keyOf);
        binding = streams.bindingOfShow(s);
      } catch (err) {
        log.warn('a show\'s stream status could not be read to find its stream', { show: s.id, err: err.message });
        continue;
      }
      if (!fed.includes(key) || !startable(s, at)) continue;
      const dist = typeof s.goLiveAt === 'number' ? Math.abs(s.goLiveAt - m) : undefined;
      const c = { show: s, dist, all: binding === 'all' };
      if (binding !== 'all' && fed.length === 1) {
        if (tonight(s, at, dist)) exact.push(c);
      } else if (dist !== undefined && dist <= WINDOW_MS) near.push(c);
    }
    const pick = (list, by) => {
      if (!list.length) return undefined;
      const d = (c) => c.dist ?? Infinity;
      list.sort((a, b) => d(a) - d(b));
      const tied = list.filter((c) => d(c) === d(list[0]));
      if (tied.length > 1) return { tied: tied.map((c) => c.show), by };
      return { show: list[0].show, by, all: list[0].all };
    };
    return pick(exact, 'profile') || pick(near, 'nearest');
  }

  // A profile went live: the show it belongs to starts, if it finds its stream. → the show's id.
  function wentLive(p, connName) {
    const t = now();
    const started = Date.parse(p.startedAt || '');
    const at = Number.isFinite(started) && started <= t && t - started <= RECENT_MS ? started : t;
    const key = keyOf(p);
    const name = connName ? `${connName} · ${p.name || p.profile}` : String(p.name || p.profile);
    const found = match(key, at);
    if (!found) {
      log.info('CTD Relay went live; no show is near it tonight', { profile: key, at: new Date(at).toISOString() });
      return undefined;
    }
    if (found.tied) {
      const finders = found.tied.filter((s) => s.findsStream);
      log.warn('CTD Relay went live as near to two shows: neither starts; pick one on Live', { profile: key, at: new Date(at).toISOString(), shows: found.tied.map((s) => s.name) });
      if (finders.length) {
        const id = newId('match');
        choices.set(id, { id, profile: key, name, at, shows: found.tied.map((s) => s.id), until: t + CHOICE_MS });
      }
      return undefined;
    }
    if (!found.show.findsStream) {
      log.info('CTD Relay went live for a show that doesn\'t find its stream: it is left as it is', { profile: key, show: found.show.id, name: found.show.name });
      return undefined;
    }
    shows.foundStream(found.show.id, at, { profile: key, name, matchedBy: found.by, fedByAll: found.all });
    return found.show.id;
  }

  // → the ids of the shows this look started.
  function look() {
    const acted = new Set();
    try {
      let all;
      try {
        all = streams.of('all');
      } catch (err) {
        log.warn('CTD Relay\'s profiles could not be read to find their shows', { err: err.message });
        return acted;
      }
      const names = new Map((all.connections || []).map((c) => [c.id, c.name]));
      const seen = new Set();
      const went = [];
      for (const p of all.profiles || []) {
        if (p.status === 'missing') continue;
        const key = keyOf(p);
        seen.add(key);
        const live = p.status === 'live';
        const before = was.get(key);
        was.set(key, live);
        if (live && before === false) went.push(p);
      }
      // Profiles gone (their connection down): looked at afresh when they come back.
      for (const key of [...was.keys()]) if (!seen.has(key)) was.delete(key);
      const t = now();
      for (const [id, c] of choices) if (t > c.until) choices.delete(id);
      for (const p of went) {
        try {
          const id = wentLive(p, names.get(p.connection));
          if (id) acted.add(id);
        } catch (err) {
          log.warn('a show could not start when CTD Relay went live', { profile: keyOf(p), err: err.message });
        }
      }
      return acted;
    } finally {
      try { after?.(acted); } catch (err) { log.warn('REC following CTD Relay failed', { err: err.message }); }
    }
  }

  // The streams waiting for the operator's pick, as Live lists them.
  function pending() {
    const t = now();
    const out = [];
    for (const c of choices.values()) {
      if (t > c.until) continue;
      const list = c.shows.map((id) => { try { return shows.get(id); } catch { return undefined; } }).filter(Boolean);
      if (!list.length) continue;
      out.push({
        id: c.id,
        profile: c.profile,
        name: c.name,
        at: new Date(c.at).toISOString(),
        until: new Date(c.until).toISOString(),
        shows: list.map((s) => ({ id: s.id, name: s.name, timezone: s.timezone, ...(typeof s.goLiveAt === 'number' ? { goLiveAt: new Date(s.goLiveAt).toISOString() } : {}), findsStream: s.findsStream === true })),
      });
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  function choice(id) {
    const c = choices.get(id);
    if (!c || now() > c.until) throw new ShowError('That stream\'s choice is gone: it was made or dismissed, or more than 10 minutes have passed.', 'not-found', 404);
    return c;
  }

  // The operator's pick: that show starts as if it had found the stream (even one that doesn't
  // find streams by itself: the operator chose it).
  function use(id, ref, { actor = 'operator' } = {}) {
    const c = choice(id);
    if (typeof ref !== 'string' || !ref) throw new ShowError('"show" is the show the stream belongs to (its id or name).', 'invalid');
    const show = shows.get(ref);
    if (!c.shows.includes(show.id)) throw new ShowError(`"${show.name}" isn't one of the shows this stream was near.`, 'invalid');
    if (!startable(show, c.at)) throw new ShowError(`"${show.name}" is live already: undo or reset its REC first.`, 'live', 409);
    let all = false;
    try { all = streams.bindingOfShow(show) === 'all'; } catch { /* only a note */ }
    choices.delete(id);
    return shows.foundStream(show.id, c.at, { profile: c.profile, name: c.name, matchedBy: 'chosen', fedByAll: all, actor });
  }

  function dismiss(id) {
    const c = choice(id);
    choices.delete(id);
    log.info('a stream near two shows starts neither, as the operator said', { profile: c.profile });
    return { id };
  }

  return {
    look,
    pending,
    use,
    dismiss,
    start() {
      if (timer) return;
      timer = timers.setInterval(look, everyMs);
      timer?.unref?.();
    },
    stop() {
      if (timer) timers.clearInterval(timer);
      timer = undefined;
    },
  };
}
