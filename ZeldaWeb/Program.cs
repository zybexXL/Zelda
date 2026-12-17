using Zelda;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddProblemDetails();
if (string.IsNullOrEmpty(builder.Configuration["Urls"]))
    builder.WebHost.UseUrls("http://0.0.0.0:5299");

var app = builder.Build();

// Single shared JRiver connection (one user at a time - this is a personal debug tool)
MCWS api = null;
object apiLock = new object();

// Cache of the playlist list so /api/files doesn't re-fetch everything on each click
List<JRPlaylist> playlistCache = null;

// Serve the embedded single-page UI
static byte[] ReadEmbedded(string name)
{
    using var s = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
    if (s == null) return Array.Empty<byte>();
    using var ms = new MemoryStream();
    s.CopyTo(ms);
    return ms.ToArray();
}
byte[] indexHtml = ReadEmbedded("index.html");
byte[] siteCss = ReadEmbedded("zeldaweb.css");
byte[] siteJs = ReadEmbedded("zeldaweb.js");
app.MapGet("/", () => Results.Bytes(indexHtml, "text/html; charset=utf-8"));
app.MapGet("/css/zeldaweb.css", () => Results.Bytes(siteCss, "text/css; charset=utf-8"));
app.MapGet("/js/zeldaweb.js", () => Results.Bytes(siteJs, "application/javascript; charset=utf-8"));

// ---- settings (subset of the Windows Preferences + server-side session state) ----

app.MapGet("/api/session", () =>
{
    var s = ZeldaWeb.SettingsStore.Load();
    return Results.Json(new { ok = true, settings = s });
});

app.MapGet("/api/settings", () => Results.Json(new { ok = true, settings = ZeldaWeb.SettingsStore.Load() }));

app.MapPost("/api/settings", (ZeldaWeb.WebSettings updated) =>
{
    if (updated == null) return Results.Json(new { ok = false, error = "empty settings" });
    // keep server-side session state unless the client explicitly sends it back
    var current = ZeldaWeb.SettingsStore.Load();
    updated.LastExpression = updated.LastExpression ?? current.LastExpression;
    updated.LastPlaylistId = updated.LastPlaylistId != 0 ? updated.LastPlaylistId : current.LastPlaylistId;
    ZeldaWeb.SettingsStore.Save(updated);
    return Results.Json(new { ok = true, settings = updated });
});

app.MapPost("/api/connect", (ConnectRequest req) =>
{
    lock (apiLock)
    {
        api?.Disconnect();
        api = null;
        playlistCache = null;
        if (string.IsNullOrWhiteSpace(req.Server))
            return Results.Json(new { ok = false, error = "Server is required" });

        var mcws = new MCWS(req.Server.Trim(), req.User ?? "", req.Pass ?? "");
        bool ok = mcws.Connect();
        if (!ok)
        {
            int status = mcws.status;
            mcws.Disconnect();
            return Results.Json(new { ok = false, error = status == 0 ? "Could not reach server" : $"Server returned HTTP {status}" });
        }
        api = mcws;
        return Results.Json(new
        {
            ok = true,
            server = mcws.ServerName,
            version = mcws.MCVersion,
            library = mcws.Library,
            platform = mcws.Platform,
            readOnly = mcws.ReadOnly
        });
    }
});

app.MapGet("/api/status", () =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected)
            return Results.Json(new { connected = false });
        return Results.Json(new { connected = true, server = api.ServerName, version = api.MCVersion, library = api.Library, readOnly = api.ReadOnly });
    }
});

app.MapPost("/api/disconnect", () =>
{
    lock (apiLock) { api?.Disconnect(); api = null; playlistCache = null; }
    return Results.Json(new { ok = true });
});

app.MapGet("/api/fields", () =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var fields = api.GetFields();
        if (fields == null) return Results.Json(new { ok = false, error = "Failed to get fields" });
        // type/description/expression feed the toolbar's "link tab to MC field" dialog
        // (user calculated fields = isCalculated && type contains "user", like ZeldaUI.btnLink_Click)
        return Results.Json(new { ok = true, fields = fields.Select(f => new { name = f.Name, display = f.DisplayName, calculated = f.isCalculated, type = f.FieldType, description = f.Description, expression = f.Expression }) });
    }
});

// ---- MC field linking (toolbar: Link / Save / Revert) - mirrors ZeldaUI's btnSave/btnRevert/btnLink ----

app.MapGet("/api/fieldexpr", (string name) =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var f = api.GetFields()?.FirstOrDefault(x => string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase));
        if (f == null) return Results.Json(new { ok = false, error = $"Field not found: {name}" });
        return Results.Json(new { ok = true, expression = f.Expression ?? "" });
    }
});

app.MapPost("/api/savefield", (SaveFieldRequest req) =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        if (api.ReadOnly) return Results.Json(new { ok = false, error = "MCWS in read-only mode" });
        if (string.IsNullOrWhiteSpace(req.Name)) return Results.Json(new { ok = false, error = "Field name is required" });

        // port of ZeldaUI.btnSave_Click: strip comments, upsert via Library/CreateField, verify by re-reading
        var field = api.GetFields()?.FirstOrDefault(f => f.Name == req.Name) ?? new JRField(req.Name, req.Name);
        field.Expression = Util.StripComments(req.Expression);
        bool ok = api.CreateField(field);
        var newField = api.GetFields()?.FirstOrDefault(f => f.Name == field.Name);
        ok &= Util.isSameExpression(field.Expression, newField?.Expression);
        return Results.Json(new { ok, saved = ok, expression = newField?.Expression ?? field.Expression });
    }
});

// ---- EL function wiki data (InsertFunction dialog + function help panel) - static, no connection needed ----

app.MapGet("/api/functions", () =>
{
    var functions = ELConstants.ELFunctionWiki
        .Select(f => new { name = f.function, blurb = f.blurb, category = f.category.ToString(), prototype = f.prototype, wikiUrl = f.wikiUrl })
        .ToList();
    return Results.Json(new { ok = true, functions });
});

app.MapGet("/api/playlists", () =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var settings = ZeldaWeb.SettingsStore.Load();

        // Fast: the list itself is a single MCWS request; the Windows version's
        // GetPlaylists(countFiles: true) instead fires one request PER playlist, sequentially.
        var list = api.GetPlaylists(countFiles: false).ToList();
        playlistCache = list;

        if (!settings.FastStart)
        {
            // fetch file counts in parallel (8 workers) with an overall deadline;
            // playlists not counted in time keep Count = -1 ("unknown"), like a slow smartlist
            const int workers = 8;
            var deadline = DateTime.UtcNow.AddSeconds(6);
            var jobs = Enumerable.Range(0, workers).Select(w => Task.Run(() =>
            {
                foreach (var p in list.Where((_, i) => i % workers == w))
                {
                    if (DateTime.UtcNow >= deadline) break;
                    if (p.Name.Contains("missing files", StringComparison.OrdinalIgnoreCase)) continue;  // same skip as GetPlaylists()
                    p.Count = api.GetPlaylistFileCount(p.ID);
                }
            })).ToArray();
            Task.WaitAll(jobs, TimeSpan.FromSeconds(8));
        }

        // name/path/fullName mirror JRPlaylist so the client can filter exactly like
        // JRiverAPI.getPlaylists() in the Windows version (case-insensitive substring on FullName)
        var playlists = list.Select(p => new { id = p.ID, name = p.Name, path = p.Path, fullName = p.FullName, count = p.Count }).ToList();
        return Results.Json(new { ok = true, playlists });
    }
});

app.MapGet("/api/files", (int playlist) =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        playlistCache ??= api.GetPlaylists(countFiles: false).ToList();
        var pl = playlistCache.FirstOrDefault(p => p.ID == playlist);
        if (pl == null)
        {
            playlistCache = null;   // stale cache - force a refresh next time
            return Results.Json(new { ok = false, error = $"Playlist {playlist} not found" });
        }

        var files = api.GetPlaylistFiles(pl).Select(f => new { key = f.Key, name = f.Name, year = f.Year }).ToList();
        if (files.Count > 0)
            ZeldaWeb.SettingsStore.Remember(s => s.LastPlaylistId = playlist);   // "Reload last playlist on startup"
        return Results.Json(new { ok = true, files });
    }
});

app.MapPost("/api/resolve", (ResolveRequest req) =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        if (string.IsNullOrEmpty(req.Expression))
            return Results.Json(new { ok = false, error = "Expression is empty" });

        var sw = System.Diagnostics.Stopwatch.StartNew();
        string html = api.ResolveExpression(req.Key, req.Expression);
        sw.Stop();
        if (html == null)
            return Results.Json(new { ok = false, error = $"MCWS error (HTTP {api.status})" });

        if (ZeldaWeb.SettingsStore.Load().SaveExpressions)
            ZeldaWeb.SettingsStore.Remember(s => s.LastExpression = req.Expression);

        bool showTime = ZeldaWeb.SettingsStore.Load().ShowAPICallTime;
        return Results.Json(new { ok = true, html, ms = showTime ? sw.ElapsedMilliseconds : (long?)null });
    }
});

// ---- image proxy: lets <img> tags inside resolved expressions actually render ----
// Source types mirror the Windows ELImg semantics:
//   tooltip:<name>                          -> <TooltipDir>\<name>.png (Settings -> Tooltip folder)
//   /MCWS/... or http://host/MCWS/...       -> proxied through the authenticated MCWS connection
//   C:\... or \\server\share\...            -> local file (image extensions only)
string[] ImgExtensions = { ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff", ".ico" };

static string ContentTypeForImgExt(string ext) => ext switch
{
    ".png" => "image/png",
    ".jpg" or ".jpeg" => "image/jpeg",
    ".gif" => "image/gif",
    ".bmp" => "image/bmp",
    ".webp" => "image/webp",
    ".tif" or ".tiff" => "image/tiff",
    ".ico" => "image/x-icon",
    _ => "application/octet-stream"
};

app.MapGet("/api/img", (string src) =>
{
    if (string.IsNullOrWhiteSpace(src)) return Results.BadRequest(new { ok = false, error = "Missing src" });

    IResult ServeLocalImage(string file)
    {
        string ext = Path.GetExtension(file).ToLowerInvariant();
        if (!ImgExtensions.Contains(ext))
            return Results.BadRequest(new { ok = false, error = "Not an image file" });
        if (!File.Exists(file))
            return Results.NotFound(new { ok = false, error = $"File not found: {file}" });
        return Results.Bytes(File.ReadAllBytes(file), ContentTypeForImgExt(ext));
    }

    // tooltip:<name> -> TooltipDir\<name>.png (ELImg.ELSrcToPath)
    if (src.StartsWith("tooltip:", StringComparison.OrdinalIgnoreCase) && src.Length > 8)
    {
        var tipDir = ZeldaWeb.SettingsStore.Load().TooltipDir;
        if (string.IsNullOrWhiteSpace(tipDir))
            return Results.Json(new { ok = false, error = "tooltip: image source, but no Tooltip folder is configured (Settings -> Tooltip folder)" }, statusCode: 400);
        return ServeLocalImage(Path.Combine(tipDir.TrimEnd('\\'), src.Substring(8)) + ".png");
    }

    // MCWS URL (album art, thumbnails, ...) - browsers can't attach Basic auth to <img> requests,
    // so fetch it through the authenticated connection and stream the bytes back.
    int mcwsIdx = src.IndexOf("/MCWS/", StringComparison.OrdinalIgnoreCase);
    if (mcwsIdx >= 0)
    {
        lock (apiLock)
        {
            if (api == null || !api.Connected)
                return Results.Json(new { ok = false, error = "Not connected - connect to a JRiver server first" }, statusCode: 401);
            var rel = src.Substring(mcwsIdx + 1);   // strip leading '/' so it's relative to the server BaseAddress
            var bytes = api.HttpGetBinary(rel, out string contentType);
            if (bytes == null)
                return Results.NotFound(new { ok = false, error = $"MCWS fetch failed (HTTP {api.status})" });
            return Results.Bytes(bytes, contentType ?? "application/octet-stream");
        }
    }

    // Local file path
    if (Path.IsPathRooted(src))
        return ServeLocalImage(src);

    return Results.BadRequest(new { ok = false, error = $"Unsupported image source: {src}" });
});

// ---- toolbar icons: the PNGs from Zelda/Resources, embedded as "icons/<name>.png" ----

app.MapGet("/api/icon/{name}", (string name) =>
{
    if (name.Length == 0 || name.Contains('.') || name.Contains('/') || name.Contains('\\'))
        return Results.BadRequest(new { ok = false, error = "Bad icon name" });
    using var s = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("icons/" + name + ".png");
    if (s == null) return Results.NotFound(new { ok = false, error = $"Unknown icon: {name}" });
    using var ms = new MemoryStream();
    s.CopyTo(ms);
    return Results.Bytes(ms.ToArray(), "image/png");
});

app.Run();

static IResult NotConnected() => Results.Json(new { ok = false, error = "Not connected - connect to a JRiver server first" }, statusCode: 401);

record ConnectRequest(string Server, string User, string Pass);
record ResolveRequest(int Key, string Expression);
record SaveFieldRequest(string Name, string Expression);