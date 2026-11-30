# AttendiGo installation and upgrades

**Scope gate:** these instructions describe the `main` baseline at `8f7625f` and its 001–008 migration history. The newer `fix/render-login-landing` and `feat/offline-lunch-qr-attendance` branches have incompatible 105/106-migration histories. This candidate is not their upgrade; identify the actual deployed branch before installing it over an existing application. See [BRANCH-COMPATIBILITY.md](BRANCH-COMPATIBILITY.md).

This release runs as a Node.js application backed by PostgreSQL, with browser clients and private server storage. For operation without internet access, install the application and PostgreSQL on a school computer or local school server. Keep that server and the local network available during the school day.

The distribution is a release archive containing application source and production npm dependencies. It is not a Windows installer, packaged desktop executable, PostgreSQL installer, or automatic service installer. `install-server-route.ps1` is a historical developer helper that edits a server route; do not use it to install or upgrade this release.

## 1. Runtime and deployment requirements

| Component | Installation requirement | Verification status |
| --- | --- | --- |
| Node.js | Node.js 22 or 24; the package requires Node.js 22 or newer | Local execution used Node.js 24.22.3 |
| PostgreSQL | PostgreSQL 16 or 17, with `pgcrypto` available | Local execution used PostgreSQL 17.12 |
| PostgreSQL client tools | Compatible `pg_dump` and `pg_restore` for backups and recovery | Native PostgreSQL 17 tools exercised locally |
| Browser | Current browser with IndexedDB, Web Crypto, service workers, and camera access when camera scanning is used | Automated browser checks use Chromium; physical cameras and other browsers require deployment validation |
| Transport | Trusted HTTPS for school-network browsers; loopback HTTP may be used for local development | Certificate issuance, client trust, and the school's network are deployment-specific |
| Storage | Persistent database and private file storage, plus a separate backup destination | Synthetic backup/restore and PostgreSQL crash recovery exercised; physical storage failure is not simulated |

Node.js 22, PostgreSQL 16, Windows installation, and other browser/OS combinations are intended compatibility targets, not additional locally executed results. Consult [TESTING.md](TESTING.md) and the release evidence before approving a particular deployment.

`pgcrypto` is a trusted PostgreSQL extension and can be installed by an account with `CREATE` privilege on its database when the extension is installed on the server. The application database owner does not need to be a PostgreSQL superuser for normal application work. See the [PostgreSQL extension documentation](https://www.postgresql.org/docs/17/contrib.html).

## 2. Prepare the application files

### Using the release archive

Obtain the release archive and its accompanying `.sha256` file. For this candidate their names are:

```text
attendigo-0.10.0-rc.1-main-baseline.tar.gz
attendigo-0.10.0-rc.1-main-baseline.tar.gz.sha256
```

Verify the SHA-256 digest before extraction. On Linux, run `sha256sum -c attendigo-0.10.0-rc.1-main-baseline.tar.gz.sha256` from the directory containing both files. In PowerShell, use `Get-FileHash .\attendigo-0.10.0-rc.1-main-baseline.tar.gz -Algorithm SHA256` and compare its hash with the supplied file.

Extract into a new version directory. Do not extract over an existing installation that contains configuration or school data. The generated archive includes `node_modules` with production dependencies, so an offline installation does not need to download npm packages. Node.js, PostgreSQL, client tools, certificates, and an operating-system service manager are not bundled.

Inspect `release-manifest.json` for the version, build runtime, source hashes, dependency inclusion, and source-commit information. If `sourceWorkingTreeModified` is true, the archive contains working-tree changes beyond the named commit; the recorded file hashes identify the packaged files.

### Using a source checkout

Use the intended release revision. Prepare dependencies while network access or a suitable npm cache is available:

```bash
npm ci --omit=dev
```

Development and browser testing require `npm ci` instead. Do not rely on an internet connection being available on installation day; prepare the selected runtime installers and dependency bundle beforehand. Cross-platform extraction and service registration still need validation on the destination operating system.

## 3. Create an application database

For a new installation, ask the PostgreSQL administrator to create a dedicated login role and an empty database owned by that role. In an authorized `psql` administration session, a typical setup is:

```sql
CREATE ROLE attendigo LOGIN;
\password attendigo
CREATE DATABASE attendigo OWNER attendigo;
```

The `\password` command prompts for the password rather than placing it in SQL history. Use the school's chosen role/database names if different. Keep PostgreSQL reachable only by the application and authorized administrators; do not expose its port to general school clients.

For an existing installation, retain its database. Do not create a replacement database or run any reset command as a normal upgrade step.

## 4. Configure persistent storage and the connection

Copy `.env.example` to `.env` in the application directory, then edit it privately. On Linux use `cp .env.example .env`; in PowerShell use `Copy-Item .env.example .env`.

Set:

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Connection URL for the application database; percent-encode reserved characters in its credentials |
| `STORAGE_DIR` | Absolute path outside versioned application directories for learner photos, teacher photos, and archived SF2 files |
| `HOST` | `127.0.0.1` for local-only use or a same-host reverse proxy; select the appropriate interface when directly serving the school network |
| `PORT` | HTTP listener port, normally `3000` |
| `PG_POOL_MAX` | Database pool size, default `10`; accepted range is 1–100 |
| `PGSSLMODE` | `verify-full` for a remote database; use the school's approved local connection configuration for loopback/sockets |
| `PGSSLROOTCERT` | CA certificate path when the database uses a private certification authority |

The service account must be able to read the application and private configuration and write to `STORAGE_DIR`. Restrict `.env`, certificate private keys, the PostgreSQL data directory, and private storage to authorized operating-system accounts. Keep private storage out of the web application's `public` directory.

If `STORAGE_DIR` is omitted, storage defaults to the application's `storage` directory. Set an explicit persistent path before a commercial deployment so changing application versions cannot accidentally abandon photos and reports. The application creates its photo directories at startup. Keep enough space for the live database, uploaded files, reports, and retained backups; the diagnostic's 256 MiB free-space check is a basic warning threshold, not a capacity recommendation.

## 5. Initialize and verify the database

From the configured application directory:

```bash
npm run db:migrate
npm run diagnose
```

The migration runner applies missing released migrations and verifies existing history and checksums. It does not reset the database. Stop if it reports an incompatible history, checksum mismatch, or invalid existing attendance data; preserve the installation and investigate a recovery copy.

The diagnostic reports:

- Whether a database connection is configured, without printing credentials.
- Database connectivity and migration checksum agreement.
- Private-storage write/read capability and free bytes.
- Presence of the official SF2 workbook template.
- SMS queue counts by state.

It returns a nonzero exit status when a check fails. It creates and removes a small temporary storage probe. It does not test TLS trust, camera hardware, physical storage durability, every business workflow, or delivery by an SMS provider.

## 6. Create the school and its first administrator

For a new installation only:

```bash
npm run school:create -- DEMO-SCHOOL "Example School"
node create-account.js school DEMO-SCHOOL SCHOOL_ADMIN
```

Replace the example code/name with the real school identity. The account command requires an interactive terminal and prompts for username, display name, and a confirmed password with input hidden. Passwords must satisfy the application's 12–256-character policy. Do not pipe passwords into the command or put them in shell arguments.

If a platform administrator is required for the installation's existing multi-school administration model, the separate bootstrap command is `node create-account.js platform`; it refuses to bootstrap another platform account once one exists. A school administrator is the account used for ordinary school management.

## 7. Start and configure access

For initial verification on the server computer, bind `HOST=127.0.0.1` and start:

```bash
npm start
```

With local-development HTTP settings, open `http://localhost:3000/portal-login.html`. The process applies and verifies migrations before opening its HTTP listener. `GET /health` checks database connectivity and is suitable for a local supervisor's health probe.

Before school-network use, configure trusted HTTPS using one of these supported arrangements.

### HTTPS reverse proxy on the same computer

Keep Node bound to `HOST=127.0.0.1` and configure the proxy to serve the school's stable HTTPS hostname and forward requests to the local Node port. Set `NODE_ENV=production`, `FORCE_HTTPS=true`, and the exact number of trusted proxy hops, normally `TRUST_PROXY=1` for a single same-host proxy. The proxy must set the forwarded protocol correctly. Keep direct access to the Node backend restricted to that proxy.

### Built-in HTTPS listener

Set `HTTPS_CERT_PATH`, `HTTPS_KEY_PATH`, and `HTTPS_PORT`, normally `3443`, and bind `HOST` to the chosen school-network interface. Both certificate and key files must exist and belong to the configured school hostname. Set `NODE_ENV=production` and `FORCE_HTTPS=true`.

Open the explicit HTTPS address, for example `https://attendance.school.test:3443/portal-login.html`, after replacing the example hostname with one that resolves on the school network. Do not use the HTTP port as the HTTPS port. Limit the HTTP listener's firewall exposure as appropriate for the selected deployment.

The certificate must be trusted by every school terminal. A certificate warning bypass is not a substitute for installing the correct trust chain. Keep the hostname and port stable across upgrades because each browser's local attendance storage belongs to its origin. Service workers and camera APIs require a secure context; browsers make a development exception for local loopback origins. See [MDN's service worker guidance](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers).

The application does not automatically install certificates, register a Windows service, create a Linux service unit, or configure automatic updates. Configure the operating system to start PostgreSQL and supervise `node server.js`, with the intended working directory and private environment. The optional SMS process is separate. Validate service restart and reboot behavior on the selected computer before relying on unattended operation.

## 8. Prepare attendance terminals and school settings

Sign in as the school administrator and configure the official school ID, school year, schedule/grace policy, class periods, teacher designations, adviser assignments, and school-calendar exceptions. Populate the roster and any required identification photos before opening attendance collection.

A dedicated gate device can receive its own credential:

```bash
node create-device-credential.js DEMO-SCHOOL DEMO-GATE-01 "Main gate terminal" "Main entrance"
```

The command prints the raw token once. Enter it into the attendance desk's connection settings privately. Create a distinct device identity for each terminal and remember its credential only on a managed, trusted browser. The command refuses to issue another active credential for the same device; recovery or rotation must revoke the existing credential first.

While the school server is reachable, pair the desk, refresh its roster/periods, and allow the service worker to install. Check the displayed school identity before recording. A newly opened browser profile has no preloaded roster or authorization. Retain the same managed browser profile; clearing its site data can erase unsynchronized attendance. The desk's encrypted local-event export is separate from the server's database-and-files backup.

## 9. Understand the offline operating model

| Condition | Expected behavior |
| --- | --- |
| Internet unavailable; local school server and network available | Local authentication, school management, attendance, reports, and administrative operations continue against local PostgreSQL. External SMS delivery waits. |
| School server or local network unavailable; previously paired attendance desk has cached data | The desk can record supported cached-student attendance into its durable local queue and retry later. Previously saved events retain their IDs for idempotent synchronization. |
| Management page needs server data while the server is unavailable | New sign-in, registration/edits, current reports, permissions, and other server-backed actions require reconnection to the school server. The interface reports the unavailable service. |
| New browser, new terminal, or expired authorization | Initial pairing/sign-in and renewed authorization require the school server. An internet connection is unnecessary when that server is local. |

The browser does not perform an independent offline password login or provide a complete disconnected replica of every management module. One authoritative PostgreSQL installation handles the school's core operations. Independent databases on multiple laptops do not automatically merge.

If an attendance screen says the event was not saved, keep a manual record and resolve the indicated storage problem before retrying. Do not treat a local pending status as a confirmed server acceptance. Review rejected and duplicate results when synchronization resumes.

## 10. Optional SMS delivery

Set `SEMAPHORE_API_KEY` and the optional sender name privately, then start the separate worker with `npm run worker`. Do this only when the school has authorized messaging and configured the provider account.

Without a provider key, the worker does not consume pending messages. Without network connectivity, known offline failures remain queued. A response whose acceptance is uncertain is retained for review rather than blindly retried. Provider acceptance is distinct from confirmed delivery to a guardian; verify the live provider integration separately. Keep the worker stopped during backups, restore drills, and delivery-history reconciliation.

## 11. Upgrade safely

Follow [DATABASE-RECOVERY.md](DATABASE-RECOVERY.md) for the complete maintenance, encrypted backup, restore, and rollback procedure.

1. Synchronize or export pending browser attendance, and record the stable school-server origin and current configuration.
2. Stop the application, SMS worker, and other database/file writers.
3. Create an encrypted database-and-files backup and verify a restore into separate destinations.
4. Extract the new release into a new version directory. Preserve the old release, private `.env`, TLS keys, existing database, and `STORAGE_DIR`.
5. Apply the intended configuration to the new release; run `npm run db:migrate` and `npm run diagnose`.
6. Start the new application, verify sign-in, a representative attendance transaction, a photo, and an archived report, then resume normal use and the SMS worker as appropriate.
7. Let connected browser clients refresh their application assets while preserving their local queues and the same origin.

Never run `db:reset:test` or `db:adopt-existing-test` as an ordinary upgrade. Older application versions are not automatically compatible with newer migration history. Rollback uses the previous release and a verified pre-upgrade backup restored into new destinations, with an explicit plan for records created after the snapshot.

## 12. Remove application code without removing school records

To retire an application version, stop only its application/SMS processes and remove its service registration through the operating system's normal administration tools. Retain the database, private storage, encrypted backups, passphrases, and required configuration until the school's authorized retention/recovery decision is complete. Then remove only the obsolete version directory.

There is no automatic data-erasing uninstaller. Removing a browser profile or clearing site data is a separate action that can discard its unsynchronized queue. Do not remove PostgreSQL, drop the school database, delete `STORAGE_DIR`, or clear terminals as part of routine application-code removal.
