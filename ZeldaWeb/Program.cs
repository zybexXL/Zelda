using Zelda;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddProblemDetails();
if (string.IsNullOrEmpty(builder.Configuration["Urls"]))
    builder.WebHost.UseUrls("http://0.0.0.0:5299");

var app = builder.Build();

// Single shared JRiver connection (one user at a time - this is a personal debug tool)
MCWS api = null;
object apiLock = new object();

// Serve the embedded single-page UI
static byte[] ReadEmbedded()
{
    using var s = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("index.html");
    if (s == null) return Array.Empty<byte>();
    using var ms = new MemoryStream();
    s.CopyTo(ms);
    return ms.ToArray();
}
byte[] indexHtml = ReadEmbedded();
app.MapGet("/", () => Results.Bytes(indexHtml, "text/html; charset=utf-8"));

app.MapPost("/api/connect", (ConnectRequest req) =>
{
    lock (apiLock)
    {
        api?.Disconnect();
        api = null;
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
    lock (apiLock) { api?.Disconnect(); api = null; }
    return Results.Json(new { ok = true });
});

app.MapGet("/api/fields", () =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var fields = api.GetFields();
        if (fields == null) return Results.Json(new { ok = false, error = "Failed to get fields" });
        return Results.Json(new { ok = true, fields = fields.Select(f => new { name = f.Name, display = f.DisplayName, calculated = f.isCalculated }) });
    }
});

app.MapGet("/api/playlists", () =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var playlists = api.GetPlaylists().Select(p => new { id = p.ID, name = p.ToString(), count = p.Count }).ToList();
        return Results.Json(new { ok = true, playlists });
    }
});

app.MapGet("/api/files", (int playlist) =>
{
    lock (apiLock)
    {
        if (api == null || !api.Connected) return NotConnected();
        var pl = api.GetPlaylists(countFiles: false).FirstOrDefault(p => p.ID == playlist);
        if (pl == null) return Results.Json(new { ok = false, error = $"Playlist {playlist} not found" });

        var files = api.GetPlaylistFiles(pl).Select(f => new { key = f.Key, name = f.Name, year = f.Year }).ToList();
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

        string html = api.ResolveExpression(req.Key, req.Expression);
        if (html == null)
            return Results.Json(new { ok = false, error = $"MCWS error (HTTP {api.status})" });
        return Results.Json(new { ok = true, html });
    }
});

app.Run();

static IResult NotConnected() => Results.Json(new { ok = false, error = "Not connected - connect to a JRiver server first" }, statusCode: 401);

record ConnectRequest(string Server, string User, string Pass);
record ResolveRequest(int Key, string Expression);