# Admin UX map

The admin is an operational workspace. It should help one person choose a job, complete it, and
leave without scanning unrelated controls.

## The six areas

```text
admin
├── today      what needs you, and the next event          (`view=overview`)
├── events     one event at a time                         (`view=events`)
│   └── guests · invitation · messages · door · details · photos · best dressed
├── people     people · mailing list · credits             (`view=operations`)
├── messages   write · planned · sent · polls · feedback
├── content    albums · words · pitches · games · files
└── settings   team · guest options · alerts · health
```

`features/admin/ui/admin-places.ts` is the only list of places. The menu, the tabs, the "go to"
search and what each role can see are read from it. Add a place there, with the permission it needs.

`features/auth/admin-route-permissions.ts` is the only list of who may call which endpoint. It
matches whole path segments, so an event's name never changes who can edit it. A path with no rule
belongs to the owner.

## Structure rules

- One row of areas, then at most one row of tabs. Never stack a third. On a phone the areas are a
  bar along the bottom.
- Today is one list. Each thing has one action, and says what happened rather than which system
  noticed it. Reports and past notifications stay closed until asked for.
- Events opens on the next event. "All events" is one tap away. A tab is part of the address
  (`tab=door`), so back and shared links work.
- Whatever is opened inside a page is in the address too (`person=`, `event=`, `open=`), so back,
  refresh and signing in again all return to it.
- Plain `/admin` opens the page this admin was last on in this browser. An address that names a page
  always wins, and back never passes through plain `/admin`.
- How a list is filtered and sorted is kept for the next visit. A link that asks for something
  starts the list without those filters. Searches last as long as the browser tab.
- A guest is one line. What is ordinary is left unsaid, so an exception is what the eye finds. Tap
  a name for its one main action, then the quiet ones, with cancel or refund last.
- A person is one page. It opens in place of the list, with their tickets first, then how they sign in,
  then what they are allowed to do. A ticket has the same actions here as on the guest list, from
  `use-ticket-actions.ts`.
- Someone who is only looking gets no emails, ticket links or takings. The server leaves them out.
- Each panel owns its data and actions. The shell owns navigation and the shared status line.
- Event-night operations are capability-shaped. A staff link composes only its door, checkpoint,
  guest, team, and photo tools. Retired scoring permissions do not resurrect a scoring screen.
- Team setup is pre-event work: balance every valid ticket, then deliberately email the final team
  cards. Check-in is a separate arrival fact and never gates assignment.

## Page rules

- The workspace shell is wider than the public reading layout. Tables, image grids, and
  operational controls need room.
- The area's name and the tab are the heading. A panel starts with its first useful thing, and adds
  a sentence only when it changes what the person would do.
- Display labels may become clearer without changing stable `view` query values used by deep
  links and saved URLs.
- Destructive or high-risk actions stay near the resource they affect and keep their existing
  confirmation and step-up checks.
- Rare cleanup controls stay collapsed in Settings, under tidy up. The gallery keeps its own two-pane workspace: album list on the left, selected album on the right.
- List/detail tools replace the list with the selected detail on small screens and provide an
  explicit back action. Wider screens may keep the list beside the selected resource.

## Albums

```text
albums
├── album list        search, select, create
└── selected album
    ├── album details  title, date, description, status, public links
    ├── upload bay     drop, paste, choose photos, progress
    ├── photo filter   search and bulk selection
    └── photo grid     larger previews, ordering, cover, metadata, delete
```

The gallery is an image-first task. Preview size and spacing take priority over fitting more
controls into one viewport. Photo actions remain on each card so ordering and metadata work stays
local to the image.

## Shared parts

Reach for these before writing another version of the same thing.

- **Something added one at a time** (a place, a helper, an alert email): `AddRow`, one box with its
  button inside.
- **A name or number already on screen**: `InlineEdit`. Tap it to change it. Enter or leaving it
  saves, Escape cancels, and nothing around it moves.
- **What just happened**: `AdminToast`. It floats, so the page does not shift. Good news leaves by
  itself; an error stays until it is closed.
- **Are you sure**: `useActionDialog`, never `window.confirm` or `window.prompt`. Ask only before
  something that is hard to undo.
- **Where someone scans**: a place. Door is built in to every event; the rest are rows from that
  event's own list, each with its own link, amounts and count.
- **Where someone was**: the page, person, event or game goes in the address, so back and refresh
  return to it. `admin-memory.ts` decides what of an address may be kept for the next visit: never a
  person, a ticket, a search or a half-done form. Each area remembers its last page independently. Today always opens the overview.
  Direct links take priority. The editor can reopen without restoring a specific post.
  A new event tab goes in `EVENT_TABS`.
- **How a list was filtered or sorted**: `useAdminChoice`, for choices from a fixed list. Kept in this
  browser for each admin. A filter that can hide rows shows that it is on and can be cleared in one
  press. Use `useAdminToggle` for display choices and `useAdminFilterKey` for short identifiers.
  Settings → reset my admin views clears automatic preferences for the current admin on this browser.
  Named views and drafts have their own storage. Searches use `useRemembered` and last as long as the tab.

- **Everything about one person**: their page. Tickets, sign-in, roles, blocking, whether they can
  send files, how much at once, and what they have sent. Each file opens on the files page, and the
  sender's name there leads back.

Show, do not explain. A name links to its page, a count links to its list, and a figure that can
change is tapped where it stands. A sentence stays only when it says something the screen cannot,
such as what is about to be sent, charged or deleted.

## Where a control lives

| It changes                               | It lives   |
| ---------------------------------------- | ---------- |
| one person, wherever they go             | their page |
| one night                                | that event |
| what is normal for every person or event | settings   |

A page shows what is true there, including what comes from elsewhere, and links across to change it.
It never keeps a second copy of the control. The normal is set once in the middle and the exception
is set next to the person or event it is for. Anything given to people one by one also has a filter
on the people page, so all of the exceptions can be seen at once.

Do not type an event, ticket type, time zone or place name into a component. Read it from the event
or from `lib/shared/config.ts`.

## Rhythm and control rules

- Use a clear section gap between work areas, a smaller gap inside a panel, and a tight gap only
  for related filters.
- Keep the workspace neutral-first. Use green only for healthy or successful state, amber for work
  waiting or needing attention, and red for an actual failure or block. Inactive, expired, and
  historical state stays grey. Every state keeps a written label; colour is a scanning aid, not the
  only carrier of meaning.
- Primary actions use a bordered or filled button with a 44px touch target. Underlined text is for
  secondary actions, but it still gets a usable hit area.
- Toolbars wrap on small screens. Stats collapse to one or two columns before they become narrow.
- Door and checkpoint tools assume one hand, poor signal, noise, and time pressure. The current
  station is explicit, search tolerates names or ticket references, QR capture lives inside that
  search control, and a grouped order can be admitted without scanning each code.
- Keep dangerous actions visually separate from routine actions. Confirmations and step-up checks
  stay attached to the action they protect.
- Use the image or resource title as the main anchor. IDs, timestamps, and storage details stay
  quiet until needed.
