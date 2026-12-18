# ZeldaWeb

A lean, cross-platform web expression debugger for JRiver Media Center — a
companion to the [Zelda](../README.md) Windows app. It reuses Zelda's MCWS
client layer (`Zelda/JRiver/MCWS.cs`) as-is, so expression resolution goes
through the exact same `File/GetFilledTemplate` calls as the desktop version.

The Windows app is WinForms (Windows-only). ZeldaWeb is an ASP.NET Core app
that runs anywhere .NET 8 runs (Windows, Linux, macOS) and is used from any
browser on your network — handy when the MC server lives on a different
machine than the one you're sitting at.

> Status: prototype (v0.4.5). Single-user debug tool — there is no
> authentication on the web UI itself.

## Features

- **Connect** to any MCWS server (MC 26+) with user/password; library name,
  version and read-only state are shown in the header.
- **Playlists & files** — browse playlists and their files with the same
  filter syntax as the Windows app (semicolon-separated terms matched against
  path+name, case-insensitive; `!term` excludes, e.g.
  `HELPERS\TAG MUSIC;HELPERS\TAG MOVIES;!2024`). File counts load in parallel;
  *Fast start* skips them entirely for an instant playlist list.
- **Expression tabs** — multiple named tabs like the Windows version's
  `DraggableTabControl`: add (Ctrl+N), close (Ctrl+W), rename (F2), drag to
  reorder. Tabs are remembered in the browser and survive reloads. A tab can
  be **linked to a user-calculated MC field** (the `link_add` button, Ctrl+L,
  requires MC v32.0.18+): *Save* (Ctrl+S) writes the expression back to the
  field via `Library/CreateField` (with the same invalid-expression warning as
  the Windows app), *Revert* reloads it from MC. Linked tabs show a 🔗 and the
  "modified!" label appears for unevaluated changes. Like the Windows
  owner-drawn tab headers, linked tabs are colored by save state: **green**
  when the expression matches what MC has, **red** when it was changed but not
  saved yet (the comparison is a port of `Util.isSameExpression`, so comment
  lines and the `[Field, 1]` unformatted flag don't count as changes). Because
  the comparison trims both sides like the Windows `Trim()`, a space or Enter
  typed at the *end* of the expression does not turn the tab red — trailing
  whitespace is not a change, in either app.
- **Toolbar** — the Windows `toolStrip1` ported item for item (same order,
  icons embedded from `Zelda/Resources`, same tooltips): new/link/save/revert,
  undo/redo (per-tab, Ctrl+Z / Ctrl+Y), insert field (searchable, optional
  `,0` unformatted suffix), insert function (from the real `ELFunctionWiki`
  data, category filter), function-help panel, bold/italic/underline with the
  `<//x>` closing form, font and image insert dialogs (edit an existing tag in
  place when the caret is inside one), rename, line-wrap toggle, whitespace
  display, zoom, autorun pause/resume, run (F5).
- **Expressions** — syntax-highlighted editor (fields, functions, numbers),
  Ctrl+Enter or auto-evaluate (configurable delay) against the selected file,
  optional API call timing.
- **Safe Mode** (on by default, like the Windows `Settings.SafeMode`) —
  expressions containing `SetField(` or `ShellRun(` (comments stripped,
  case-insensitive — a port of `ExpressionTab.isUnsafeExpression()`) are never
  evaluated automatically, so typing one can't write to your MC database by
  accident. The auto-run button disables itself with an explanatory tooltip and
  the result pane shows `*** Safe Mode *** Press F5 for manual evaluation`.
  F5/Resolve still runs the expression deliberately (`Evaluate(forced:true)`),
  and the Preferences → Editor checkbox turns the guard off entirely.
- **Rendered output** — results are rendered as HTML, including images:
  local file paths, `tooltip:<name>` paths (served from the configured
  *Tooltip folder*), and MCWS URLs (album art etc.) proxied through the
  authenticated connection. Zelda's `size="WxH"` syntax is normalized to
  `width`/`height`. The full Windows `getHTML()` pipeline is ported
  (`fixWhitespace`, newline → `<br>`, `fixFont` via a port of `ELFont`), so
  newlines in resolved output render as line breaks, exactly like the
  Windows result pane.
- **Themes** — Auto / Light / Dark, with the same palettes as the Windows
  app's skins; *Auto* follows the OS `prefers-color-scheme`. In dark mode the
  toolbar icons that are dark glyphs (black or `#2A2B2C`, plus the dark-red
  font and dark-blue function icons) are remapped with per-icon CSS filters so
  they stay visible on the dark panel — the Windows app keeps a light toolbar
  background, so it never needs this.
- **Settings that follow you** — preferences are stored server-side
  (`zeldaweb-settings.json` next to the executable), so they apply no matter
  which machine you browse from. The last expression and playlist can be
  remembered/restored like in the Windows app.

## Not ported (Windows-only concepts)

- Scintilla editor extras: line numbers, wrap indent, tooltip-folder hover
  previews, the file datagrid (and its column selector).
- Custom skin file editing (the built-in themes cover the common cases).
- The function-help panel shows the wiki data (blurb, prototype, wiki link)
  instead of embedding the full wiki page.
- Browser-reserved shortcuts (Ctrl+N / Ctrl+W) can't always be intercepted;
  the toolbar buttons always work.
- Closing the last tab opens a fresh one (the Windows version allows an empty
  tab strip).

## Build & run

Requires the .NET 8 SDK (any portable install works — set `DOTNET_ROOT`).

```sh
dotnet build ZeldaWeb/ZeldaWeb.csproj -c Release
dotnet run --project ZeldaWeb/ZeldaWeb.csproj -c Release
# or run the built binary:
./ZeldaWeb/bin/Release/net8.0/ZeldaWeb.exe        # Windows
./ZeldaWeb/bin/Release/net8.0/ZeldaWeb            # Linux (after publish)
```

Listens on `http://0.0.0.0:5299` (override with `Urls` in `appsettings.json`
or the `Urls` configuration key). A self-contained single file for other
machines:

```sh
dotnet publish ZeldaWeb/ZeldaWeb.csproj -c Release -r win-x64 --self-contained \
  -p:PublishSingleFile=true -o out/win-x64
```

## Tests

The pure expression logic in `wwwroot/js/zeldaweb.js` (comment stripping,
unsafe-expression detection, saved-state comparison, result-rendering
whitespace/font fixes) has unit tests that extract the functions straight
from the shipped script, so they always test the real code:

```sh
cd ZeldaWeb
node tests/js-logic.test.js
```

The tests cover the Windows-faithful edge cases: whole-line `##` comments only
(a mid-line `##` is not a comment), the unanchored `SetField(` regex
(`ListSetField(` is flagged, as in C#), `[Field, 1]` normalization, `Trim()`
semantics (a trailing space or Enter does not count as a change), and the
`getHTML()` render pipeline (`\n` → `<br>`, `ELFont.ParseColor` zero-padding,
the case-sensitive `</font>` replacement).

## Layout

| File | Purpose |
|---|---|
| `Program.cs` | Minimal API: connect/disconnect, fields, MC-field linking, function wiki, playlists, files, resolve, settings, image/icon serving |
| `Settings.cs` | `WebSettings` + thread-safe `SettingsStore` (JSON persistence, unchanged-write skip) |
| `UtilShim.cs` | The few `Util` helpers ZeldaWeb needs without the WinForms/Registry deps (`isSameExpression`, `StripComments`) |
| `wwwroot/index.html` | The single-page UI: markup only (embedded into the binary at build time) |
| `wwwroot/css/zeldaweb.css` | All styles, including the dark-theme overrides (embedded, served at `/css/zeldaweb.css`) |
| `wwwroot/js/zeldaweb.js` | All UI behavior/logic (embedded, served at `/js/zeldaweb.js`) |
| `tests/js-logic.test.js` | Node unit tests for the pure logic embedded in `index.html` (`node tests/js-logic.test.js`) |
| `../Zelda/JRiver/*.cs` | Shared MCWS client, linked via the csproj (not copied) |
| `../Zelda/ELanguage/ELConstants.cs`, `ELWiki.cs` | The function wiki data behind the insert-function dialog and help panel (no WinForms deps) |
| `../Zelda/Resources/*.png` | Toolbar icons, embedded as resources and served via `/api/icon/{name}` |

## Endpoints

| Route | Purpose |
|---|---|
| `POST /api/connect` · `GET /api/status` · `POST /api/disconnect` | MCWS connection lifecycle |
| `GET /api/fields` | Library fields (name, display, type, description, expression) |
| `GET /api/fieldexpr?name=<name>` | Current expression of one MC field (Revert) |
| `POST /api/savefield` | Save an expression to a linked MC field (upsert + verify, like the Windows app) |
| `GET /api/functions` | `ELFunctionWiki` data (name, blurb, category, prototype, wiki URL) |
| `GET /api/icon/{name}` | Toolbar icon from the embedded `Zelda/Resources` PNGs |
| `GET /api/playlists` | Playlist list (file counts in parallel unless Fast start) |
| `GET /api/files?playlist=<id>` | Files in a playlist (remembers last playlist) |
| `POST /api/resolve` | Evaluate an expression for a file key (times the call) |
| `GET /api/session` · `GET\|POST /api/settings` | Settings + session state |
| `GET /api/img?src=<src>` | Image proxy: local files, `tooltip:` paths, MCWS URLs |
| `GET /` | The UI (embedded) |
| `GET /css/zeldaweb.css` | Styles (embedded) |
| `GET /js/zeldaweb.js` | UI behavior (embedded) |
