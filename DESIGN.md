# Design

How NOOR screens look and why. Every screen change follows this file. The aim is a calm, plain, trustworthy money app that does not look machine-generated.

## Principles

- Black and white carry the structure. Color is rare and always means something.
- The one accent color points only at money the person has left: money left over, money they can spend.
- Sentences come before numbers. Say what a number means in plain words, then show it.
- Never show $0 for data that is missing. Say what is missing and how to get it.
- Every number that can be stale says when it is from ("As of November 27").

## Tokens

Color
- ink `#000000` — text, primary buttons, current tab, the main chart series
- muted `#555555` — secondary text (passes AA on white and on surface)
- line `#E6E6E8` — the only divider and border color
- surface `#F4F4F5` — the only tinted background for blocks and controls
- accent `#2F6B4F` — money left over and money the person can spend. Charts and the numbers they label only; never buttons, links, tabs or headings
- accentSoft `#D3E4D9` — past or background bars of the same series
- danger `#D93A2B` — status dot for something broken; never body text
- dangerSoft `#FBEFED` — background of a broken-state row
- inverseSurface `#1E1E21`, inverseMuted `#C9C9CE`, inverseLine `#55555B` — inside the one black block
- chart1 `#000000`, chart2 `#77777E`, chart3 `#C9C9CE` — grey series; chart2 and chart3 are fills only, never text

Radius — two values only
- `12px` — blocks, buttons, the tab bar, segmented-control tracks, alert rows
- `6px` — bars, chips, small tiles, segmented-control thumbs, inputs
- Circles only for status dots and avatars

Elevation
- No shadows. Separate with one `line` border or the `surface` background, never both on the same element.

Type
- Display: Newsreader, regular or medium, upright only. Used for page titles (30px), lead sentences (24–28px) and block titles (20px). Nothing else.
- UI: Schibsted Grotesk for everything else — numbers, lists, labels, buttons, tabs. Body 15px, secondary 13–14px, small labels 12px, tab labels 11px.
- Numbers use the UI face's default figures, never tabular figures: its tabular set widens the comma and period to a digit's width. Amounts carry the `ui-amount` class, the one place their figures are set.
- Exception: the public pages `/landing` and `/waitlist` set large titles and statements in the UI face, above the sizes here. Newsreader appears there only inside the drawn app screens.
- Lead sentences stay one weight. Do not bold or color a word or number inside a sentence.

Spacing and touch
- Screen side padding 22px. Every tappable element is at least 44px tall.
- Primary and secondary choices for the same decision are the same size.

## Screen rules

- Bottom tabs: Dashboard, AI, Money, Plan. Settings opens from the top-right of Dashboard and Plan.
- Dashboard top: one status card, a dot and one line, large. When the status carries a savings-cushion line, pressing the line opens it. Only when money is short does the card add a single link to where the move can be made; it only goes somewhere and changes nothing.
- Every block on a screen keeps its frame and its title when it has no data. An empty block says, in one sentence inside it, what is missing and how to fill it. A block is left out only when it does not apply to the person (a block about sharing while they are on their own, say). The dashboard follows this first.
- Money: Accounts, Cash flow, Spend, Debt. Lists live in Money; the overall shape lives in Plan. The same table never appears on two screens; a preview of up to three rows that links to the full list is allowed.
- Plan: one page. One sentence, one small chart, plain-sentence indicators, one check-in button.
- AI: the person's messages sit in black bubbles; NOOR's replies are plain text without a bubble.
- AI: a message of the person's longer than six lines on screen shows its first six, with "Show more" at the foot of the bubble and "Show less" once open; it opens folded again after a reload. NOOR's replies are never folded.
- AI replies show the bold pairs the model writes, as written. This is the only exception to the rule against bold inside a sentence.
- Long words and web addresses wrap onto the next line; no screen scrolls sideways.
- A breakdown is listed only if its parts add up to the total it explains.

## Never

- Purple, violet or indigo as an accent; gradients anywhere
- Inter, Roboto, Arial, Space Grotesk, Geist or the system default as the visible typeface
- Radius above 16px on a block; pill shapes on anything but status dots and avatars
- Soft grey drop shadows; a border and a shadow on the same element
- A row of three big numbers with small labels under them
- Small all-caps or eyebrow labels above headings
- Joining details with middle dots ("Groceries · Nov 29 · Chase"). Use commas or a second line
- A full sentence blown up past 30px to fill the screen
- Words that promise safety or certainty ("safe", "guaranteed", "never")
- Information that only appears on hover
- Wide tables that scroll sideways on a phone

## Review checklist (every screen PR)

1. Is any color used other than ink, muted, line, surface, danger and the accent? Is the accent on anything but money left over or money to spend?
2. Are there radius values other than 12px and 6px (dots and avatars aside)?
3. Is there any shadow?
4. Is any text set in a typeface other than the two above, or is the display face used outside titles and lead sentences?
5. Is a word or number bolded or colored inside a sentence (bold in an AI reply excepted)?
6. Does any item from "Never" appear?
7. Does missing data show as $0 anywhere? Does stale data say when it is from?
8. Are all tap targets at least 44px, and are paired choices the same size?
