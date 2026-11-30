# AttendiGo offline operations

This guide describes the implemented attendance desk and management portal. The static service-worker cache is `attendigo-shell-v15`; the local IndexedDB schema is version **5**. The browser behavior evidence is in [browser-tests.tap](evidence/browser-tests.tap), with its environment and measurement boundaries in [browser-performance.json](evidence/browser-performance.json).

## What works without the internet

AttendiGo can run with its Node application, PostgreSQL database, private files, and installed application assets on a school server. A device connected to that server over the school LAN can use its authorized management functions without a public internet connection. The server and database must still be running. Initial installation, dependency acquisition, external SMS delivery, and any externally hosted services have separate availability requirements.

| Situation | Available behavior | Requirement or limit |
| --- | --- | --- |
| Public internet unavailable; school server reachable | Authorized login, learner/staff management, schedules, calendar, attendance synchronization, and reports | The local application, database, private files, and required assets must already be installed. |
| Attendance desk paired previously; school server temporarily unreachable | Record attendance for its cached learners and cached class periods; retain local records; export an encrypted attendance backup | Use the same browser profile and page origin. A saved credential must remain available. The static shell must already be installed for reopening the page while disconnected. |
| Management portal already open; a punch loses its server connection | A recognized learner or teacher punch is saved locally before submission and can retry later | Gate-account identity lookup and photo loading require the school server. The portal is not a general disconnected roster or management application. |
| Management portal reloaded while the server is unreachable | Static interface files may open; previously saved attendance remains in IndexedDB | Authentication and management data still require the server. Reconnect and sign in as the original account to resume its queue. |
| New browser, new origin, or never-paired device | No disconnected authorization or roster bootstrap | Connect to the school server first. |
| Server or database unavailable | Existing browser queues remain local | Queuing does not repair the server or replace server backups. |

The app does not require an internet-status flag to be true before trying the school server. “School server reachable” reports an actual API response. A browser network-status change alone cannot prove that the school server is available.

Use HTTPS on the school LAN, or `localhost` when the browser runs on the server itself, for the complete browser feature set. Service workers, camera access, and encrypted-backup WebCrypto require a browser-trusted secure context. Ordinary HTTP on a different LAN computer does not provide those guarantees.

## Prepare an attendance desk before an outage

1. Open the school server's `/index.html` in the browser profile that will be used for attendance. Prefer the same server origin for the page and its API.
2. In **Device connection**, enter the server origin in **API URL**, including its scheme and port if needed. Enter the credential in **Device or authorized account token**. The school's administrator must supply an authorized credential; pairing is not an account-creation or permission-granting operation.
3. For a dedicated, school-controlled attendance computer, use a dedicated `DEVICE` credential. Check **Remember a dedicated device credential on this trusted computer** only when that is intended. Ordinary account tokens remain in tab/session storage even if this checkbox is checked.
4. Select **Verify and pair school connection**. Confirm the displayed school and role. The application verifies `/api/client-context` before creating or selecting its school/account store. A successful pairing starts roster and permitted class-period refreshes.
5. Where the role exposes **Students & QR IDs**, use **Refresh roster** and confirm the successful roster message. A failed refresh keeps the previous roster intact. Dedicated device accounts receive a restricted roster automatically; their management tabs remain unavailable.
6. For class attendance, prepare the authorized periods while connected and confirm the relevant **Class period** can be selected. New learners, changed assignments, or new periods cannot be discovered while the server is unavailable.
7. Let the static shell install while connected. Reopen the desk once while connected and confirm there is no offline-caching error. The **Device connection** section also reports whether persistent local storage was granted. Persistent storage reduces browser eviction risk; it is not a backup.
8. Before depending on disconnected operation, perform the school's acceptance check with synthetic or designated test attendance. Verify local save feedback, synchronization, and the resulting server record. Do not create fake production attendance as a connectivity test.

The account-based **Gate Keeper** workflow belongs in `/portal.html`: it performs a restricted one-person lookup and requires registered-photo confirmation. It does not download the full roster. The dedicated attendance desk is the cached-learner workflow; do not substitute a Gate Keeper account and assume it has the same offline permissions.

The desk caches student ID, name, grade, section, private QR token, and identification assets when fetched. It deliberately does not copy the complete management response, guardian phone numbers, or LRN into that roster cache. Cached photos and generated QR images are available offline only after they have been fetched successfully. The management portal's private API responses and photos are not service-worker cached.

## Record and synchronize at the attendance desk

1. In **Attendance**, select **Attendance type**. For **Class-period attendance**, select **Class period**. The permitted choices depend on the paired role.
2. Enter **Student ID / QR value**, or select **Scan QR**. A recognized QR identifies the learner; scanning alone does not save attendance.
3. Select **Time in** or **Time out**. The learner must exist in the desk's cached roster. Class attendance also requires a cached period.
4. Confirm the explicit message that the punch was **saved on this device; awaiting server acceptance**. This message appears only after the IndexedDB transaction commits. The **Waiting to sync** count and **Recent punches** table reflect the local record.
5. When the school server is reachable, synchronization starts automatically. **Sync now** also requests it. Transient failures schedule retries, beginning at 15 seconds and backing off up to five minutes. Reconnection also attempts synchronization.
6. Confirm that the pending count falls and the record becomes `SYNCED`. A local save and server acceptance are separate events.

Events keep their original UUID, occurrence time, school date, scope, period, and device information through every retry. The client sends chronological batches of at most 200 and serializes overlapping sync attempts. Only an exact, complete batch acknowledgement advances local status. A lost response after a server commit therefore retries the original event rather than inventing a new punch.

Attendance dates use `Asia/Manila`. Keep device clocks accurate. The server validates authorization, the occurrence date/time, attendance ordering, and assignments when a record arrives. Capturing a record offline does not guarantee that the server will accept it later.

## Management portal punches

1. Sign in through `/portal-login.html` and open the authorized learner/scanner view.
2. Select **Open scanner**. Choose the attendance scope and assigned class where available, then select **Start scanning**. Gate accounts use school gate attendance.
3. Scan the learner or teacher QR. For a Gate Keeper, the school server must resolve the identity and load the registered photograph. A person with no registered photo cannot be recorded by this workflow.
4. Select **Continue to attendance action**, compare the photograph with the person, and check the photo-confirmation box. Select **Record learner time-in**, **Record learner time-out**, or the corresponding teacher action.
5. Read the local-save feedback. If the acknowledgement fails, **Attendance synchronization** shows that the record remains on this device. Use **Retry pending attendance** after correcting the connection problem. Transient failures also retry automatically after 30 seconds.
6. After a reload or a new login, return as the same school, role, and account. Its pending queue is reopened and retried after authentication. Signing in as another account does not submit the original account's queue.

Student events use `/api/sync/events`; teacher gate events use `/api/gate/teacher-events`. Both preserve the original event ID. The real-browser test covers a server commit followed by a failed acknowledgement for both types, then reload and successful replay.

The desk and portal use separate queue namespaces. **The desk's encrypted export does not export the portal's queue.** Portal events remain recoverable through the original browser profile and matching account; there is currently no portal queue-export control. Synchronize those records before retiring or clearing that browser profile.

## Interpret failures and review states

| Message or state | Meaning | Operator action |
| --- | --- | --- |
| `PENDING` / **Waiting to sync** | The local transaction committed; the server has not confirmed the record. | Keep the browser data, reconnect to the school server, and retry. |
| `SYNCED` | The server acknowledged acceptance or an exact replay of an already accepted event. | Review normal attendance/report results as needed. |
| `DUPLICATE` | Another attendance record already occupies the relevant attendance key. | Inspect the reason and existing server attendance; do not treat it as a newly accepted punch. |
| `REJECTED` / **Needs review** | The server rejected the event with a terminal reason. | Ask the authorized school administrator to inspect the reason and server evidence. Correct the underlying identity, assignment, date, or attendance issue through the appropriate workflow. |
| **Attendance was NOT saved** | Storage failed, including quota exhaustion or a transaction abort. | Keep a manual attendance record immediately. Restore storage availability, then record the missing punch through an authorized process. A green connection indicator does not make this failed save durable. |
| **Synchronization did not complete** | The local queue remains pending because the request or acknowledgement failed. | Preserve the queue and retry after the network/server problem is resolved. |
| Expired session, unauthorized/forbidden request, or mismatched profile | The credential cannot submit this queue as currently authenticated. | Reauthenticate or obtain a valid credential for the original identity. Do not assign the queue to an unrelated account to bypass authorization. |
| Close other attendance tabs to update local storage | Another open tab blocks a schema upgrade. | Close the older attendance tabs and reopen. Do not clear site data. |

The desk displays the most recent 40 punches. The portal review panel displays up to 30 rejected/duplicate records, while its count includes the matching local review records. The current client does not automatically edit, delete, or force-resubmit terminally rejected attendance. Preserve the evidence when escalating a discrepancy.

Normal management changes—registration, account changes, photos, schedules, calendar edits, settings, and reports—require the school server. They are not silently placed into the attendance queue when their requests fail.

## Profile boundaries and credential changes

The local profile key contains the normalized API origin, school ID, role, and device/account principal ID. The desk verifies that context again before synchronization. The portal derives its profile from authenticated account information.

Changing the paired identity selects a different IndexedDB database and preserves the old one. To return to an earlier queue, use the original browser origin/profile and pair the original identity again. Wait for an in-progress punch or synchronization to finish before changing the connection.

Changing the server hostname, scheme, or port can change both browser storage access and the profile key. Changing the account or creating a replacement device identity also changes the key. Complete synchronization and export desk attendance before such a migration. A backup for one profile is deliberately refused by a different profile; the UI does not provide automatic cross-origin or cross-account migration.

Remembered device credentials and cached identification data are sensitive. A browser local-storage value is not encrypted credential storage. Use an operating-system login and disk encryption on school-controlled devices. Account credentials are session-scoped; closing the tab/session may require a new login or pairing while the school server is available.

## Export an encrypted attendance-desk backup

1. Open the desk under the profile whose attendance needs protection. Confirm the displayed school.
2. In **Local attendance backup and recovery**, enter **Backup passphrase (at least 12 characters)**.
3. Select **Export encrypted attendance backup**.
4. Save the downloaded `attendigo-YYYY-MM-DD.backup.json` file in a location separate from the attendance device. Read the exported-record count in the feedback.
5. Keep the passphrase separately. The application cannot recover a forgotten passphrase.

The export includes all events in that desk profile, including synchronized and review records; it is not limited to the current pending count. It does not include the bearer token, full roster, photos, server database, report files, or another profile's queue. Encryption uses a random salt, a random IV, PBKDF2-SHA-256 with 310,000 iterations, and AES-GCM-256. This protects the exported file; it does not encrypt the live IndexedDB database.

## Restore a desk backup

1. Keep the existing browser data. Restoring is a merge, so there is no need to clear the current queue.
2. Pair the original server, school, role, and identity. On a new computer this first authorization requires the school server.
3. Enter the backup's passphrase in **Backup passphrase (at least 12 characters)**.
4. Select **Restore attendance backup** and choose the encrypted `.json` file. The UI accepts files smaller than 75 MB; validation limits the event list to 100,000 records.
5. Read the restored-record count. A wrong passphrase, altered file, mismatched profile, invalid record, duplicate ID in the file, or conflicting existing event aborts restoration rather than replacing current attendance.
6. Refresh the roster/periods while connected if needed, then select **Sync now**. Existing matching events keep their current local state. Newly restored events become pending and are revalidated by the server; restoring a previously synchronized export can safely return an exact-replay acknowledgement.

Server backups cover records the server has received. They cannot reconstruct a punch that existed only on a lost client. See [DATABASE-RECOVERY.md](DATABASE-RECOVERY.md) for the separate server backup and recovery procedure.

## Adopt records from the previous unbound browser store

Earlier versions used a shared `school-attendance-local` IndexedDB database without an owning school/account. This version opens it without deleting its records and shows **Unassigned records from the previous version** when records exist. They are never submitted automatically.

1. Enter a backup passphrase and select **Export encrypted legacy backup** before changing anything. This preserves all legacy event records in an encrypted file marked `legacy-unassigned`.
2. Establish which school and credential originally recorded the attendance. If that cannot be established, preserve the backup and ask the school administrator to investigate instead of guessing.
3. Pair that original school and identity while connected.
4. Select **Review and assign pending legacy records**. Read the record count and school in the explicit confirmation.
5. Confirm only after verifying ownership. Valid pending events are copied into the paired profile. The original legacy records remain in the old database; existing matching records are not overwritten.
6. Select **Sync now** and review server acceptance or rejection.

Restoring an encrypted legacy backup follows a similar explicit confirmation: the application verifies the current connection and asks whether the unbound backup belongs to that school before merging. Assignment is an operator assertion supported by the original records; the old format cannot prove ownership that it never stored.

## Static cache updates and local data retention

`attendigo-shell-v15` contains an explicit allowlist of first-party HTML, JavaScript, CSS, the manifest, and the locally bundled QR scanner library. Installation waits for the complete list. Updates use the network first and retain canonical static asset paths so cache-busting query strings still work offline.

Authenticated requests, `/api/` requests, private photos, report downloads, external origins, and unlisted routes are excluded from service-worker caching. A missing script receives a 503 text response, not an unrelated HTML shell. On activation, obsolete `attendigo-shell-` and `school-attendance-shell-` caches are removed; unrelated caches and IndexedDB attendance records are left in place.

Connect to the school server to receive updates, let the new shell install, and then reopen the page. Keep an encrypted desk backup before browser maintenance. **Clearing site data, removing the browser profile, device loss, disk failure, or browser eviction can destroy unsynchronized attendance.** Persistent-storage permission, a service worker, or a server backup cannot guarantee recovery of client-only data. Do not rely on private/incognito browsing for unattended durable operation.

## Current UI cleanup and evidence limits

The unsupported **Account settings** action and platform roadmap placeholders were removed. **My profile** now opens a working account-information dialog. The nonfunctional **SARDO Monitoring / Setup required** card, its render/toggle code, and its exclusive styles were removed; the existing API field remains for compatibility. Removing this panel does not add automatic SARDO assessment. Learner “pending confirmation” continues to be identified separately from a confirmed absence.

Desktop and mobile captures of the school-settings and calendar forms were inspected locally using synthetic data. [browser-performance.json](evidence/browser-performance.json) records that visual inspection and retains the historical capture paths and hashes. The screenshot PNGs are intentionally excluded from the public repository and release archive. Seven browser tests exercise real page JavaScript, IndexedDB, service workers, and network failure/retry behavior against local mocked API endpoints. An additional full-stack browser test uses the actual sign-in and management forms over HTTP against PostgreSQL, verifies learner/guardian, calendar, and report-setting persistence, and checks authentication/validation error feedback. Broader backend authorization and PostgreSQL behavior are covered by separate integration evidence. Physical camera decoding, printer behavior, unmanaged-device storage retention, and production LAN conditions are not established by these browser tests.
