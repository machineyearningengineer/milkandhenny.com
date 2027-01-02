# The Shiny Shokoto invitation

Five playable invitations for one event, `shiny-shokoto`. Each visitor gets one at random and keeps
it. Answering puts someone on a waiting list; letting them in issues a normal free ticket, so capacity, the door scanner, transfers and refunds all
work as they do for any event.

## Going live

1. Create an event with the slug `shiny-shokoto`, status **published**, with one free ticket type
   that has a quantity and a limit of 1 per person. Until it exists, `/shiny-shokoto` is a 404.
2. Look at each one from **admin → events → Shiny Shokoto → invitation**.
3. Press **make the invitation the homepage** when it should replace `/`. The switch is off by
   default and other servers notice within 10 seconds. It stops applying when the event ends or is
   unpublished.

4. Let people in from the same tab. Set the ticket type's **sales end** to stop taking new answers on
   a date; people already waiting can still be let in after it.

The date, city and dress code are written into the drawings and pages. Changing the event does not
change them.

Friday 22 January 2027 is confirmed. Guests see London until their ticket arrives.
Only ticket holders see the venue and address.

## Email design and sign-off

Use the design saved when the guest replied. An issued invitation follows the current ticket
address. A waiting request follows its saved address. Reopening a different design does not
change that choice. Shiny Shokoto event broadcasts and messages use the same artwork, type,
colours and buttons as the invitation. Letter is the fallback for event updates with no match.
RSVP access links use the matched design and retain the security instructions. Other sign-ins
keep the standard layout. The broadcast preview shows one example and the count for each look.

The templates sign off as Abel. Check previews locally. Do not send a campaign, test message
or correction to guests without Abel’s explicit approval for that send.

### Adding another design

1. Register its key in `INVITATION_DESIGNS` in `features/invitation/types.ts`.
2. Add its invitation page to `PAGES` in `document.server.ts` and its palette and font to
   `LOOKS` in `email-frame.server.ts`. Type checking requires both entries.
3. Save the hero as `public/media/email/shiny-shokoto/<key>.jpg`. The communications
   email tests render every registered design and check that its artwork exists.
4. Use a lowercase letter followed by up to 63 lowercase letters, digits, hyphens or
   underscores. Migration 0126 allows all such keys. The app only accepts registered
   styles from guests. Unknown stored keys display as Letter without rewriting the RSVP.

Broadcasts, scheduled updates and cancellation notices use the communications sender.
RSVP decisions, tickets and plus-one invitations use the tickets sender. Verification
uses the access sender. These channels share the configured reply-to mailbox.

## Emails before and after the night

**admin → events → messages → prepare event plan** makes three for this event, drawn like the invitation
each guest opened: a week before (Friday noon), on the day (2pm), and two days after, only to people
who were scanned in. They are drafts until the plan is scheduled. Create the plan once the date and
venue are set, because the send times come from the event's date. Moving the party to another day moves
every unsent one by the same number of days, at the same time of day, and a planned album opening too.
One that would now be late waits as a draft. Messages you timed yourself stay put. "It's next Friday"
is your wording, so check it if the weekday changes. The photos are on the guest's
ticket, so open the shared album before the last one goes.

## Who gets in

| On the invitation tab                  | The guest gets                                          |
| -------------------------------------- | ------------------------------------------------------- |
| They answer, and have to be let in     | "I've got you down": you'll let them know               |
| **let in**, or **let all in**          | "You're in", with the ticket. They join the wall        |
| **say no**                             | "I can't fit you in". Answering again changes nothing   |
| **take off the list**                  | "You're off the list". The ticket stops working         |
| **let in after all**                   | "You're in", with a new ticket                          |
| **save and send again**, while waiting | "I've got you down" again, at the new address           |
| **let everyone straight in instead**   | Answers get a ticket at once, until the tickets run out |

Click a name, email or phone number in the guest list to edit it. Name and phone changes
leave the signature alone. A new address for a waiting guest or unanswered +1 sends a fresh
email. Changing a ticket holder’s address updates the ticket without sending a copy. Checked-in
guests are read-only here. The design beside the status opens a preview without guest details.

Saying no or taking somebody off also takes their signature down, on a wall that's already open too.
Once they sign in, their page says the same as the email.

**If you cancel the party**, everybody with a ticket and everybody waiting gets your reason by email,
nothing planned goes out, the homepage goes back to normal, and every invitation link says it's off.

Asking first is the default. Replies to these emails reach a person. The ordinary ticket form is
closed for this event, so the invitation is the only way on. An RSVP ticket can't be passed on to somebody else either.

## A guest's own page

Somebody who has answered gets their own page, in their design's colours, instead of the invitation:
at `/shiny-shokoto`, on the homepage while the switch is on, and from **Manage my RSVP**. It has one
main button.

| When                          | It says               | The main button                                    |
| ----------------------------- | --------------------- | -------------------------------------------------- |
| Waiting for a yes             | "I've got you down"   | Join the WhatsApp                                  |
| In                            | "You're in"           | Show my ticket                                     |
| The day of the party          | "It's tonight"        | None: the door code is open                        |
| Checked in                    | "You're here"         | Put a note on the big screen, while notes are open |
| Over, and they came           | "You actually danced" | See the photos                                     |
| Over, and they didn't make it | "I missed you"        | See the photos                                     |

- The phone they answered on is remembered for 60 days (`mh-rsvp`). Without signing in it shows only
  a first name and how they stand. The ticket, the address and who they're bringing need a sign-in.
- **Not Ada?** forgets the phone. `?design=`, `?ticket=`, `?to=` and `?play=1` always show the invitation.
- "Tonight" lasts the whole day in the event's timezone, then until it ends, or eight hours after it
  starts if no end is set. The homepage keeps finding guests their code after new RSVPs close.
- **Invite me to the next one** works from here once the party is over.

Signed in, the ticket, the +1, their details and giving up a spot open in place as **stages**: one full
screen each, with one **Back** and an address (`#ticket`) so the phone's own button works. Never put
a box or a drawer over this page. Saving swaps the words only, so the dancing never stops.

Behind it all, filling the page, is the dancing from their own invitation: `/shiny-shokoto/dance?design=…` in a frame, with
`live.stage` set, no song and nothing to tap. It holds nobody's details. The still underneath is
the dancing's own first frame, so one fades into the other without a jump (`scripts/dance-stills.mjs` takes them
again after a design changes). It shows first, and stays for reduced motion, data saving or no graphics chip.

## Where things are

| Part                                               | Place                                                       |
| -------------------------------------------------- | ----------------------------------------------------------- |
| Markup for the five, and the wall                  | `features/invitation/pages/`                                |
| Drawing, sound and dancing                         | `public/invitation/`                                        |
| What every invitation shares (reply, +1, presents) | `public/invitation/live.js`, `after.js`, `dance.js`         |
| Choosing one, and the homepage switch              | `features/invitation/document.server.ts`                    |
| A guest's own page, and what opens in it           | `features/invitation/you.server.ts`, `you-stages.server.ts` |
| Reply, ticket, +1                                  | `features/event-operations/invitation-reply.server.ts`      |
| Emails                                             | `features/invitation/email.server.ts`                       |
| Tables                                             | `invitations` and the `invitation_*` tables                 |

## Rules

- Each server draws without replacement from batches of 15 for new visitors. Each design gets three
  slots. If waiting requests plus valid replies differ by five or more, one slot moves from the
  leading design to the least represented. Ties are random. A failed count uses equal shares.
  This steers future invitations, with no guarantee of equal RSVP totals.
- `mh-invitation` remembers the design for 60 days.
- While the switch is on, `/` is the invitation on every visit and for link previews. Nothing on it
  leads to the ordinary site. `/?site=1` still opens it.
- The trouble-loading message (`pages/recovery.html`) is for our own scripts only. Instagram adds scripts that our
  policy blocks, and those mustn't count. Inside an app its link asks for the phone's browser.
- `?design=ring` shows one without dealing it. `?ticket=…` reopens a guest's own, already signed.
- **Already RSVP’d?** and **Manage my RSVP** open `/shiny-shokoto?manage=1`, a guest's own page. The
  existing attendee link, code or passkey verifies them. A ticket link alone cannot edit details.
  `&edit=1` opens it at their details, and `&play=1` plays their invitation.
  Active verified emails find waiting requests and valid, unused invitation tickets, including
  replies from before these links were added. Somebody with several can pick which one the RSVP
  uses. Adding another address happens in the account, not here.
  Somebody signed in with an email that hasn't RSVP'd is told which one, and offered another.
- The email about a new passkey or address carries **This wasn't me** (`/access/secure`). The link is
  signed, lasts 30 days, and asks for one tap before it removes that passkey or address and signs
  every device out. It needs no sign-in, because whoever added it may be the one holding the account.
- Adding a first passkey, an authenticator app or changing an email needs a sign-in from the last ten
  minutes. An older one gets **Quick check it's you** in place: a code to their own email, then on with
  it. Somebody with a passkey already uses that instead.
- For 30 minutes the browser that just submitted can redo the signature without opening email.
  Changing a signature updates the invitation and wall. Emails already sent stay unchanged.
  Withdrawal releases the spot and voids any issued ticket. A new RSVP needs fresh approval
  when approval is enabled.
- A second reply from the same email sends the first ticket again. The page never shows that ticket.
- The last screen has one big button, the WhatsApp, and small links under it. **Something wrong? Fix it** opens one
  box: anybody can sign again, and somebody still waiting can correct their email. It works for the browser that just
  answered. The email correction stops once they're let in or turned down.
- **Make a clip** shows when somebody comes back from their ticket email. Presents are offered in the ticket email
  and the week-before email, at `/present`.
- "I have wished Abel happy birthday" is a joke rule, checked on the page only and not stored. Forget it and the
  button says it for you, then ticks it.
- **Invite me to the next one too** is marketing consent. It's asked on the last screen, works only in the browser
  that just answered, and is never assumed.
- Instagram is optional and only admins see it: it links to their profile beside each name in the admin.
- `INVITATION_WHATSAPP_URL` is the group's join link. It shows once somebody has answered, waiting or
  not, and in the ticket email, so don't put the address in the group. This repository is public:
  keep the link in the web service's variables. Unset, the button is left out. If it leaks, reset it
  in WhatsApp and change the variable.
- A guest has one +1 unless you give them another number, from 0 to 5, on the invitation tab. Extra places aren't
  mentioned to guests. The +1 gets an email, signs for themselves, and is let in like anyone else. They're matched by
  email, so signing with another address loses the link. A +1 starts with none of their own.
- They can add their +1 as soon as they've answered, before you've said yes. The +1's invite goes straight away and
  they wait for a yes like anyone else, so you can let in one without the other.
- Until their +1 answers, a guest can change who it is or take them off on their own page, and you can
  **take off** on the invitation tab. A new address gets its own invite. Once they answer, they're their own guest.
- **Add my +1** in the ticket email opens the form straight away (`&bring=1`). "Who are they to you?" is optional and
  only admins see it.
- The invitation tab lists everybody once, with each +1 under the guest who named them first. "Don't know them" is
  anybody waiting with no Instagram and no word on who they are.
- `INVITATION_HOST_WHATSAPP` is your own number, digits only with the country code. Somebody waiting who left no
  Instagram gets a "Message me" link with the message started. Every ticket, for any event, has the same link under "Something wrong?", so
  anybody holding one can see the number. Unset, waiting guests get no link and tickets offer the email instead.
- For a daily email of who's waiting, add yourself in admin → alerts with **daily digest** and **people waiting for a
  yes**. Nothing is sent on a day nobody is waiting.
- The gold cloth: trousers dance behind it to a muffled song, get caught when it comes down, and run off. No browser
  plays sound before the first touch, so until then the cloth only twitches. Reduce motion leaves them out.
- The clip is made in the browser. Nothing is uploaded. The email's link (`&clip=1`) makes it the one big button; it
  can't start by itself because phones only allow the song after a tap.
- **Save to my phone** draws the ticket as a picture in the browser (`public/ticket-picture.js`), on every ticket. The
  picture can't change, so a moved date stays wrong on it. There's no Apple Wallet button: that needs a paid Apple
  Developer account. iPhones on iOS 27 or later are told they can make a pass from a screenshot.
- A signed-in guest has one ticket, inside their own page (`#ticket`): code, directions, venue door code and calendar.
  `/ticket/<reference>` is the same ticket without a sign-in, for the email and the door, and links back to their page.
  An RSVP ticket can't be sent to anybody else, there or through the server. They bring a +1 instead.
- The envelope: Abel nods on the stamp, and the song starts muffled inside it from the first tap.
- A phone set to reduce motion is asked first: let it dance, or keep it still. The answer lasts until the tab closes.
- A fault in the invitation falls back to the ordinary homepage.

## Signature board

Open **signature board** at the top of the Shiny Shokoto invitation list. The private preview
checks every 30 seconds while visible. Waiting guests and visible ticket holders appear together.
Burgundy or Cream is remembered on this browser. Typed names need a fresh opt-in each time.
Check drawings for handwritten names before sharing. Story PNG is 1080 × 1920 and print PNG is
3000 × 4243 for A-series paper. Neither file contains the controls or a guest list.

## The wall

`/wall/<token>` is for the screen at the party. The token is the only credential: it shows first
names and signatures, and can hide one. Making a new link stops the old one. Cancelled and hidden
guests do not appear. Move the mouse on the page to see the controls.

People who arrive or sign within a few seconds of each other come up together, up to six at a time,
with a short rest after. If more than twelve are waiting, the earliest go straight onto the wall. X
while a group is up hides all of them; put anyone back from the guest list.

Between dances it shows three other things:

- **Words**, one at a time on the beat. Edit them on the invitation tab, one line each.
  A 👍 straight after a 🧍 is turned to point at them.
  Two words with a slash, like girl/boy, glitch from one to the other.
- **Notes** from the room, once **open notes** is pressed. That puts a code on the wall which opens
  `/note/<token>`. Notes go straight up. Press X at the wall, or **take down** on the tab.
- **Films and pictures** dropped on the page. They stay in that browser and are gone on a reload. A
  file with `beats` in its name should start on a beat at 121.6 BPM; it is kept in time with the
  tapped tempo.

It keeps running without a signal, but new names and notes wait for one. Tap the space bar along to
the DJ to set the tempo.

## The QR code

`lib/shared/qr-art.ts` draws every Milk & Henny code: tickets, emails, prints and the wall. Pass
`round` for the sticker. The two-factor setup code stays plain.

The printed stickers carry `/hi`, a temporary redirect to `/shiny-shokoto`. To point them somewhere else later,
change `src/routes/hi.ts`. Never remove it: the stickers can't be changed.

## Presents

`/present` opens Stripe for £1 to £500. It issues nothing. The webhook recognises these by
`metadata.kind = birthday-present` and ignores them; refund one from Stripe. Without Stripe keys the
buttons and the line in the email are left out.

`/present?design=…` wears the colours of the invitation the guest came from, so nothing changes colour on
the way in. The links on their page and in their emails carry it. Without one it is in the site's colours.

### Reusing RSVP management

Register each invitation in `rsvpEvents` with its slug, path and title. Bind that same
server-owned event to `invitationPage` and `manageRequest` in its route. Supply the event
path to the page config and use `managePath(event)` in its emails. The event provides its
own invitation artwork, copy and renderer. The account at `/my` finds active requests
and unused free invitation tickets through verified email addresses. A ticket URL alone
does not grant editing access.

For a service update to existing guests use the admin event email endpoint with
`recipients: "active-rsvps"`, `rsvpBefore` (a past UTC ISO timestamp with milliseconds),
subject and body. Preview with `preview: true` first. Send with the same cutoff and a stable
request ID. This includes pending requests and valid unused free invitation tickets,
excludes suppressed addresses and deduplicates by address. It does not subscribe anyone.

## Song requests and guest messages

Share https://milkandhenny.com/songs once the page is live. The same link works in a Story, WhatsApp and email. Never paste a sign-in or ticket link into a broadcast.

Anyone can browse. Adding or voting uses the existing attendee session, including MFA. A visitor without a session can use a passkey or request a one-time email. Entering the code in the original browser keeps the draft even if the email app opens links elsewhere. Drafts expire after 20 minutes. Signing in does not submit the request or change an RSVP.

Open **Song bank** on `/lineup` and select **Most requested** to rank the whole bank by votes, including songs already on the board. A heart is the vote count from `/songs`. It does not assign a song or mark it as Abel’s pick. Select **Most requested** again to restore the priority order. The organiser can expand **Requested by** in the song bank to see who asked. DJs see totals and make their own picks. Locking the board closes requests. A request joins the song already there when the title and one of the artists agree, give or take case, accents, "feat." and a slip or two of the thumb (`features/lineup/same-song.ts`). A remix or a different number stays its own song. The public list includes the song bank, so keep private notes out of song and artist names.

### Manual plan for Friday 22 January 2027

The manual announcements are drafts. Use the event announcement tool for the saved invitation design and check the audience preview. A ticket-holder announcement misses pending RSVPs. Check for an existing saved plan before using the updated week-before template.

- **Once live** — Story and WhatsApp, then a manual announcement. “What’s the one song that'll get you on the floor? Add it here or back someone else's pick. The DJs are watching 👀 https://milkandhenny.com/songs”
- **Friday 15 January, noon London time** — include requests in the ticket reminder. No separate chase.
- **Thursday 21 January** — share the three most requested titles and artists on Stories or WhatsApp. Use counts from All songs, include ties and leave names out. “You lot have spoken. These are the three to beat. Which one’s getting the biggest reaction tomorrow?”
- **Friday 22 January, 2 pm** — ticket and arrival details. Keep the address private.
- **Sunday 24 January, noon** — thank checked-in guests and share photos if ready.

### Manual launch email

**Subject** What gets you moving?

What’s the one song that’ll drag you onto the dance floor at Shiny Shokoto?

[Request a song](https://milkandhenny.com/songs)

Already there? Give it your vote. You can browse straight away. Use your RSVP email when you make a request so I know who to thank.

The DJs get the final say. I’m making no promises.

Abel
