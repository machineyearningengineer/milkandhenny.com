# The Shiny Shokoto invitation

Five playable invitations for one event, `shiny-shokoto`. Each visitor gets one at random and keeps
it. Answering issues a normal free ticket, so capacity, the door scanner, transfers and refunds all
work as they do for any event.

## Going live

1. Create an event with the slug `shiny-shokoto`, status **published**, with one free ticket type
   that has a quantity and a limit of 1 per person. Until it exists, `/shiny-shokoto` is a 404.
2. Look at each one from **admin → events → Shiny Shokoto → invitation**.
3. Press **make the invitation the homepage** when it should replace `/`. The switch is off by
   default and other servers notice within 10 seconds. It stops applying when the event ends or is
   unpublished.

The date, city and dress code are written into the drawings and pages. Changing the event does not
change them.

## Where things are

| Part                                               | Place                                                       |
| -------------------------------------------------- | ----------------------------------------------------------- |
| Markup for the five, and the wall                  | `features/invitation/pages/`                                |
| Drawing, sound and dancing                         | `public/invitation/`                                        |
| What every invitation shares (reply, +1, presents) | `public/invitation/live.js`, `after.js`, `dance.js`         |
| Choosing one, and the homepage switch              | `features/invitation/document.server.ts`                    |
| Reply, ticket, +1                                  | `features/event-operations/invitation-reply.server.ts`      |
| Emails                                             | `features/invitation/email.server.ts`                       |
| Tables                                             | `invitations`, `invitation_replies`, `invitation_plus_ones` |

## Rules

- `mh-invitation` remembers the design for 60 days. `mh-site` means "just the site" for a week.
- `?design=ring` shows one without dealing it. `?ticket=…` reopens a guest's own, already signed.
- A second reply from the same email sends the first ticket again. The page never shows that ticket.
- A guest has one +1. The +1 gets an email and has to sign for themselves to be on the list.
- The clip is made in the browser. Nothing is uploaded.
- A fault in the invitation falls back to the ordinary homepage.

## The wall

`/wall/<token>` is for the screen at the party. The token is the only credential: it shows first
names and signatures, and can hide one. Making a new link stops the old one. Cancelled and hidden
guests do not appear. Move the mouse on the page to see the controls.

## Presents

`/present` opens Stripe for £1 to £500. It issues nothing. The webhook recognises these by
`metadata.kind = birthday-present` and ignores them; refund one from Stripe. Without Stripe keys the
buttons and the line in the email are left out.
