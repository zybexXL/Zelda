# ZeldaWeb

A lean, cross-platform web expression debugger for JRiver Media Center — a
companion to the [Zelda](../README.md) Windows app. It reuses Zelda's MCWS
client layer (`Zelda/JRiver/MCWS.cs`) as-is, so expression resolution goes
through the exact same `File/GetFilledTemplate` calls as the desktop version.

The Windows app is WinForms (Windows-only). ZeldaWeb is an ASP.NET Core app
that runs anywhere .NET 8 runs (Windows, Linux, macOS) and is used from any
browser on your network — handy when the MC server lives on a different
machine than the one you're sitting at.

> Status: prototype (v0.2.0). Single-user debug tool — there is no
> authentication on the web UI itself.

## Features

- **Connect** to any MCWS server (MC 26+) with user/password; library name,
  version and read-only state are shown in the header.
- **Playlists & files** — browse playlists and their files with the same
  filter syntax as the Windows app (semicolon-separated terms matched against
  path+name, case-insensitive; `!term` excludes, e.g.
  `HELPERS\TAG MUSIC;HELPERS\TAG MOVIES;!2024`). File counts load in parallel;
  *Fast start* skips them entirely for an instant playlist list.
- **Expressions** — syntax-highlighted editor (fields, functions, numbers),
  Ctrl+Enter or auto-evaluate (configurable delay) against the selected file,
  optional API call timing.
- **Rendered output** — results are rendered as HTML, including images:
  local file paths, `tooltip:<name>` paths (served from the configured
  *Tooltip folder*), and MCWS URLs (album art etc.) proxied through the
  authenticated connection. Zelda's `size="WxH"` syntax is normalized to
  `width`/`height`.
- **Themes** — Auto / Light / Dark, with the same palettes as the Windows
  app's skins; *Auto* follows the OS `prefers-color-scheme`.
- **Settings that follow you** — preferences are stored server-side
  (`zeldaweb-settings.json` next to the executable), so they apply no matter
  which machine you browse from. The last expression and playlist can be
  remembered/restored like in the Windows app.

## Not ported (Windows-only concepts)

- Scintilla editor extras: line numbers, safe mode, multi-tab rows, wrap
  indent, tooltip-folder hover previews.
- Custom skin file editing (the built-in themes cover the common cases).
- `Fast start` / `SaveState` behave as in the Windows app where applicable.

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

## Layout

| File | Purpose |
|---|---|
| `Program.cs` | Minimal API: connect/disconnect, fields, playlists, files, resolve, settings, image proxy |
| `Settings.cs` | `WebSettings` + thread-safe `SettingsStore` (JSON persistence, unchanged-write skip) |
| `UtilShim.cs` | The few `Util` helpers ZeldaWeb needs without the WinForms/Registry deps |
| `wwwroot/index.html` | The whole single-page UI (embedded into the binary at build time) |
| `../Zelda/JRiver/*.cs` | Shared MCWS client, linked via the csproj (not copied) |

## Endpoints

| Route | Purpose |
|---|---|
| `POST /api/connect` · `GET /api/status` · `POST /api/disconnect` | MCWS connection lifecycle |
| `GET /api/fields` | Library fields for the insert-field picker |
| `GET /api/playlists` | Playlist list (file counts in parallel unless Fast start) |
| `GET /api/files?playlist=<id>` | Files in a playlist (remembers last playlist) |
| `POST /api/resolve` | Evaluate an expression for a file key (times the call) |
| `GET /api/session` · `GET\|POST /api/settings` | Settings + session state |
| `GET /api/img?src=<src>` | Image proxy: local files, `tooltip:` paths, MCWS URLs |
| `GET /` | The UI (embedded) |
