// Relay Pro §6: moving over from regular CTD Relay and CTD Overlay (docs/relay-pro/MOVING-OVER.md).
//   Docker:  docker run --rm -u 568:568 -v <new>:/data -v <old relay>:/old/relay:ro … relay-pro \
//              relay-pro import --relay /old/relay --overlay /old/overlay --overlay-config /old/overlay-config
//            (relay-pro import … is node dist/server/src/import.js …)
//   Source:  cd relay && npm run import -- --relay … --overlay … --overlay-config … [--dry-run]
// The target is DATA_DIR (or --data-dir). Run it with Relay Pro stopped.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ImportError, runImport } from './moveover/index.js';

export const USAGE = `Usage: relay-pro import [options]

Moves regular CTD Relay's and CTD Overlay's data into Relay Pro's data directory (DATA_DIR).
The old directories are only read, never changed.

  --relay <dir>            CTD Relay's data directory (its /data: app.db, master.key …)
  --overlay <dir>          CTD Overlay's data directory (its /data: skp.db, templates, media …)
  --overlay-config <dir>   CTD Overlay's config directory (its /config: master.key, config.json)
  --data-dir <dir>         Relay Pro's data directory (default: DATA_DIR, else ./data)
  --dry-run                Say what would be copied (sizes and counts) and change nothing
  --force                  Import into a data directory that holds data: what is there moves to
                           <data dir>/pre-import-<time>/ first
  --live                   Only for an old app that can't be stopped: read its databases through
                           SQLite's own locking (stop the old apps instead whenever you can)
  --verbose                List every file
  -h, --help               This text

Keys: Relay's master.key and Overlay's master.key are copied with the data. When a key came from
MASTER_KEY / SKP_MASTER_KEY instead, set the same variable for this command and for Relay Pro.`;

export async function importCommand(argv: string[], env: NodeJS.ProcessEnv = process.env, out: (line: string) => void = (l) => console.log(l)): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        relay: { type: 'string' },
        overlay: { type: 'string' },
        'overlay-config': { type: 'string' },
        'data-dir': { type: 'string' },
        'dry-run': { type: 'boolean' },
        force: { type: 'boolean' },
        live: { type: 'boolean' },
        verbose: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    out(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    out(USAGE);
    return 0;
  }
  const dataDir = (values['data-dir'] as string | undefined) ?? (env.DATA_DIR?.trim() || './data');
  try {
    await runImport({
      dataDir: path.resolve(dataDir),
      relay: values.relay as string | undefined,
      overlay: values.overlay as string | undefined,
      overlayConfig: values['overlay-config'] as string | undefined,
      dryRun: values['dry-run'] === true,
      force: values.force === true,
      live: values.live === true,
      verbose: values.verbose === true,
      env,
      out,
    });
    return 0;
  } catch (err) {
    if (err instanceof ImportError) {
      out(`Refused: ${err.message}`);
      out('Nothing was changed.');
      return 1;
    }
    out(`The import failed: ${err instanceof Error ? err.message : String(err)}`);
    out('Relay Pro\'s data directory is as it was (the import writes to a staging directory first). The old directories were not changed.');
    return 1;
  }
}

// Run as a command (node dist/server/src/import.js …, or `relay-pro import …`), not when imported by a test.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  process.umask(0o077); // what it writes into DATA_DIR is owner-only, as Relay Pro makes it (main.ts)
  // `relay-pro import …` passes "import" along; `node import.js …` doesn't.
  importCommand(args[0] === 'import' ? args.slice(1) : args).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
