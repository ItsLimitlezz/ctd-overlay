# Moving over from CTD Relay and CTD Overlay

`relay-pro import` moves regular CTD Relay's and CTD Overlay's data into Relay Pro's data
directory. Afterwards you have the same users, profiles, destinations, platform accounts and their
API keys, API tokens, overlays, templates, shows, media, and the same overlay URLs with their keys.
The old directories are only read: the old apps can be started again as they were (see
[Rollback](#rollback)). Plan: [docs/PLAN.md](../PLAN.md) section 6. Code:
`relay/server/src/import.ts` (the command) and `relay/server/src/moveover/`.

## The command

```sh
relay-pro import --relay <Relay's /data> --overlay <Overlay's /data> --overlay-config <Overlay's /config> [--dry-run]
```

It writes into Relay Pro's `DATA_DIR` (`/data` in the image), or `--data-dir <dir>`. Run it with
Relay Pro **stopped**, and with the old apps stopped too.

| Option | What |
| --- | --- |
| `--relay <dir>` | CTD Relay's data directory (`app.db`, `master.key`, `tls/`, `blobs/` …) |
| `--overlay <dir>` | CTD Overlay's data directory (`skp.db`, `templates/`, `media/` …) |
| `--overlay-config <dir>` | CTD Overlay's config directory (`master.key`, `config.json`); always with `--overlay` |
| `--data-dir <dir>` | Relay Pro's data directory, if not `DATA_DIR` |
| `--dry-run` | Says exactly what it would copy (each folder with its files and size, each database's rows per table, which keys decrypt what) and changes nothing |
| `--force` | Imports into a data directory that already holds something: what is there first moves to `<data dir>/pre-import-<time>/` |
| `--live` | Reads a database that is still in use (see below). Prefer stopping the old app |
| `--verbose` | Lists every file |

You can import one half alone: `--relay` only, or `--overlay` with `--overlay-config` only.

Where to run it:

- **Docker image:** `docker run --rm -u 568:568 -v …:/data -v …:/old/relay:ro … <image> relay-pro import …`
  (`relay-pro import` is `node /app/dist/server/src/import.js`).
- **From the repository:** `cd relay && npm run import -- --relay … --data-dir …`, or after
  `npm run build`, `node dist/server/src/import.js …` (run from `relay/`, so it finds `../overlay`;
  otherwise set `OVERLAY_DIR`).

It exits 0 when it imported (or the dry run is done), 1 when it refused or failed (it says why;
nothing was changed), 2 for a wrong option.

## What it copies, and how

```
DATA_DIR/                  ← Relay's /data: app.db, master.key, tls/, blobs/, …
DATA_DIR/overlay/          ← Overlay's /data: skp.db, templates/, media/, …
DATA_DIR/overlay-config/   ← Overlay's /config: master.key, config.json, …
```

- **Everything** in each directory is copied, with these exceptions: `blobs/tmp/` (unfinished
  uploads), Overlay's lock file (`skp.lock`), symbolic links and special files (said in the
  report). Relay's `tls/` comes along, so its self-signed certificate keeps the fingerprint CTD OBS
  pinned.
- **Databases** (any SQLite file: `app.db`, `skp.db`) are copied with SQLite's `VACUUM INTO`: one
  consistent snapshot, never a byte copy of a live file. A database that was closed cleanly is
  opened *immutable*, so SQLite writes nothing beside it (no `-wal`, no `-shm`): the old
  directories can be mounted read-only. A database with a `-wal` beside it belongs to an app that
  is running (or was killed): refused, unless `--live`, which reads it through SQLite's locking (a
  consistent copy; SQLite may then touch the `-shm` file beside it, as any reader does).
- **Keys.** Relay's `master.key` and Overlay's `master.key` (with any older keys beside it from a key
  rotation) are copied, so every secret still decrypts: platform keys and stream keys in Relay,
  overlay keys (the ones in OBS's URLs) in Overlay. Before anything is written the import checks
  that each key decrypts its secrets; a wrong or missing key is refused. If an old app got its key
  from the environment instead (`MASTER_KEY` for Relay, `SKP_MASTER_KEY` for Overlay), set the same
  variable for the import and keep it set on Relay Pro (Relay passes `SKP_*` on to Overlay); the key
  isn't written to disk. If Overlay's `config.json` names a `masterKeyFile`, that key (looked for in
  the config directory) is written as `overlay-config/master.key` and the setting removed.
- **Overlay's `config.json`** is copied as it is, except: `tlsCert`/`tlsKey` are removed (Relay Pro
  serves HTTPS itself and reaches Overlay over plain HTTP on loopback), and `"store": "json"` is
  added when Overlay used the JSON store without saying so in the file. Settings Relay Pro sets for
  Overlay (its data and config directories, port, base path, trusted proxy) win over the file
  anyway (docs/relay-pro/STUDIO.md).
- **Modes:** `master.key` and TLS keys 0600; `overlay/` and `overlay-config/` 0700, everything in
  `overlay-config/` 0600, as each half makes them; other files keep their modes. Run as root, the
  copy is given to `DATA_DIR`'s owner (run it as 568:568 instead).
- **Versions.** A Relay database or an Overlay store with a schema newer than this Relay Pro knows is
  refused (Relay: `user_version` and its guest-feed, issue-history and report tracks; Overlay: its
  store's `schemaVersion`). Older ones are copied as they are and migrated by the normal startup
  migrations when Relay Pro starts.
- **Safely.** The target must be empty (a `lost+found` doesn't count) unless `--force`. Everything is
  written to `DATA_DIR/.relay-pro-import-<time>.partial/` first and checked there (the copied
  `app.db` opens with its schema and its key decrypts it); only then is it moved into place. A
  failure removes the staging directory and leaves `DATA_DIR` as it was. It also checks there is
  room for the copy.
- **Never logged:** no key, token, password or stream key reaches the report.

## One link between Overlay and Relay

Regular Overlay was paired with regular Relay: Overlay has a "CTD Relay" connection holding a Relay
API token, and Relay has that token and the hub app it registered (`ctd-overlay`). In Relay Pro the
built-in link (section 3) replaces it. Left alone, there would be two links, and the old app entry
would answer the built-in one `409 app_owned` (or show a second CTD Overlay). The import resolves it
in the **copy** (the old directories keep their pairing, for a rollback):

- **Overlay:** the old paired connection **becomes the built-in one**: it is marked built in
  (`source: "relay-pro"`), its token, certificate pin and Profile setting are dropped, and at Relay
  Pro's first start Overlay's `builtin-relay.js` gives it the loopback address and Relay Pro's token.
  It keeps its id, its name and its other settings, so the overlays bound to it (or to one of its
  profiles) stay bound. It follows every profile from then on. Which one, if there are several: an
  enabled one whose token the imported Relay issued, following every profile, the oldest first.
  Every other CTD Relay connection is **turned off** (kept, with its settings). With no connection
  at all, Relay Pro makes "CTD Relay (built in)" at its first start.
- **Relay:** the tokens those connections held are found by their hash (the import decrypts them
  with Overlay's key and compares them with Relay's stored SHA-256), **revoked**, and the hub apps
  they registered **removed**, with an audit entry ("relay-pro import"). The built-in token then
  registers `ctd-overlay` itself. A `ctd-overlay` app of another Overlay (one whose token this
  Overlay doesn't hold) is left and named in the report: remove it in Settings → API if that
  Overlay is gone.

## The TrueNAS move

A new app with its own dataset; the old apps stopped, not deleted.

1. **Snapshot** the old datasets (Datasets → the dataset → Take snapshot). The import doesn't change
   them; the snapshot is for the time after, while the old apps are stopped.
2. **Stop** CTD Relay and CTD Overlay (Apps → the app → Stop). Don't delete them.
3. **Make a dataset** for Relay Pro, e.g. `/mnt/<pool>/apps/relay-pro`, owned by the `apps` user
   (568:568).
4. **Dry run**, from System → Shell (the paths are your datasets):

   ```sh
   docker run --rm -u 568:568 \
     -v /mnt/<pool>/apps/relay-pro:/data \
     -v /mnt/<pool>/apps/ctd-relay:/old/relay:ro \
     -v /mnt/<pool>/apps/ctd-overlay/data:/old/overlay:ro \
     -v /mnt/<pool>/apps/ctd-overlay/config:/old/overlay-config:ro \
     <relay-pro image> \
     relay-pro import --relay /old/relay --overlay /old/overlay --overlay-config /old/overlay-config --dry-run
   ```

   Read what it says: the counts (users, destinations, overlays …), that each key decrypts all its
   secrets, and what happens to the old link.
5. **Import:** the same command without `--dry-run`.
6. **Install Relay Pro** (Apps → Discover → ⋮ → Install via YAML) with `/data` on the new dataset,
   user 568:568, and the ports the old apps used: 8443, 8080, 1935, 8890/udp, 5000/udp (Relay's) and
   **4848** (Overlay's, where OBS opens the overlays). Set `MASTER_KEY` / `SKP_MASTER_KEY` only if
   the old apps had them. Start it.
7. **Check:** sign in with your Relay user; Settings → API lists "Relay Pro Studio (built in)" and
   the `ctd-overlay` app; `/studio/` shows your overlays and shows (Overlay's own sign-in until
   section 2); the OBS browser sources load (same `http://<server>:4848/o/…?key=…`); a test stream
   goes out.
8. Keep the old apps **stopped, not deleted**, until Relay Pro has run real shows.

Docker Compose elsewhere: the same `docker run` with your volumes, then point Relay Pro's `/data`
at the imported directory.

## Rollback

1. Stop Relay Pro (Apps → Stop).
2. Start the old CTD Relay and CTD Overlay. Their datasets were never changed: they come back as
   they were at the import, still paired with each other (the pairing was revoked only in Relay
   Pro's copy). OBS, the phone and the overlay URLs find them at the same addresses and ports.
3. What was done in Relay Pro since the move (new overlays, settings, reports) stays in Relay Pro's
   dataset only. Keep it to try again later: `relay-pro import … --force` moves it into
   `pre-import-<time>/` and imports afresh; or import into a new empty dataset.

## Tests

- `relay/server/src/moveover/import.test.ts` (Vitest): old directories made by each half's own code
  (Relay's repos and migrations, Overlay's `openData`): the dry run changes nothing; the old
  directories hash the same before and after; a non-empty target is refused and `--force` keeps a
  backup; a newer Relay or Overlay schema is refused; a database in use is refused without
  `--live`; a wrong or missing key is refused; the keys come along and every secret decrypts; the
  old paired connection becomes the built-in one, the other is turned off, its Relay token is
  revoked and its app removed; then Relay (on the imported database, with the internal link) and
  the real Overlay run on the result: one link, `ctd-overlay` registered by the built-in token, and
  the overlay URL with its old key answers 200.
- `overlay/test/builtin-relay.test.js`: a connection the import marked built in becomes the built-in
  one, keeping its id, name, settings and bindings.
