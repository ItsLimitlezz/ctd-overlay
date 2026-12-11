// REC follows CTD Relay (a show's `recFollowsRelay`, 09 §9.1): when the CTD Relay profile that
// feeds a show goes live, the show's REC goes back to 0:00 and runs from that moment, with nobody
// pressing Start. Watched every `everyMs` from each show's stream status (streams.js ofShow: its
// members' bindings, each Relay profile's status and startedAt).
//
// Only a change counts: from not live (offline, starting, stopping, no data) to live. A show that is
// already live when the platform starts, or when the setting is turned on, keeps the REC it has: a
// restart in the middle of a stream never resets it. REC starts at the profile's own startedAt
// when Relay gives one from the last few minutes (the stream really started then), else now.
// Going offline leaves REC as it is (the next go-live resets it). In the platform it looks right
// after each look of find-stream.js (no timer of its own), so a show that both follows CTD Relay
// and found its stream in that look has its REC started once.
const RECENT_MS = 5 * 60 * 1000;

export function createRecFollow({ shows, streams, now = Date.now, timers = { setInterval, clearInterval }, log, everyMs = 2000 }) {
  const was = new Map(); // show id → whether its Relay profile was live at the last look

  // The live Relay profile that feeds a show, if any: { profile, startedAt? }.
  function liveProfile(show) {
    const status = streams.ofShow(show);
    return (status.profiles || []).find((p) => p.status === 'live');
  }

  // skip: shows that found their stream in the same look (find-stream.js), whose REC that started.
  function look({ skip } = {}) {
    const seen = new Set();
    for (const show of shows.list()) {
      if (!show.recFollowsRelay) continue;
      seen.add(show.id);
      let live;
      try {
        live = liveProfile(show);
      } catch (err) {
        log.warn('a show\'s stream status could not be read for REC', { show: show.id, err: err.message });
        continue;
      }
      const before = was.get(show.id);
      was.set(show.id, Boolean(live));
      if (!live || before !== false) continue; // not live, already live, or the first look
      if (skip?.has(show.id)) continue; // REC started once, by finding the stream
      const t = now();
      const started = Date.parse(live.startedAt || '');
      const at = Number.isFinite(started) && started <= t && t - started <= RECENT_MS ? started : t;
      try {
        shows.recFromRelay(show.id, at, { profile: live.name || live.profile });
      } catch (err) {
        log.warn('REC could not start when CTD Relay went live', { show: show.id, err: err.message });
      }
    }
    // Shows gone, or that stopped following: looked at afresh if they follow again.
    for (const id of was.keys()) if (!seen.has(id)) was.delete(id);
  }

  const timer = timers.setInterval(look, everyMs);
  timer?.unref?.();
  return {
    look,
    stop: () => timers.clearInterval(timer),
  };
}
