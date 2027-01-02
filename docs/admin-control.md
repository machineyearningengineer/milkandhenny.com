# Admin control from the terminal

The CLI uses the same authenticated `/api/admin/*` routes as the browser admin
panel, and `/api/upload/transfer/*` for file transfers. This keeps event, ticket, refund, email, scanner, content, and storage
rules in the application instead of bypassing them with direct SQL.

## Authentication

Use a deployed base URL. Sign in once in the browser and let the CLI store the short-lived JWT
in the operating system's protected credential store:

```sh
pnpm cli auth login --base-url https://milkandhenny.com
pnpm cli auth step-up --base-url https://milkandhenny.com
pnpm cli events list --base-url https://milkandhenny.com
pnpm cli auth logout --base-url https://milkandhenny.com
```

`auth login` opens the browser for a one-time approval. It stores only the JWT,
not the password. macOS uses Keychain, Linux uses Secret Service, and Windows
uses user-scoped DPAPI storage. When the JWT expires or is revoked, the next
command starts browser approval again and updates the stored value. `auth revoke` requires step-up re-authentication,
revokes the exact current CLI session remotely, and removes the local token. Use
`auth revoke --role admin` or `--role all` for role-wide invalidation.

For one-off or non-interactive commands, avoid putting a real password in shell
history. An existing JWT can be supplied through a protected environment
variable:

```sh
pnpm cli admin request GET /api/admin/events \
  --base-url https://milkandhenny.com \
  --admin-token "$MILK_HENNY_ADMIN_TOKEN"
```

## Any existing admin control

`admin request` can call every route below the `/api/admin/` boundary, plus
protected system diagnostics and the best-dressed admin controls:

```sh
pnpm cli admin request GET /api/admin/events --admin-token "$TOKEN"

pnpm cli admin request PATCH /api/admin/events/after-school-club-2026-09-01 \
  --file ./event-update.json --admin-token "$TOKEN" --yes

pnpm cli admin request POST /api/admin/events/after-school-club-2026-09-01/tickets \
  --json '{"action":"resend","ticketId":"TICKET_ID"}' \
  --admin-token "$TOKEN" --yes
```

Use `--output` to keep a response byte-for-byte:

```sh
pnpm cli admin request GET /api/admin/events --output ./events.json
```

For several requests, put their method, path, and optional body in a JSON array:

```json
[
  { "method": "GET", "path": "/api/admin/events" },
  { "method": "GET", "path": "/api/admin/communications" }
]
```

```sh
pnpm cli admin batch --file ./requests.json
```

Each route keeps its authorization and validation. Mutating batches require the usual confirmation
and any step-up permission. Live scoring tools are retired; historical scoring commands are for
explicit administrative recovery, not routine event setup.

Useful controls include:

- event settings, ticket types, guest requests, ticket actions, checkpoints,
  scanner links, uploads, and attendee email;
- albums, photos, word media, word shares, pitches, reports, and content
  summaries;
- transfer cleanup and media processing;
- token sessions and token revocation.

The non-`/api/admin/` controls are deliberately allow-listed. The CLI can read
`/api/debug` and `/api/health`, and can operate the protected best-dressed
voting window and code controls. It cannot submit public votes through the
admin command.

The CLI rejects paths outside this allow-list. It does not expose arbitrary SQL:
direct SQL would bypass capacity, refund, redemption, and authentication rules.

## Send files

One command uploads a folder and prints the share link. It needs only the browser login above:
no `.env`, database, or storage credentials.

```sh
pnpm cli transfers upload --dir ~/Desktop/contract --title 'Contract and invoice' --expires 14d
```

Expiry accepts minutes, hours, or days up to `30d` and defaults to `7d`. Rerun the same command to
resume an interrupted upload; if a file changed in between, the unfinished upload is discarded and
a new one starts. HEIC photos upload with a viewable JPEG beside the original. Subfolders are
skipped with a warning.

`transfers list`, `show`, `append`, `delete-file`, `delete`, `cleanup`, `nuke`, `queue status`, and
`media retry` use the same login. Deleting a transfer, cleanup, nuke, and media retry also ask for a
protected session. Only `queue clear`, `media-drain`, and `media-reconcile` still connect to the
database directly, so they need the server's environment.

## Event shortcuts

Common event and ticket changes have shorter commands:

```sh
pnpm cli events list --base-url https://milkandhenny.com --admin-token "$TOKEN"
pnpm cli events show EVENT_SLUG --base-url https://milkandhenny.com --admin-token "$TOKEN"

pnpm cli events ticket list EVENT_SLUG --admin-token "$TOKEN"

pnpm cli events ticket add EVENT_SLUG \
  --id entry \
  --name 'Entry' \
  --price 10 \
  --quantity 80 \
  --per-person-limit 3 \
  --description 'Entry only. Food is an extra £10 per person on the day, subject to availability.' \
  --admin-token "$TOKEN" --yes

pnpm cli events ticket update EVENT_SLUG standard \
  --name 'Entry + Food Pass' \
  --price 15 \
  --quantity 50 \
  --admin-token "$TOKEN" --yes

pnpm cli events staff role archive EVENT_SLUG ROLE_ID \
  --reason 'superseded after final crew setup' \
  --step-up --yes

pnpm cli events staff role activities EVENT_SLUG ROLE_ID \
  --all \
  --reason 'include activities added after crew setup' \
  --step-up --yes
```

Ticket updates preserve the ticket type ID. Removing a sold ticket type is
still rejected by the database, as it should be.

Retiring a staff role preserves its audit history while revoking every active
assignment, invitation, device, and shared station attached to it.
Updating a role to include all live activities also updates its active assignments,
so existing staff links keep working without being reissued.

## Safety controls

- `GET` requests run immediately.
- Mutations show a confirmation prompt by default.
- `--dry-run` prints the exact method, path, and body without sending it.
- `--yes` skips the prompt for scripts and agent workflows.
- `--step-up` reuses a valid protected session from the operating-system credential
  store, or opens one browser approval when needed. The token is bound to the current
  CLI login and expires after at most five minutes. `auth step-up` can establish it
  before a batch. `--admin-password` remains an explicit noninteractive
  fallback; the CLI never prompts for a password during browser step-up.
- `--yes` skips only the mutation confirmation. It never skips authentication or
  browser approval.

For an email, use the event email route with `preview: true` first. Send only
after reviewing the rendered message and recipient count.

### Invitation approvals

In Events → Invitation, filter by status, guest type, invite version, signature
or RSVP dates (inclusive, London time). This browser remembers those settings
and the sort order per event. The list says which filters are on and how many
people they leave. Reset filters and sort restores the defaults.

A search looks through everyone. Matches the filters hide are listed under
**found outside your filters**. They can be ticked one by one, but **Select all
matching** leaves them out. The guests, people and pitches lists do the same.

Search terms and selected people are temporary.

Tick individual waiting guests or choose all matching, primary guests only
or +1s only. Each bulk choice replaces the selection. A name shown just for
context is never added by that search. Selecting an inviter does not tick
their +1. Changing a filter or search clears the selection.

**Move back to waiting** is for someone who is in. Their ticket stops working and
the spot opens up, but they keep their place in the queue, signature and +1. They
are only emailed if you tick the box. They show as **was in before**, and **Select
all matching** leaves them out, so they're let in again one at a time.

A guest who taps **I can't make it** on their own page, or who you mark with the same
button, moves to **can't make it**, whether they were waiting or in. Marking them
yourself sends no email. Their details, signature and +1 are kept. A ticket
they held stops working and the spot opens up. They can RSVP again while answers are
open, or sign in and tap **Put me back**, which puts them at the back of the queue, or you can let them in after all.
Nobody who answers is ever deleted from the list.

**Remove for good** emails them and stops them answering again, as **say no** does for
somebody waiting. Their details are still kept, under **said no**. **Let them RSVP
again** lifts it without an email, by moving them to **can't make it**.

**Let in selected** opens the recipient list. Confirming issues tickets and
sends emails. Keep the tab open. The admin checks each RSVP against the name,
email and waiting status reviewed. If one fails it carries on, then names who
wasn't let in and why. They stay ticked. It only stops early if you're signed
out or the site keeps failing. Automatic
approval is a separate setting for future answers.

### Door links

In Events → Door → Scan tickets, use **New named link** for each helper.
Security can scan and undo. Trusted helper can also request additions.
Venue manager can only view the guest list, including pending names.
Only grant direct additions to someone trusted to override the ticket limit.
Approving door requests is separate from approving invitation RSVPs.

The existing step-up protected scanner-links endpoint also accepts an ISO
`startsAt` and a `permissions` object on POST. Supply all four flags
(`checkIn`, `requestGuests`, `addGuests`, `approveRequests`) explicitly for a
custom role. Without overrides the legacy API scanner can request guests.
PATCH by token with individual flags, or change an upcoming start time.
A null start on PATCH opens a scheduled link immediately. Already active
links cannot be rescheduled. Revoke them and issue a fresh named link.
Permissions apply to everyone holding that URL. Check offline phones have
synced before turning off a link. Keep QR codes and URLs private.

For guards standing with you, choose **Pair security phones**. Show the
branded code privately. Each guard scans with their camera, opens their
usual browser and taps **Pair this phone**. Compare the new Security number
with the guard, rename it, then **Stop pairing** when everyone is present.
The code lasts at most five minutes. Creating a replacement closes the
previous code. A screenshot works during that window, so check the phone
list and turn off unexpected entries. Stopping pairing does not disable
existing phones.

Each paired browser can check in and undo its own recent entries. The count
is the number of valid tickets still checked in by that browser. Cookies
must stay enabled. A forwarded scanner URL alone cannot open the list.
Browser storage is not a hardware identity. Revocation blocks online use
and future sync, but a disconnected phone may still show its cached list.
Keep phones connected and finish syncing before expiry.

The step-up protected scanner-links POST accepts `{"action":"pair"}`.
DELETE with `{"action":"stop-pairing"}` closes enrollment. PATCH with
`token` and `label` renames a paired browser. Paired access is fixed at
check-in only. For wider duties create a separate named helper link.
