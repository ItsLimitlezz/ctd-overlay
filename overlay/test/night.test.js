// The day boundary (09 §9.2, H7): worked out from the go-live, the same on the server
// (src/shows/time.js) and in the admin UI (src/ui/night.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightBoundary, resolveTime } from '../src/shows/time.js';
import { nightBoundary as inUi } from '../src/ui/night.js';

test('noon, or an hour before a morning go-live; the admin UI gives the same', () => {
  const cases = [[undefined, '12:00'], ['', '12:00'], ['21:00', '12:00'], ['00:30', '12:00'], ['05:59', '12:00'], ['06:00', '05:00'], ['09:30', '08:00'], ['11:59', '10:00'], ['12:00', '12:00'], ['14:00', '12:00'], ['nope', '12:00']];
  for (const [goLive, want] of cases) {
    assert.equal(nightBoundary(goLive), want, `server, go-live ${goLive}`);
    assert.equal(inUi(goLive), want, `UI, go-live ${goLive}`);
  }
  for (let m = 0; m < 1440; m += 7) {
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    assert.equal(inUi(t), nightBoundary(t), t);
  }
});

test('a show on 5 December: acts at midnight and 2 AM are on 6 December; a morning show keeps its acts on its date', () => {
  const at = (time, goLive) => new Date(resolveTime('2026-12-05', time, { timezone: 'UTC', dayBoundary: nightBoundary(goLive) }).at).toISOString();
  assert.equal(at('21:00', '21:00'), '2026-12-05T21:00:00.000Z');
  assert.equal(at('00:00', '21:00'), '2026-12-06T00:00:00.000Z');
  assert.equal(at('02:00', '21:00'), '2026-12-06T02:00:00.000Z');
  assert.equal(at('02:00'), '2026-12-06T02:00:00.000Z', 'no go-live: the same');
  assert.equal(at('09:00', '09:30'), '2026-12-05T09:00:00.000Z', 'a morning show: from an hour before it goes live');
  assert.equal(at('13:00', '09:30'), '2026-12-05T13:00:00.000Z');
  assert.equal(at('02:00', '09:30'), '2026-12-06T02:00:00.000Z');
});
