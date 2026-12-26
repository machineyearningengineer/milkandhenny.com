# Design language

Milk & Henny uses Lora for reading, Geist Mono for controls, warm stone surfaces, and restrained
motion. Editorial pages give content a narrow reading measure and generous spacing. Operational
screens use the same tokens with layouts suited to their tasks.

## Color

The palette is defined as CSS variables in `src/styles/globals.css` and switched via `[data-theme="dark"]`.

Use these rules:

- Use theme variables or classes for component colors.
- **Neutral-first**: most UI should read as stone + ink, with emphasis via weight/opacity/spacing.
- **Light mode** uses cream/warm stone (paper-like).
- **Dark mode** uses deep warm brown (ink-like), not blue-black.
- **Single accent**: amber is used sparingly to signal meaning (featured/emphasis/affordance), not decoration.
- **Admin semantic colour**: operational state may use restrained green (healthy/success), amber
  (waiting/attention), and red (failed/blocked). Keep surrounding surfaces neutral, always pair colour
  with a written label, and leave inactive or historical states grey.
- Links use underline, opacity, or weight changes before a new color.

### Theme tokens

Do not duplicate the color values in documentation; the implementation uses OKLCH tokens and may
be tuned. Preserve these roles:

| Token group                                                  | Role                                  |
| ------------------------------------------------------------ | ------------------------------------- |
| `--background`, `--foreground`                               | Primary paper and ink                 |
| `--stone-100` through `--stone-500`                          | Surfaces, borders, and text hierarchy |
| `--prose-body`, `--prose-heading`                            | Editorial reading hierarchy           |
| `--prose-hashtag`                                            | Restrained warm accent                |
| `--selection-bg`, `--selection-fg`                           | Text selection                        |
| `--status-positive`, `--status-attention`, `--status-danger` | Operational status semantics          |

- Add new tokens in `src/styles/globals.css` for light and dark themes.
- For interactive states, prefer underline/opacity/weight changes before adding new hues.

Related utilities:

- `theme-muted`, `theme-subtle`, `theme-faint`
- `theme-border`, `theme-border-strong`, `theme-border-faint`

## Typography

### Editorial surfaces

Routes: `/`, `/words`, `/words/[slug]`, `/vault/[slug]`, `/pics`

- **Titles + body**: `font-serif` (Lora) for reading comfort.
- **Labels + metadata** (date, reading time, crumbs, share): `font-mono` (Geist Mono).
- **Prose wrapper**: `.prose-blog` sets the reading rhythm (size, line-height, spacing).

### Operational surfaces

Admin, games, scanners, and the pitch studio use task-specific layouts. Reuse the theme tokens,
controls, focus treatment, and typography; prose layout is optional on these surfaces.

## Editorial layout

Editorial pages use:

- Single column.
- Max width: `max-w-2xl`.
- Generous vertical spacing.
- Hairline dividers using `theme-border`.

Keep editorial navigation small enough to fit the reading column.

## Spacing

- **Max width** stays `max-w-2xl` (reading measure > density).
- **Horizontal padding** stays consistent (`px-6`) so pages align.
- **Vertical spacing** should come from a small repeatable set (avoid one-off `mt-[23px]`-style tweaks).
- **Dividers** are hairlines (`theme-border`) used to separate sections, not to create boxes.

## Editorial components

Keep these consistent so new pages feel like they belong immediately:

- **Header / nav**: mono, lowercase, tight tracking; minimal links; no icons unless necessary.
- **Post list items**: title-first; metadata is quiet (`theme-muted`), never competing with the title.
- **Post pages**: generous top padding; reading progress bar is a 2px accent, not a decoration.
- **Footer**: mono, faint; one or two lines max; no link grids.

## Images and diagrams

Images explain content or show the product. Diagrams use the site fonts, theme tokens, and
hairline connectors. Label flows and ownership; keep timing illustrative unless it was measured.

- Prefer **one strong image** over multiple small ones.
- If an image has meaning, it should have **alt text** and render with a **caption** (figure-like treatment).
- Avoid heavy shadows, borders, or saturated overlays; let the warm stone surfaces do the work.

## Copy

- **UI labels** are short, lowercase, and mono (tool-like, calm).
- **Headlines** can be more expressive (serif), but avoid gimmicks (no emoji, no excessive punctuation).
- Name the action or state directly in navigation and metadata.
- Describe behavior, constraints, and recovery. Cut praise, generic significance, repeated summaries,
  and claims unsupported by the implementation. Keep historical observations dated.
- Use headings to locate information. Reserve tables for comparisons and structured data.

## Interaction

Controls use:

- **Hover** should usually be `opacity` changes, not sudden color flips.
- **Focus** uses a consistent theme-aware outline for keyboard navigation.
- **Press** uses the shared one-pixel/scale response. Feature-local buttons do
  not invent their own timing.
- **Embeds** (like album cards) should not rely on inline styles for hover behavior.
  Keep hover effects in CSS so the cascade is predictable.

### Action hierarchy

Use the `mh-action` primitive so the same hierarchy reads consistently across
public, attendee, staff, and admin surfaces:

- `mh-action--primary`: the one clearest next step; filled ink on paper.
- `mh-action--secondary`: a visible alternative; transparent with a hairline.
- `mh-action--quiet`: low-emphasis utility action; a restrained underline.
- `mh-action--danger`: destructive or difficult-to-reverse; amber outline and text.
- `mh-action--icon`: a 44px square supplement for an icon-only control. It still
  requires an accessible name.

The base class owns target size, mono typography, spacing, and reaction timing.
All ordinary buttons also inherit the site-wide hover/press transition, so
older feature-local controls do not snap while they are migrated to a named
variant.

### Navigation is contextual

Games share `GameFrame`, `GameFrameHeader`, and `GameFrameFooter`. The frame owns palette,
header spacing, safe-area padding, the menu position, and footer rhythm. Games supply the back
action, public status, necessary live controls, optional menu controls (such as sound), and their
own main content. The common menu always offers Things and home; shared room headers put
departures and sound controls in that menu, with departure behavior owned by the game. Do not repeat the site
brand or game name in a header that already has contextual navigation. Rules and settings use the native `Disclosure` / `DisclosureSummary` primitive,
with a consistent 44px trigger, plus/minus indicator, and keyboard focus.

Keep one focal task per phone state. A private Imposter reveal makes the word or role dominant,
its immediate instruction secondary, and category/hints quieter. Crew do not read the candidate
shortlist during the quick reveal; imposters receive it when enabled. Header and footer controls
are hidden while a private role is visible and return when it is concealed. Lobby invites show
the QR and room code together by default, followed by players/readiness, settings, and the one
start action. Optional rules follow the start action rather than interrupting joining.

The public account control shares the theme pull's cord and handle geometry, with a cog, a longer
cord, and enough separation for two independent touch targets. Keep it visible and raised on
account and sign-in pages; pulling it again returns to the source page. Its page transition respects
reduced motion. Games keep account access in their shared menu.

The site is a sequence of rooms, not a dashboard with the same navigation on
every page. The home page presents the main destinations. Deep public pages
may add breadcrumbs and a contextual journey rail, while Things, live games,
the studio, admin, health, and transactional surfaces keep their own controls.

Keep a contextual back link and the brand separate with a real responsive gap;
the brand is already the quiet route home. Do not add a second global home
control beside it just to fill the header. A full footer is for public
editorial, legal, contact, and subscription surfaces, not a compulsory element
of every product screen. See [navigation.md](./navigation.md) for the browser
history and URL-state rule.

## Accessibility

- Don’t remove focus rings; use the existing theme-aware focus outline.
- Keep contrast high for body text; use muted tokens for metadata, not for primary content.
- Interactive text should still read as interactive (underline is fine; loud colors are not required).

## Motion

Motion exists to clarify, not decorate:

- Theme transitions use a soft 0.4s ease.
- Content animations are short and rare (e.g. slide-in modal, gentle image fade).
- Avoid defining custom CSS utilities that collide with Tailwind utilities.
  Example: never create a `.duration-300` class (Tailwind already owns that name).

## Styles

We intentionally keep styling in three buckets:

1. **Tailwind utilities in components** (default).
2. **Global CSS for tokens + prose + a small set of site-wide primitives** (`src/styles/globals.css`).
3. **Rare bespoke CSS classes** for hard-to-express rules (markdown prose, embeds, keyframe-driven animations).

Tailwind v4 layering is used to keep ordering deterministic:

- `@layer base`: element defaults, a11y, global behaviors
- `@layer components`: prose + shared primitives
- `@layer utilities`: small helper classes (prefixed / non-colliding)

If a new style is feature-local, prefer co-locating it with the component (utilities first).

---

## Email

`renderBrandedEmail` in `lib/shared/email-design.ts` is the one layout for every email except Shiny
Shokoto guests, who keep the design of their invitation.

- **Paper, not white.** One warm surface, the crest at the top, a slightly deeper strip at the foot.
- **Crest lettering for the headline, a plain sans for everything read.** Apple devices use their own
  Superclarendon, the crest's typeface. Besley stands in where web fonts load. Gmail on Android and
  Windows shows a bold serif.
- **Centred when short, left-aligned when structured.** Headings, lists and long copy start on one edge.
- **One brandy-coloured button** for the main thing to do. Everything else is a link or a quiet note.
- **The pixel kid stands on the footer strip**, in tickets and event emails only. Leave the kid out of
  sign-in, refunds and admin alerts. `pnpm media:email-mascots` redraws every scene. Animations play
  twice and then rest.
- **No background texture for Gmail.** Its dark mode recolours text but not pictures.
