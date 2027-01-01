# Tweet Browser: product notes

**For:** one owner, browsing X with two accounts on a Windows PC, plus their own exports and archives.

**Purpose:** the best way to browse: feeds, lists and profiles that can be sorted, filtered and saved from.

**Never in it:** posting, replying, quoting, retweeting, direct messages; bulk likes, follows or blocks.

## Decided with the owner (December 2026)

- **Connection:** X's own website, signed in inside the app, because the official API can't like or follow and charges per tweet. The owner accepted that X's rules forbid automating its website and that an account could be suspended. Use stays low: one click is one action, one page at a time, with pauses.
- **Saving** always asks where (Save as).
- **Saved files keep X's own names,** so the same file is never saved twice under two names.
- **Every feed and list remembers its own order and filters.**
- **Going back puts the tweet exactly where it was,** from the viewer, a popup, the side panel or another tab.
- **Archive tweets can't be liked or bookmarked,** and archive-only controls show only on the Archive page.
- **X's hidden pages draw to memory, never on screen.** One visible dot could round away at 125% scaling, and Windows then slowed X to 2 frames a second.
- **Every order keeps loading as you scroll,** not only X's own. Best of all time fetches up to 500 by itself, since X's search sends a few at a time with empty pages in between.
- **Media** uses X's own Photos and Videos tabs; Both uses X's search.
- **Add to lists** reads X's own Lists window out of sight and presses it; if that can't be read, X's page opens instead.
- **Long tweets as on X:** cut past 280 (X's counting: most non-Latin letters and emoji count 2, links 23) at a word, with Show more opening it in place. At most 4 pictures until then, the 4th marked +N. The open tweet itself is never cut.
- **Translation as on X:** tweets, quotes and bios not in English are shown in English, marked "Translated from … by Google", with Show original. X's own language tag decides; bios are checked by Google. Each text goes once: answers are kept in translations.json.
- **No generic errors:** each names the tweet or person, the reason, and can be tried again.

## Where it differs from STANDARDS.md and DESIGN.md

| Standard | Here | Why |
| --- | --- | --- |
| Obsidian look and shared Appearance screen | Its own themes, fonts and Appearance window | Built and liked before the standards |
| S opens Settings | S starts the slideshow | The owner's existing key |
| Videos start from the beginning | Videos carry on where they stopped | The owner asked for it |
| Data in %LOCALAPPDATA% | %APPDATA%\Tweet Browser | Where the existing settings, themes and cache already are |
| Settings screen with Storage and Reset, theme files, crash safe mode | Not yet | Planned |
