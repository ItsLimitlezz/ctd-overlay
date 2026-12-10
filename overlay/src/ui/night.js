// A show's day boundary, worked out from when it goes live, as the server does (src/shows/time.js
// nightBoundary; test/night.test.js holds the two to the same answers): noon, so every time from
// midnight to noon is the night after the show's date; for a show that goes live in the morning
// (06:00 to 11:59), an hour before it goes live, on the hour. Nobody sets it.
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function nightBoundary(goLive) {
  const m = TIME.exec(goLive || '');
  if (!m) return '12:00';
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  if (minutes < 6 * 60 || minutes >= 12 * 60) return '12:00';
  return `${String(Number(m[1]) - 1).padStart(2, '0')}:00`;
}
