# Party line-up

The line-up at `/shiny-shokoto/lineup` (short link `/lineup`, a temporary redirect) lets DJs claim a time and build their set from a shared song
bank. Anyone with the address can read it. It is kept out of search, the sitemap, and site
navigation.

[`lineup.server.ts`](../features/lineup/lineup.server.ts) owns the rules and
[`types.ts`](../features/lineup/types.ts) holds the pure timeline and ordering logic.

## Who can change what

| Person          | Proof                                      | Can change                                             |
| --------------- | ------------------------------------------ | ------------------------------------------------------ |
| Visitor         | None                                       | Claim one open slot                                    |
| DJ with a claim | Edit key                                   | Their name, vibe, and songs, until the board is locked |
| Abel            | Admin session with event-management access | Everything, including while the board is locked        |

## Edit key

A claim creates a random key for that one slot. The database stores only its SHA-256 hash.

- **Scope:** one slot. It is not an account and grants no other access.
- **Home:** the httpOnly `mah-lineup-dj` cookie, for 90 days. The private link carries the key in its
  `#edit=` fragment, which browsers do not send to servers. The page exchanges it for the cookie and
  removes it from the address.
- **Revocation:** making a new link for a slot, or releasing the claim, stops every earlier key.
  Moving a claim keeps its key.

## Consistency

Every write first locks the board row, so changes run one at a time. Two people claiming the same
slot get one winner, and the other is told who has it.

Two DJs may plan the same song. The board highlights it in both sets, names the other DJ, and leaves
the choice to them. Songs in the opening mix count too, so a DJ who takes one sees the overlap.

DJs can type or paste songs, one per line, as "Title - Artist", "Title by Artist", or a title alone.
Each line uses the bank's song when one matches; otherwise it joins the bank under "Added by DJs". A
pasted list saves completely or not at all. The board does not read playlists from a link.

A must-play song stays with its slot when a DJ leaves or moves, unless another slot also has it.
Names of DJs, the venue, fees, and contact details never belong in the seed data.
