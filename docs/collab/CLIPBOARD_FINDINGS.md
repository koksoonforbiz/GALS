# Clipboard findings (paste sources, Prompt 8)

Goal: when a student pastes text into a shared document, can the page tell where the text was copied from? Do not assume it can. This file records what browsers actually hand to a web page on paste, and how paste sources work given that.

## The test page

`docs/collab/clipboard-spike.html` is a standalone page (no network code, never deployed). Open it directly in a browser (File > Open, or drag it into a tab), copy something from another site, click the box and paste. It lists every clipboard type the page receives (`text/plain`, `text/html`, `Files`, anything else) with its content, and highlights any possible source hint: a `SourceURL:` header, a "saved from url" comment, a canonical or `og:url` tag, absolute links and absolute image addresses. "Copy this result as text" puts the report on the clipboard for the table below.

## Automated data point (2026-12-03)

Headless Chromium 145 on Windows 11 (Playwright), real Ctrl+C and Ctrl+V:

| Copied from | Types the page received | Source address? | What the HTML contained |
|---|---|---|---|
| A page served from `https://news.example.org/article-1` (with a canonical tag in its head), a paragraph with one absolute and one relative link | `text/plain`, `text/html` | **No**: no `SourceURL`, no canonical tag (the head is not copied) | Both links as **absolute** addresses: Chromium resolved the relative link against the page (`https://news.example.org/wiki/City-state`) |
| The same page opened as a local file | `text/plain`, `text/html` | No | The relative link stayed relative: Chromium resolves links only for pages served from the web |

What this means: Chromium does not expose the page address, but links inside the copied text carry the site's domain. Pages whose copied text contains no links (most news paragraphs, PDFs, AI chat answers) give no hint at all. Windows' own clipboard HTML format includes a `SourceURL:` header, but browsers strip it before the page sees the data (to be confirmed per browser below).

## Manual checklist (to be filled in by a person)

For each browser and system, copy a paragraph from each source, paste into the test page, and record: the types listed, whether the summary found a hint, and what it was.

| Source | Chrome Win | Edge Win | Firefox Win | Chrome Mac | Safari Mac | Firefox Mac |
|---|---|---|---|---|---|---|
| News site paragraph without links (for example straitstimes.com) | | | | | | |
| News paragraph with a link | | | | | | |
| Wikipedia paragraph with links | | | | | | |
| PDF opened in the browser | | | | | | |
| ChatGPT answer | | | | | | |
| Google Docs text | | | | | | |
| Text from another GALS document (should show the GALS marker) | | | | | | |
| Text from the GALS group chat (should show the GALS marker) | | | | | | |

Record the browser version from the top of the test page. Expected from the automated run: domains only from links, no page address, nothing from PDFs or AI chats.

## How paste sources use this

Worked out on the server for every paste of 20+ characters, in this order (`collab-paste.service.ts`):

1. **My AI assistant**: the text matches one of the student's own AI replies (Prompt 7 matching). Certain.
2. **Browser extension** (optional, Prompt 14): the extension reports the page address when the student copies; the paste matches it by a hash of the normalised text. This is the only way to get the real page address in most cases.
3. **GALS marker**: copies from a GALS document or the group chat carry a marker (a custom clipboard type plus an HTML comment). Certain, so it is checked before the HTML guesses.
4. **HTML hints**: `SourceURL` header (0.9, in case a browser passes it), canonical or `og:url` (0.8), most links pointing to one site (0.5), a single link (0.4), image host (0.3). Shown as "Pasted from domain (likely)" below 0.6.
5. **Group chat text**: the paste matches a recent chat message (0.7).
6. **Source unknown**: the chip offers an optional "Add source" (web address, AI tool outside GALS, my notes, textbook, other). The paste is never blocked.
