// The TAKEOVER template with a sample show: npm run demo [-- --port 4950]
//
// Starts a throwaway platform (its own temporary data directory) with two TAKEOVER overlays, one
// in each look, as the members of one show, and an owner for the admin UI (printed at start):
// a lineup, the headliner, go-live in three minutes
// with the "auto" scene on air (it counts down, then goes live, and REC starts by itself), and a
// viewer count. Type a command and Enter to drive it, as an operator would from the admin UI:
//
//   <scene>        take a scene on the show: starting, program, brb, lineup, outro, bg, intro,
//                  headliner, line, pov, auto
//   title | np | opening | onat    fire the action (title card, now playing, schedule chips)
//   next           the next act is on
//   rec            restart the REC timer
//   viewers        drop the viewer count to absent, or bring it back
//
// The command line drives the same show while this runs, once it is told the demo's config
// folder (a temporary one, where its local token is). The demo prints the command:
// npm run skp -- show list --port 4950 --config-dir <its config folder>.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';

const { values } = parseArgs({ options: { port: { type: 'string', default: '4950' } } });
const root = mkdtempSync(path.join(tmpdir(), 'skp-demo-'));
const config = loadConfig({ argv: ['--port', values.port, '--data-dir', path.join(root, 'data'), '--config-dir', path.join(root, 'config')], env: {} });
const platform = await startPlatform(config, { log: createLogger({ level: 'warn' }) });

// The admin UI's owner on this throwaway platform: demo values, gone when the demo stops.
const DEMO_OWNER = { username: 'demo', password: 'stream-kit-demo-night' };
await platform.auth.createOwner({ code: platform.auth.setupCode, ...DEMO_OWNER }, { ip: '127.0.0.1' });

const TEMPLATE = { id: 'com.dprtmnt.takeover', version: '1.1.0' };
for (const [slug, settings] of [['takeover', {}], ['event', { look: 'event', address: '473 ADELAIDE ST W · TORONTO' }]]) {
  platform.overlays.create({ slug, template: TEMPLATE, settings });
}

// A sample night in this machine's timezone: go-live in 3 minutes, a set an hour. Its date is the
// night go-live belongs to (09 §9.2: before 06:00, the night of the day before).
const MIN = 60000;
const pad = (n) => String(n).padStart(2, '0');
const local = (t) => { const d = new Date(t); return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const goLive = Date.now() + 3 * MIN;
const dayStart = local(local(goLive).time < '06:00' ? goLive - 24 * 60 * MIN : goLive);
const slot = (offsetMin, name, extra = {}) => ({ time: local(goLive + offsetMin * MIN).time, name, ...extra });
const show = platform.shows.create({
  name: 'Saturday TAKEOVER',
  overlays: ['takeover', 'event'],
  date: dayStart.date,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  goLive: local(goLive).time,
  lineup: [slot(-60, 'Trapment'), slot(0, 'BIA', { b2b: 'DOLF' }), slot(60, 'VIKKSTAR', { headliner: true }), slot(120, 'UNDERCOVER', { closer: true })],
}, { actor: 'demo' });
platform.shows.take(show.id, 'auto', { transition: 'cut', actor: 'demo' });

let viewers = 1159;
platform.bus.setState('viewers.total', viewers);
const drift = setInterval(() => { if (viewers !== undefined) platform.bus.setState('viewers.total', (viewers += Math.round(Math.random() * 20 - 8))); }, 5000);

console.log(`\nAdmin UI: ${platform.url}/  (sign in as ${DEMO_OWNER.username} / ${DEMO_OWNER.password})`);
console.log('\nTAKEOVER overlays (browser sources):\n');
for (const slug of ['takeover', 'event']) {
  const [h, v] = platform.overlays.urls(slug, platform.url);
  console.log(`  ${h.url}`);
  if (v) console.log(`  ${v.url}   (1080 x 1920)`);
}
// The config folder is a temporary one: the command line finds the local token only when told.
console.log(`\nThe command line, from another terminal: npm run skp -- show list --port ${platform.port} --config-dir "${config.configDir}"`);
console.log('\nCommands: starting program brb lineup outro bg intro headliner line pov auto · title np opening onat · next · rec · viewers · Ctrl+C to stop\n');

const ACTIONS = { title: 'titleCard', np: 'nowPlaying', opening: 'chipOpening', onat: 'chipOnAt' };
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const cmd = line.trim();
  try {
    if (ACTIONS[cmd]) platform.shows.trigger(show.id, ACTIONS[cmd], { actor: 'demo' });
    else if (cmd === 'next') {
      const s = platform.shows.get(show.id);
      platform.shows.setSlot(show.id, ((s.currentSlot ?? -1) + 1) % s.lineup.length);
    } else if (cmd === 'rec') platform.shows.rec(show.id, 'start');
    else if (cmd === 'viewers') {
      viewers = viewers === undefined ? 1159 : undefined;
      platform.bus.setState('viewers.total', viewers);
    } else if (cmd) platform.shows.take(show.id, cmd, { actor: 'demo' });
  } catch (err) {
    console.log(`  ${err.message}`);
  }
});

process.on('SIGINT', async () => {
  clearInterval(drift);
  rl.close();
  await platform.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  process.exit(0);
});
