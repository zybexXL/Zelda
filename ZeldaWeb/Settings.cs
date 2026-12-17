using System.Text.Json;

namespace ZeldaWeb
{
    // Settings for the web tool. Mirrors the subset of the Windows version's
    // Preferences (Application + Editor) that makes sense for ZeldaWeb,
    // plus a little server-side session state (last expression / playlist).
    public class WebSettings
    {
        // Theme (mirrors the Windows SkinTheme enum: Auto / Light / Dark;
        // Auto follows the OS preference, like Native.isWindowsDarkTheme())
        public string Theme { get; set; } = "Auto";

        // Application
        public bool FastStart { get; set; } = false;      // skip playlist file counts entirely (like the Windows setting)
        public string TooltipDir { get; set; } = "";      // folder for tooltip: image sources (mirrors the Windows TooltipFolder setting)
        public bool ShowAPICallTime { get; set; } = true;
        public bool SaveExpressions { get; set; } = true;
        public bool ReloadPlaylist { get; set; } = true;
        public string PlaylistFilter { get; set; } = null;

        // Editor
        public bool AutoEvaluate { get; set; } = false;
        public int EvaluateDelay { get; set; } = 500;
        public bool ReplaceTabs { get; set; } = true;
        // Mirrors Windows Settings.SafeMode: block automatic evaluation of expressions
        // containing SetField()/ShellRun() so typing one can't write to the MC database.
        public bool SafeMode { get; set; } = true;

        // server-remembered session state (not user-editable in the dialog)
        public string LastExpression { get; set; } = null;
        public int LastPlaylistId { get; set; } = 0;
    }

    public static class SettingsStore
    {
        static readonly object sync = new object();
        static WebSettings current;
        static string SettingsPath => Path.Combine(AppContext.BaseDirectory, "zeldaweb-settings.json");

        static readonly JsonSerializerOptions options = new JsonSerializerOptions
        {
            WriteIndented = true,
            PropertyNameCaseInsensitive = true
        };

        public static WebSettings Load()
        {
            lock (sync)
            {
                if (current != null) return current;
                try
                {
                    if (File.Exists(SettingsPath))
                        current = JsonSerializer.Deserialize<WebSettings>(File.ReadAllText(SettingsPath), options) ?? new WebSettings();
                }
                catch (Exception ex) { Zelda.Logger.Log(ex, "SettingsStore.Load"); }
                current ??= new WebSettings();
                return current;
            }
        }

        public static void Save(WebSettings settings)
        {
            if (settings == null) return;
            lock (sync)
            {
                try
                {
                    File.WriteAllText(SettingsPath, JsonSerializer.Serialize(settings, options));
                    current = settings;
                }
                catch (Exception ex) { Zelda.Logger.Log(ex, "SettingsStore.Save"); }
            }
        }

        // update session state only; skip the file write when nothing changed
        public static void Remember(Action<WebSettings> update)
        {
            lock (sync)
            {
                var s = Load();
                var before = JsonSerializer.Serialize(s, options);
                update(s);
                if (JsonSerializer.Serialize(s, options) != before)
                    Save(s);
            }
        }
    }
}