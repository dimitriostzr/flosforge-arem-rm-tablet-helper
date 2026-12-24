<p align="center">
  <img src="resources/icon.png" width="96" alt="FlosForge ArEm Buddy logo" />
</p>

<h1 align="center">FlosForge ArEm Buddy</h1>

<p align="center">
  A free, open-source desktop companion for your reMarkable tablet, for macOS, Windows and Linux, from FlosForge.<br/>
  Browse, read, search, download and upload your notes over USB. No account. No cloud. No telemetry.
</p>

<p align="center">
  <a href="https://github.com/dimitriostzr/flosforge-arem-rm-tablet-helper/releases/latest"><b>Download the latest release</b></a> for macOS, Windows and Linux
  · <a href="#build-it-yourself">or build it yourself</a>
</p>

> **A note on this project:** I built FlosForge ArEm Buddy for my own reMarkable and decided to share it openly under
> the MIT License. It's a personal project, provided as-is. You're welcome to [download it](#get-it), use it, and
> [fork it](#fork-it) to change or extend it however you like. The repository doesn't take issues or pull
> requests, so forking is the way to change it.

<p align="center">
  <img src="docs/screenshots/library.png" width="49%" alt="FlosForge ArEm Buddy in light mode: the library with thumbnails" />
  <img src="docs/screenshots/search-dark.png" width="49%" alt="FlosForge ArEm Buddy in dark mode: searching notes" />
</p>

## What's new in 1.1.0

- **Tags:** the tags you put on notebooks and pages on the tablet, now in the app. Browse them, filter and search by
  them, and jump straight to a tagged page. They come with the `.rmdoc` backups, so turn those on.
- **Side panel** in the reader, with the open note's tags, related notes and details, and a **grid of all pages**.
- **Zoom your way:** fit page, fit width or a set size, and the zoom notes open at.
- **Annotate PDFs:** pen, highlighter, shapes, text boxes and comments, saved into a copy that's uploaded next to
  the original on the tablet (or waits until you connect it).
- **Private if you want it:** encrypt the notes folder with a password, and lock the app with a passcode or Touch ID.
- **Keep in sync while connected:** new and changed notes download by themselves while the tablet is plugged in.
- **29 colour themes** in light and dark, and **dark pages** for notebooks in dark mode.
- **A new sidebar:** find a folder as you type, a folder explorer or a tree (with tree lines), comfortable or
  compact rows, and a fold button for a thin strip of icons.
- **Your view, your way:** thumbnail sizes, a compact list, group by folder, month or type, three ways to show
  subfolders, and pages of 50, 100 or 200 notes.
- **Settings** in tabs, with Appearance split into General and Themes.
- **`.rmdoc` backups where you want them:** next to the PDFs, in a `_backups` folder, or in a folder of your own.
- The window opens where you left it, at the same size.
- Notes deleted on the tablet now leave the list without pressing Reload.

See the [1.1.0 release notes](https://github.com/dimitriostzr/flosforge-arem-rm-tablet-helper/releases/tag/v1.1.0) for everything.

## Why

Getting notes off a reMarkable usually means going through a reMarkable account and its cloud, or through the
tablet's bare USB web page, one file at a time. FlosForge ArEm Buddy talks to that same USB web interface and adds
what I was missing:

- **Local:** it talks only to your tablet, over the USB cable. Your notes go from the tablet to a folder on your
  computer: `reMarkable_PDFs` in Google Drive's My Drive if you have Google Drive for desktop, so they're backed up,
  otherwise in Documents. You can pick any folder in Settings.
- **No account:** no sign-up, no login, no reMarkable cloud. On the tablet, turn on **Settings → Storage → USB web
  interface** and plug it in.
- **No telemetry:** no analytics, tracking or phoning home. The only network traffic is to the tablet.
- **Nothing in the background:** it checks for the tablet only while its window is open, and downloads only when you
  ask (or, if you turn them on, once when the tablet connects, or every few minutes while it stays connected).
  Closing the window quits it.
- **Private if you want it:** the notes folder can be encrypted with a password only you know, and the app can lock
  itself behind a passcode or Touch ID.
- **No subscriptions:** free and open source under the MIT License, with nothing to pay and no paid tier.

FlosForge ArEm Buddy is an independent project, not affiliated with, endorsed by or sponsored by reMarkable AS.

## Features

- **Library:** every note on the tablet as a grid (small, medium or large cards), a list or a compact list, with
  thumbnails, a folder tree, favorites (the ones you starred on the tablet) and recently modified. Filter by type,
  favorite and date; sort by date, name or folder; group by folder, month or type. A folder's subfolders show as
  tiles above its notes, mixed in first among them, or as a section each with all their notes.
- **Annotate PDFs:** pen, highlighter, eraser, text boxes, lines, arrows, rectangles, ellipses and comments, with
  undo. **Save** writes them into a new PDF and uploads it next to the original on the tablet (and, if you like,
  keeps a copy on this computer). Saved while the tablet is unplugged, it uploads when you connect it.
- **Offline:** with no tablet connected, the notes you've downloaded are still there to browse, search and read,
  from the save-to folder (folders, favorites and types as the tablet had them when you downloaded). Notes you've
  since deleted on the tablet are left out of that list; their PDFs stay in the folder.
- **Up to date:** the list is read from the tablet again whenever it (re)connects or wakes, and when you come back
  to the app window, so notes deleted, added or renamed on the tablet show up without pressing **Reload**.
- **Search:** note and folder names, and the text inside notes you've downloaded or opened (typed text, imported
  PDFs and EPUBs, and handwriting you converted on the tablet). Ignores case and accents, and shows the matching line.
- **Tags:** the tags you put on notebooks and pages on the tablet, on the notes and next to the pages. Browse them
  all, filter by one or several, search them, and open a note right at the tagged page. They come from the `.rmdoc`
  backups, so those have to be on. They're for finding things: the app never changes them. You can turn tags off.
- **Side panel:** next to an open note, its tags, the notes related to it, and its details, as wide as you like.
- **Reader:** pages drawn in the app's theme, with page thumbnails, zoom (or pinch on a trackpad), **Print**, **Open in PDF app**,
  **Export as PNG** and, for PDFs, **Annotate**.
- **Download:** notes, folders, a filtered view or the whole tablet as PDFs, in the same folders as on the tablet.
  Unchanged notebooks are skipped, and identical files are left untouched so Drive doesn't upload them again.
  - **.rmdoc backups:** each notebook in reMarkable's own format too, which you can upload back, pen strokes and all.
    Keep them next to the PDFs, in a `_backups` folder, or in any folder you choose.
  - **Older versions:** a notebook's previous copy moves to a dated `_versions` folder instead of being replaced.
  - **When the tablet connects:** download everything once, automatically.
- **Upload:** PDFs, EPUBs and `.rmdoc` files, with a button or by dragging them onto the window, a folder tile or a
  folder in the sidebar.
- **Combine into PDF:** join several notes into one PDF, in the order shown.
- **Several tablets:** save their addresses by name and switch between them.
- **Troubleshooting:** clear connection states with the likely fix, and the tablet's own log saved to a file.
- **Themes:** System, Light or Dark, and 29 colour themes in Settings, each shown in light and dark side by side.
- **Dark pages:** in dark mode, notebooks are shown on dark paper with light ink in the theme's colours; coloured ink keeps its colour.
- **Mac icon in light and dark:** on macOS 26 and later the app icon follows your icon style: light, dark, tinted or clear.

## Get it

### Download

Ready-made apps are on the **[Releases page](https://github.com/dimitriostzr/flosforge-arem-rm-tablet-helper/releases/latest)**:

| System | File |
|---|---|
| macOS, Apple silicon | `FlosForge-ArEm-Buddy-macOS-<version>-arm64.dmg` |
| macOS, Intel | `FlosForge-ArEm-Buddy-macOS-<version>-x64.dmg` |
| Windows (installer) | `FlosForge-ArEm-Buddy-Windows-<version>-x64-setup.exe` (or `arm64` for Windows on ARM) |
| Windows (no install) | `FlosForge-ArEm-Buddy-Windows-<version>-x64-portable.exe` (or `arm64`) |
| Linux, x86-64 | `FlosForge-ArEm-Buddy-Linux-<version>-x86_64.AppImage` |
| Linux, ARM64 | `FlosForge-ArEm-Buddy-Linux-<version>-arm64.AppImage` |

The apps aren't signed with a paid Apple or Microsoft certificate, so your system warns you the first time:

- **macOS:** drag the app to Applications and open it once, then go to **System Settings → Privacy & Security** and
  click **Open Anyway**. When macOS asks whether the app may find devices on your local network, allow it: the
  tablet's USB connection counts as one.
- **Windows:** run the setup (or the portable `.exe`, which runs without installing). SmartScreen warns about an
  unknown publisher: click **More info**, then **Run anyway**.
- **Linux:** make the AppImage executable (`chmod +x FlosForge-ArEm-Buddy-*.AppImage`) and run it. Without FUSE,
  start it with `--appimage-extract-and-run`; if it closes straight away with a message about the sandbox, add
  `--no-sandbox`.

### Build it yourself

You need [Node.js](https://nodejs.org) 22.13 or later and git.

```bash
git clone https://github.com/dimitriostzr/flosforge-arem-rm-tablet-helper.git
cd flosforge-arem-rm-tablet-helper
npm install
npm start              # run it straight away, or package it:
npm run dist           # this computer's system: .dmg on a Mac, installers on Windows, AppImages on Linux
npm run dist:linux     # Linux AppImages (x86-64 and ARM64), from any system
npm run dist:win       # Windows installers and portable .exe (x64 and ARM64), on Windows or macOS
```

The apps end up in `dist/`. More in [Development](#development).

## Using it

- **Sidebar:** Library (All notes, Favorites, Recently modified), then your folders with note
  counts, either as a **tree** that opens in place (with optional tree lines), or as an
  **explorer** that shows one folder's subfolders at a time: click a folder to open it and see
  its subfolders (an arrow marks those with more inside), and the Up row goes back. Choose in
  Settings → Appearance → General. Next to the Folders label is a spacing switch (comfortable
  or compact rows, remembered), and above the folders a **Find a folder** box, which searches
  every folder and subfolder as you type: in the tree each match shows under its parents, in
  the explorer as a list with where each one is. Enter opens the first, Esc clears. A row with **Settings**, **Lock** (when the app lock is on), **About**
  and the fold button, and a card for the tablet: its name, whether it's connected, how many
  notes it has (or a progress bar while downloading), **Reload**, and the notes folder, which
  opens in Finder / Explorer. The fold button (or ⌘\ / Ctrl+\) folds the sidebar into a thin
  strip of icons, with names in tooltips; the folder tree comes back when you unfold it. The
  app remembers which way you left it.
- **Main area:** a grid or list of notes under two lines: the title line (breadcrumb, title,
  note count and the buttons) and the search and filter line. A long breadcrumb folds its
  middle into **…**, and narrower windows show Upload, Select all and the filter chips as
  icons (their names are in the tooltips). The three layout buttons switch between **Grid**, **List** and **Compact** (one
  tight line per note, no pictures). The **View** button next to them (the sliders) sets:
  - **Thumbnail size:** Small, Medium or Large cards in the grid.
  - **Group by:** None, **Folder**, **Month** (when a note was last changed; newest first,
    unless sorted oldest first) or **Type**, with a heading over each group.
  - **Subfolders**, in a folder and in All notes: **Tiles above** (a strip of folder tiles over
    the notes), **Mixed in** (the subfolders first, as cards or rows among the notes, then the
    notes directly in the folder) or **Sections** (every note below the folder, in a section per
    subfolder; click a section's name to open it).
  - **Per page:** All in one long page, or 50, 100 or 200 notes at a time with **Previous** and
    **Next** below them. A different view, search, filter or sort starts at page 1; Select all
    still takes every page.

  These last until the app quits; **Make Default** keeps them, and **Settings → Appearance →
  General** has the defaults, plus where the library opens: All notes, Favorites, Recently
  modified, or the last place you had open. Search (⌘F / Ctrl F) matches note and folder names, tags, and the text inside notes
  that have a PDF on this computer (downloaded or opened), ignoring case and accents. A note
  found by its text shows the matching line. Handwriting has no text unless it was converted on
  the tablet; typed text, imported PDFs and EPUBs do.
  Filters cover type (chips with counts), favorites, modified date and include subfolders;
  from inside a folder, a search can be limited to that folder.
- **Tags:** **Tags** in the sidebar lists every tag with how many notes have it; pick one or more to see
  the notes that have them all, with buttons for the tagged pages. The **Tags** filter does the same in any
  view, as does clicking a tag on a note, and **Clear filter** shows them all again. Filled tags are on the whole note, outlined ones on some of its
  pages. In the search box, `#word` looks in tags only. In the reader, the page sidebar and grid show each
  page's tags. Tags are added and removed on the tablet only.
- **Side panel:** the button at the right of the reader's toolbar, or I, shows and hides it. **Tags** has the
  note's tags, the current page's, and the pages of each one; **Related** the notes that share the most tags
  with it, rare ones first; **Details** its folder, dates and saved files. Drag its edge to resize it, or
  double-click the edge for the standard width. The app remembers all of that. In a narrow window it opens
  over the pages, only when you ask for it. With tags off, it has the details only.
- **Reading:** double-click a note (or press Enter) to open it in the reader, which draws the
  pages itself with pdf.js so it follows the app's theme. It has a page counter, zoom
  (⌘+ / ⌘−, ⌘0 fit page, ⌘1 100%, ⌘2 fit width; click the zoom level for a menu), **Download** (saves the note like any other download),
  **Print** (⌘P / Ctrl P: the system print dialog, one page per sheet) and **Open in PDF app**.
  A copy from an earlier download is used when it's current; otherwise the tablet exports it,
  and the PDF is cached until the note changes. Notes with more than
  one page get a strip of page thumbnails on the left (the sidebar button hides it), or a grid of
  all pages (the grid button, or G): click
  one to jump there; ← / → go to the previous / next page. **Export as PNG** (the picture
  button) saves every page as `Note - page 01.png` into a folder you pick. Clicking anything
  in the sidebar, or Esc, closes the reader.
- **Annotating** (PDFs, the **Annotate** button in the reader): a toolbar with **Pen**,
  **Highlighter**, **Eraser** (removes each mark it touches), **Text box**, **Line**, **Arrow**,
  **Rectangle**, **Ellipse** and **Comment**, each with its own colours and sizes, and undo /
  redo (⌘Z / ⇧⌘Z). Shift keeps lines at 45° and makes squares and circles; the letters
  V P H E T L A R O C pick the tools, Esc goes back to scrolling. While annotating, pages are
  shown white, as the PDF will be.
  - **Save…** writes the annotations into a copy of the PDF: ink, highlights, shapes and text
    become part of the pages, so the tablet and every PDF app show them. Comments become
    PDF comments (sticky notes), which PDF apps show and open; the tablet may not show them.
    Text uses Helvetica where it has the characters, so it stays searchable; other scripts
    (Greek, Cyrillic, CJK, emoji) go in as a sharp picture of the text.
  - The copy is uploaded into the original's folder, named `Name (annotated)` unless you
    change it, and/or saved on this computer where you choose. **The original stays on the
    tablet**: the USB web interface can add documents but not replace or delete them, so
    delete the original on the tablet if you don't need it.
  - **Not connected, or busy?** The upload waits and goes up by itself as soon as the tablet
    is connected and free; the toolbar says so. It's kept until then only while the app is
    open (quitting asks first), so tick "Also keep a copy" if you might quit before.
  - **Saved only on this computer, or the upload failed?** The upload button (the arrow) in
    the toolbar sends that same copy to the tablet.
  - Leaving with unsaved annotations asks first. Printing and PNG export use the original.
- **Uploading:** **Upload** in the header, or drag files onto the window, puts PDFs, EPUBs
  and `.rmdoc` files on the tablet, in the folder you're viewing (or the top level). Drop them
  on a folder tile, a folder in the sidebar, or **All notes** (the top level) to put them
  there instead. Uploading a `.rmdoc` backup restores that notebook, pen strokes and all. Folders
  can't be created from here: the tablet's USB web interface has no way to make one, so make
  them on the tablet.
- **Selecting:** the **One | Many** switch in the header. One (the default) works like
  Finder: a click selects one note, ⌘/Ctrl-click adds, Shift-click selects a range, a click on
  empty space clears. Many: every click adds. Checkboxes always add. Double-click a folder in
  the sidebar to open or close its subfolders.
- **About:** who makes the app, its license, the software it's built with (with their
  licenses), privacy, and the trademark notice. A short welcome dialog says the essentials on
  first launch.
- **Downloading:** select notes (click, shift-click for a range, ⌘A for everything shown) and
  use the selection bar, or use the header button. It reads **Download All** for the whole
  tablet, **Download Folder** inside a folder, or **Download *n* Shown** for a filtered view.
  Folders are mirrored under the save-to folder, e.g. `Work - Projects/2026/Sketches.pdf`.
  Progress and the result appear at the bottom only while relevant.
- **Combine into PDF** (selection bar, two or more notes): joins the selected notes into one
  PDF, in the order shown, saved where you choose. Notes without a current PDF here are
  exported from the tablet first.
- **Stop** finishes the notebook that's downloading, then stops. Interrupting the tablet
  mid-export can leave it unresponsive for minutes. That's also why closing the window
  during a download asks first.
- **Settings** (⌘, / Ctrl ,): four tabs, **Tablet** (address, saved tablets), **Downloads**,
  **Privacy** (encryption, app lock) and **Appearance**, using the whole window; it opens on the
  tab you used last. Appearance has two pages: **General** (the window, the sidebar's folders as a tree or
  an explorer, tree lines, folder spacing, the notes list's defaults, see above, and the zoom notes open at) and
  **Themes** (light or dark, pages in dark mode, and the colour themes).
  - **Remember size and position** (on by default, under Appearance → General): the window opens
    where you left it, at the same size, maximized or in full screen if it was. If the screen it
    was on isn't connected, it opens in the middle of the main one.
  - **Zoom** (Appearance → General → Reading): **Fit page** (the default), **Fit width**,
    **Set size** (50% to 300%), or **Last used**, the zoom you had last, in any note. The reader's
    zoom menu has **Make Default** for the zoom you're looking at.
  - **Show tags** (on by default, under Appearance → General → Tags): off, tags aren't shown, searched
    or read at all.
  - **Pages** (same card as Zoom): notes open with their pages in a **Sidebar** (the default), as a **Grid**
    of them all, or **Hidden**.
  - **Side panel** (same card, on by default): notes open with their tags, related notes and details on the right.
  - **Tablet address** (default `http://10.11.99.1`, with Test and Reset to default).
    **Saved tablets** keeps addresses under a name (up to 20); **Use** switches to one, and
    the sidebar shows its name. **Save Log…** saves the tablet's own log (`/log.txt`) with
    the app version and address on top, for troubleshooting.
  - **Downloads:** the notes folder (where everything is saved, the "save-to folder" below) and five switches:
    - **Skip notebooks that haven't changed** (on by default).
    - **Also save .rmdoc backups** (off): each notebook in reMarkable's own format too
      (`Work/Sketches.rmdoc`), with its tags, re-fetched only when the notebook changes. On
      firmware without `/rmdoc`, PDFs are still saved and the result says so.
      **Keep the backups** sets where they go: next to the PDFs (the default), in `_backups/`
      in the save-to folder, or in another folder you choose, always in the same folders as on
      the tablet. Changing it moves the backups you already have, without the tablet. If the
      folder you chose isn't there (an unplugged drive, say), PDFs are still saved and the result
      says so. With encryption on, backups in another folder are encrypted too.
    - **Keep older versions** (off): when a notebook changed, its previous PDF (and
      `.rmdoc`) moves to `_versions/` in the save-to folder, under the same folders and dated
      by when it was last edited, e.g. `_versions/Work/Sketches (2026-10-01 09.30).pdf`.
      Backups kept in a folder outside the save-to folder have their own `_versions/` there.
      Content that didn't change is never versioned.
    - **Download everything when the tablet connects** (off): once per connection, when the
      tablet is plugged in or the app starts with it connected, while the window is open.
    - **Keep in sync while connected** (off): while the tablet stays plugged in and the window
      is open, the app checks the tablet every 1 to 60 minutes (5 by default, plus once a few
      seconds after it connects) and downloads only notes that are new or changed since the
      last download. It runs quietly: nothing shows unless something was downloaded or
      failed, and it steps aside the moment you open, download or upload something.
      Each export is rendered on the tablet, so unchanged notes are never re-exported.
  - **Encryption** (off): encrypts every file in the save-to folder with AES-256-GCM, using a
    key derived from a password you choose (at least 8 characters, scrypt). When you turn it
    on you choose whether file names are hidden too (the folder then holds only files like
    `3f9a…c1.arem`) or kept readable (`Work/Sketches.pdf.arem`). The app's own caches
    (reader copies, thumbnails, search text, tags) are encrypted with the same key.
    - **There is no recovery.** Nothing stores the password; if you forget it, the notes in
      that folder can't be opened by anyone, including you. The tablet still has its copies.
    - At start the app asks for the password before showing your notes, unless you tick
      **Remember on this computer**, which keeps the key in the system keychain (macOS
      Keychain, Windows DPAPI, the Linux secret service).
    - **Change Password…** re-wraps the key, so nothing has to be re-encrypted. **Turn Off…**
      asks for the password and decrypts the folder back to ordinary PDFs. Encrypting and
      decrypting can be interrupted (even by quitting) and pick up where they stopped.
    - **Open in Default App** and combining PDFs write a decrypted copy to a temporary
      folder (deleted when the app quits) or to a place you choose.
    - Choosing a new, empty save-to folder carries encryption over to it.
  - **App lock** (off): a passcode of at least 4 characters, separate from the encryption
    password, plus **Touch ID** on Macs that have it. The app locks when it starts, after
    1 to 60 minutes of no keyboard or mouse use (or never), when the computer sleeps or the
    screen locks (on by default), and with **Lock Now** or ⌘L / Ctrl L. While locked the window
    shows only the lock screen, and the app refuses every request for notes. After 5 wrong
    tries it makes you wait, from 30 seconds up to 15 minutes. **Forgot passcode?** accepts
    the encryption password instead, if the folder is encrypted; otherwise delete the
    `lock` entry in `config.json` in the app's data folder. Windows Hello isn't available to
    Electron apps, so Windows and Linux use the passcode. The lock is a privacy screen for
    the window; for notes at rest, use encryption.
- **Appearance → Themes:** the mode (System / Light / Dark), pages in dark mode, and 29 colour themes,
  each drawn as a miniature of the app in light and in dark, side by side, under four headings:
  - **Everyday:** Ink (default), Paper, Glacier, Graphite, High Contrast, Sky
  - **Soft:** Harbour, Espresso, Lavender, Sakura, Matcha, Honey, Mint, Dusk, Observatory
  - **Retro:** Phosphor, Amber CRT, Mainframe, Typewriter, Blueprint, Chalkboard, Punch Card, Nixie
  - **Neon:** Sprawl, Neon Rain, Synthwave, Ember, Highlighter, Ultraviolet

  Click a theme, or move through them with the arrow keys. **Pages in dark mode** decides which
  notes are drawn on dark paper while the app is dark: **Notebooks** (default; PDFs and EPUBs
  may hold photos, so they stay white), **All notes**, or **Off**. Dark pages use the theme's
  background for the paper and its text colour for the ink, and turn the hue so red ink stays
  red. The reader's moon button flips it for the note that's open. Only the screen changes:
  printing, PNG export and the PDF files keep their colours. The original nine themes are
  shared with FlosForge Radar (`src/themes.json`). `npm test` checks every palette for WCAG
  contrast: body text at 7:1 on the page, cards, panels and the sidebar.
  Themes are named after a mood or an object, never after a film, game, book or product.

The USB web interface doesn't list tags, but a notebook's `.rmdoc` has them, so the app reads them
from the backups it saved (`src/tags.js`). A tag you add on the tablet shows up after the note is
downloaded again. Tags are read-only here: nothing over USB can change them on the tablet.

The USB web interface doesn't provide page counts either. Cards show the tablet's own
thumbnail where the firmware has `/thumbnail/{ID}`, until a PDF of the note is on this computer;
then page 1 is drawn from it, with the page count. Without either, cards show the page that was
last open on the tablet.

## How it talks to the tablet

| Request | Used for |
| --- | --- |
| `GET /documents/` | top-level folders and notebooks |
| `GET /documents/{folderID}` | a folder's contents (what the tablet's own web UI uses) |
| `GET /download/{ID}/pdf` | the notebook rendered as PDF; falls back to `/download/{ID}/placeholder` on firmware without it |
| `GET /download/{ID}/rmdoc` | the notebook in reMarkable's format, for **.rmdoc backups** |
| `GET /thumbnail/{ID}` | a note's thumbnail; after three notes without one, the app stops asking that tablet |
| `GET /log.txt` | the tablet's log, for **Save Log…** |
| `POST /upload` | uploads, into the folder listed just before |

Two quirks of the tablet's web server (seen on a Paper Pro) are worked around:

- A request on its own can sit for ~10 s and get `408 request timeout`; while another
  connection to the tablet is open it's answered at once. The client holds one idle
  "wake" connection open while a request is in flight.
- Downloads come with both `Content-Length` and `Transfer-Encoding: chunked`, which is
  invalid HTTP and rejected by `fetch()`. Downloads use Node's lenient HTTP parser, which
  follows the chunked framing like browsers and curl do.

How downloads are saved:

- PDFs stream into a hidden temp file next to their destination and are renamed into place,
  so a half-written PDF is never left behind.
- Names are sanitized (`/ \ : * ? " < > |` and control characters → `-`). Duplicate names in
  one folder get a short ID suffix, e.g. `Meeting notes (a1b2c3d4).pdf`. A download never
  replaces a file it didn't make: not another notebook's, and not one of yours that happens to
  have the same name (the notebook gets the ID suffix instead). Names Windows reserves (`CON`,
  `NUL`, `COM1`…) get a dash, and a tablet folder called `_versions` is saved as
  `_versions (tablet)`.
- `.remarkable-sync.json` in the save-to folder records what was downloaded, by the tablet's
  notebook ID: name, folders, modified date, size and SHA-256 (the offline library is read
  from it). When a download turns out byte-identical to the existing file, that file is left
  untouched, so Google Drive doesn't re-upload it. Renamed or moved notebooks replace
  their old file (with **Keep older versions** on, an old file with other content goes to
  `_versions/`). Notebooks deleted on the tablet are kept locally.

## Connection states

| Shown as | Meaning |
| --- | --- |
| Not connected | Nothing at the address: cable, USB web interface setting, or address. The notes you've downloaded can still be browsed and read |
| Not responding | Something accepts connections but doesn't answer, or answers HTTP 408. Seen while the tablet is asleep or still exporting a PDF. Wake it; if it persists, toggle USB web interface off and on, or replug |
| Connected | Browsing and downloading available |

A failed notebook (HTTP error, not a PDF, stalls > 60 s while the tablet is still up, or on
Windows its PDF is open in another app) is listed in the result and the rest continue. If the tablet goes away mid-run, or the save-to folder
isn't writable, the run stops with a clear message, and PDFs already saved stay.

## If something doesn't work

Can't connect at all? [Connection states](#connection-states) covers the usual causes. It's a personal project
without a support channel, so the code is yours to [fork](#fork-it) and fix in your own copy.

## Your data

- **Your notes:** PDFs (and `.rmdoc` backups, unless you chose another folder for them, and `_versions/`) go to the save-to folder, mirroring the tablet's
  folders. It's set by the first download and can be changed in Settings. `.remarkable-sync.json` there records what was downloaded, so a later download
  only fetches what changed. With encryption on, every file there ends in `.arem` (the record becomes
  `.remarkable-sync.arem`), and `.arem-vault.json` holds the password check and the wrapped key, but never the
  password or the key itself.
- **The app's own files:** settings, the reader's PDF cache, thumbnails, the search text and tags live in the app's data
  folder: `~/Library/Application Support/FlosForge ArEm Buddy` on macOS, `%APPDATA%\FlosForge ArEm Buddy` on
  Windows and `~/.config/FlosForge ArEm Buddy` on Linux. Deleting that folder resets the app; your downloaded notes
  stay.
- **The tablet:** the app only reads from it, except when you upload. It can't delete, rename or move anything
  there (the USB web interface has no way to), so Settings shows deleting as unavailable.

## More screenshots

| | |
| --- | --- |
| ![Library with thumbnails and page counts](docs/screenshots/library.png) | ![Reader with the page strip](docs/screenshots/reader.png) |
| ![A folder in list view, two notes selected](docs/screenshots/folder-list.png) | ![Search, in the dark Sprawl theme](docs/screenshots/search-dark.png) |
| ![Annotating a PDF: highlights, shapes and a pen stroke](docs/screenshots/annotate.png) | ![Find a folder, in the tree with tree lines](docs/screenshots/folder-search.png) |
| ![The Tags view: notes and pages tagged To do](docs/screenshots/tags.png) | ![Favorites in the Phosphor theme](docs/screenshots/favorites-phosphor.png) |
| ![The folder explorer: Up, the open folder and its subfolders](docs/screenshots/explorer.png) | ![Settings: Appearance → General](docs/screenshots/settings-general.png) |
| ![Settings: Appearance → Themes](docs/screenshots/settings-themes.png) | ![About](docs/screenshots/about.png) |
| ![The reader's side panel: notes related by their tags](docs/screenshots/reader-related.png) | ![All pages of a note as a grid, with their tags](docs/screenshots/reader-grid.png) |
| ![Settings: Downloads, with where backups are kept](docs/screenshots/settings-downloads.png) | ![The welcome dialog on first launch](docs/screenshots/welcome.png) |

The notes in these screenshots are made up. `npm run screenshots` retakes them: it runs the
real app against the mock tablet with a fake library (`scripts/screenshots.js`).

## Development

### Run from source

```sh
npm install
npm start
npm test            # sync-engine tests against a mock tablet (no Electron needed)
```

Without a tablet:

```sh
npm run mock-tablet   # terminal 1: fake tablet on http://127.0.0.1:8099
npm run start:mock    # terminal 2: app pointed at it (RM_HOST, this session only)
```

On macOS, `npm start` first renames the development copy of Electron (in `node_modules`) to
"FlosForge ArEm Buddy" and re-signs it ad hoc, so the menu bar and the Dock show the app's name
(`scripts/dev-mac-name.mjs`). Release builds are named by electron-builder.

### Release builds

```sh
npm run dist          # installers for this OS in dist/ (Mac: a .dmg each for Apple silicon and Intel)
npm run pack          # just the unpacked app, quicker
npm run dist:linux    # Linux AppImages (x86-64 and ARM64), from any OS
npm run dist:win      # Windows installers and portable .exe (x64 and ARM64), on Windows or macOS
```

The Windows packages build on Windows or macOS.

Without an Apple Developer ID certificate the Mac app is signed ad hoc. That runs on the Mac
that built it. Copied to another Mac, it's blocked by Gatekeeper until the user clicks
**Open Anyway** in System Settings → Privacy & Security. To sign and notarize, set
`CSC_LINK`/`CSC_NAME` (and Apple notarization credentials) before `npm run dist`.

The app icon follows the FlosForge brand style (dark plate, teal outline, glowing accent, edge
to edge). It's drawn in `scripts/make-icons.mjs`; `npm run icons` rasterizes it with Electron
(nothing else to install) and writes `resources/icon.svg`, `icon.png`, `icon.ico`, `icon.icns`
and the Icon Composer icon `resources/icon.icon`. That one has a light and a dark appearance: a
light paper plate with deeper teal ink, and the brand's dark plate. macOS 26+ picks one by the
icon style in System Settings → Appearance, and makes the tinted and clear styles from them. macOS 26 and later show `.icns`-only apps shrunk onto a
grey tile, so on a Mac with **Xcode 26 or later** `npm run dist` builds with `icon.icon`
instead (it says which it used); without Xcode you get the classic icon.

Every Electron app starts from the same executable, and macOS Local Network privacy tells apps
apart by their executables' UUIDs, so it can't tell them apart. It then never asks and blocks
the app with `EHOSTUNREACH`. The build gives this app's executables UUIDs of their own
(`scripts/after-pack.cjs`, before signing), and `npm start` does the same to the
development Electron.app.

> **Install on the machine that runs the app.** `node_modules/electron` holds a binary for one
> OS. If the folder is shared between a Mac and a Linux VM, run `npm install` on the side you
> start it from (`spawn ENOEXEC` means it was installed for the other OS).
>
> **macOS: "Not connected" although the tablet works in a browser?** macOS asks before an app
> may talk to devices on local networks, and the tablet's USB connection counts as one. Allow
> FlosForge ArEm Buddy when asked, or later in
> **System Settings → Privacy & Security → Local Network**. If it's never asked, the build
> is older than the per-app UUIDs above: rebuild.
>
> If `npm start` prints "Electron APIs unavailable", your terminal exports
> `ELECTRON_RUN_AS_NODE=1` (some IDE terminals do). Run `unset ELECTRON_RUN_AS_NODE` first.

### Project layout

```
main.js              Electron main: window, connection checks, downloads, reader, IPC
src/remarkable.js    HTTP client for the USB web interface (native fetch + timeouts)
src/sync.js          Download engine (plain Node, unit-tested)
src/sanitize.js      File-name sanitizing
src/config.js        Settings (save-to folder, tablet address, saved tablets, switches) in userData/config.json
src/windowstate.js   Where the window opens: the remembered size and position, checked against the screens
src/tags.js          Tags on notebooks and pages, read from the .rmdoc backups (userData/tags)
src/textindex.js     Text inside notes, for search (userData/text, per note version)
src/combine.js       Combine into PDF (pdf-lib)
src/annotate.js      Writes the reader's annotations into a PDF (pdf-lib)
src/errors.js        Error classification + user-facing messages
renderer/            The window (app.html/js/css), reader (pdf-view.mjs), tokens (style.css), preload
resources/           App icon (icon.svg is the source; see npm run icons)
scripts/             make-icons.mjs, dist.mjs, after-pack.cjs + mac-bundle.cjs (macOS UUIDs), screenshots.js
test/                node:test suite + mock tablet
```

## Fork it

FlosForge ArEm Buddy is free and open-source software under the **[MIT License](LICENSE)**. Copyright © 2026
Dimitrios T. (FlosForge.eu).

In plain words:

- **Use it** for anything, including at work, for free.
- **Change it** however you like in your own copy.
- **Share it**, changed or not, as long as the license and copyright notice go with it.
- **Name and logo:** the license covers the code, not the FlosForge name or logo. If you publish a fork, give it its
  own name and icon so nobody mistakes it for this project.

Build it, use it, build on it. If it doesn't do what you need, the fix lives in your own copy:

1. Fork the repository (or just download it).
2. Read [Project layout](#project-layout) to see where each part lives.
3. Make it yours.

There's no support channel, and the repository doesn't take issues or pull requests.

## Credits

FlosForge ArEm Buddy stands on the work of these projects:

- **[Electron](https://www.electronjs.org)** (MIT), with **Chromium** and **Node.js** inside it
- **[pdf.js](https://github.com/mozilla/pdf.js)** by Mozilla (Apache 2.0), for the reader, thumbnails and search text
- **[pdf-lib](https://pdf-lib.js.org)** (MIT), with @pdf-lib/standard-fonts, @pdf-lib/upng and
  **[pako](https://github.com/nodeca/pako)** (MIT) and **[tslib](https://github.com/microsoft/tslib)** (0BSD), for
  Combine into PDF
- **[Feather Icons](https://feathericons.com)** (MIT): some interface icons are adapted from it

The full list, with every license text, is in **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** and in the app
under **About → Full license texts**. Every copy of the app also carries Electron's, Chromium's and Node.js's
licenses (`LICENSES.chromium.html`, **About → Chromium licenses**).

To build it: [electron-builder](https://www.electron.build) (MIT), and for the Mac icon, Xcode's actool.
None of these are included in the app.

## Legal & disclaimers

- **Use at your own risk:** the software is provided as-is, without warranty of any kind, under the license in
  [LICENSE](LICENSE). Keep your own backups of anything that matters.
- **Independent project:** FlosForge ArEm Buddy is **not affiliated with, endorsed by, or sponsored by reMarkable AS**.
  It works with their tablets only through the tablet's built-in USB web interface.
- **Trademarks:** reMarkable is a trademark of reMarkable AS. Other product and company names are trademarks of
  their respective owners. They appear only to say which devices and services the app works with, never to suggest
  endorsement.
