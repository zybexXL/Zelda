const $ = id => document.getElementById(id);
let currentKey = null, currentName = "";
let settings = { Theme:"Auto", FastStart:false, ShowAPICallTime:true, SaveExpressions:true, ReloadPlaylist:true, PlaylistFilter:null, AutoEvaluate:false, EvaluateDelay:500, ReplaceTabs:true, SafeMode:true };
let playlistsCache = [];
let pickEpoch = 0; // bumped on every user selection; guards the auto-restore race

async function post(url, body) {
  const r = await fetch(url, { method:"POST", headers:{"Content-Type":"application/json"}, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
async function get(url) { return (await fetch(url)).json(); }

function setStatus(text, ok) { const s = $("status"); s.textContent = text; s.className = ok ? "ok" : ""; }

// server sends camelCase; normalize to the PascalCase shape used throughout this script
function fromServer(s) {
  return {
    Theme: s.theme ?? "Auto",
    FastStart: s.fastStart ?? false,
    TooltipDir: s.tooltipDir ?? "",
    ShowAPICallTime: s.showAPICallTime,
    SaveExpressions: s.saveExpressions,
    ReloadPlaylist: s.reloadPlaylist,
    PlaylistFilter: s.playlistFilter ?? null,
    AutoEvaluate: s.autoEvaluate,
    EvaluateDelay: s.evaluateDelay ?? 500,
    ReplaceTabs: s.replaceTabs,
    SafeMode: s.safeMode ?? true,
    LastExpression: s.lastExpression ?? null,
    LastPlaylistId: s.lastPlaylistId ?? 0
  };
}

// ---------- settings ----------
$("btnSettings").onclick = () => { openSettings(); };
function openSettings() {
  const th = settings.Theme || "Auto";
  document.querySelectorAll('input[name=setTheme]').forEach(r => r.checked = (r.value === th));
  $("setFastStart").checked = settings.FastStart;
  $("setTooltipDir").value = settings.TooltipDir || "";
  $("setApiTime").checked = settings.ShowAPICallTime;
  $("setSaveExpr").checked = settings.SaveExpressions;
  $("setReloadPl").checked = settings.ReloadPlaylist;
  $("setPlFilter").value = settings.PlaylistFilter || "";
  $("setAutoEval").checked = settings.AutoEvaluate;
  $("setDelay").value = settings.EvaluateDelay;
  $("setDelayLbl").textContent = settings.EvaluateDelay + " ms";
  $("setTabs").checked = settings.ReplaceTabs;
  $("setSafeMode").checked = settings.SafeMode;
  $("overlay").classList.add("show");
}
$("setDelay").oninput = e => $("setDelayLbl").textContent = e.target.value + " ms";
$("btnCancelSettings").onclick = () => $("overlay").classList.remove("show");
$("btnSaveSettings").onclick = async () => {
  const updated = {
    Theme: (document.querySelector('input[name=setTheme]:checked') || {}).value || settings.Theme,
    FastStart: $("setFastStart").checked,
    TooltipDir: $("setTooltipDir").value.trim(),
    ShowAPICallTime: $("setApiTime").checked,
    SaveExpressions: $("setSaveExpr").checked,
    ReloadPlaylist: $("setReloadPl").checked,
    PlaylistFilter: $("setPlFilter").value.trim() || null,
    AutoEvaluate: $("setAutoEval").checked,
    EvaluateDelay: parseInt($("setDelay").value, 10),
    ReplaceTabs: $("setTabs").checked,
    SafeMode: $("setSafeMode").checked,
    LastExpression: settings.LastExpression,
    LastPlaylistId: settings.LastPlaylistId
  };
  const r = await post("/api/settings", updated);
  if (r.ok) {
    const fastChanged = settings.FastStart !== updated.FastStart;
    settings = fromServer(r.settings);
    $("overlay").classList.remove("show");
    applyTheme();
    renderPlaylists();
    if (fastChanged && playlistsCache.length) loadPlaylists();   // counts changed - refetch
    setStatus("settings saved", true);
  } else setStatus(r.error || "failed to save settings", false);
};
$("overlay").onclick = e => { if (e.target === $("overlay")) $("overlay").classList.remove("show"); };

// ---------- connection ----------
window._connected = false;
$("btnConnect").onclick = async () => {
  setStatus("connecting...", false);
  const r = await post("/api/connect", { server:$("server").value, user:$("user").value, pass:$("pass").value });
  if (!r.ok) { setStatus(r.error || "failed", false); return; }
  window._connected = true;
  fieldsCache = null;   // field list (incl. expressions) changed on the server side
  setStatus(`connected: ${r.server || ""} ${r.version || ""} | ${r.library || ""}${r.readOnly ? " (read-only)" : ""}`, true);
  updateToolbarState();
  loadPlaylists();
};

$("btnDisconnect").onclick = async () => {
  await post("/api/disconnect");
  window._connected = false; fieldsCache = null;
  setStatus("not connected", false);
  updateToolbarState();
};

// ---------- playlists ----------
$("btnPlaylists").onclick = loadPlaylists;
async function loadPlaylists() {
  const epochAtStart = pickEpoch; // don't stomp a selection the user makes while we fetch
  const r = await get("/api/playlists");
  if (!r.ok) { setStatus(r.error || "failed", false); return; }
  playlistsCache = r.playlists;
  renderPlaylists();
  // "Reload last playlist on startup" - only if the user hasn't picked one in the meantime
  if (settings.ReloadPlaylist && settings.LastPlaylistId && epochAtStart === pickEpoch) {
    const exists = playlistsCache.some(p => p.id === settings.LastPlaylistId);
    if (exists) {
      $("playlists").value = String(settings.LastPlaylistId);
      loadFiles(settings.LastPlaylistId);
    }
  }
}

// port of JRiverAPI.getPlaylists() filter semantics (Zelda/JRiver/JRiverAPI.cs):
// semicolon-separated list; plain terms are OR'd includes, "!"-prefixed terms are excludes;
// matching is case-insensitive substring on the playlist FullName (path + name)
function playlistPassesFilter(p, filter) {
  if (!filter) return true;
  const terms = filter.split(";").map(t => t.trim()).filter(t => t.length > 0);
  if (terms.length === 0) return true;
  const full = (p.fullName || p.name || "").toLowerCase();
  const includes = [], excludes = [];
  for (const t of terms) (t.startsWith("!") ? excludes : includes).push(t.startsWith("!") ? t.slice(1).trim().toLowerCase() : t.toLowerCase());
  if (includes.length && !includes.some(t => full.includes(t))) return false;   // must match at least one include
  if (excludes.some(t => full.includes(t))) return false;                        // must match no exclude
  return true;
}

function renderPlaylists() {
  const sel = $("playlists");
  const prev = sel.value;
  sel.innerHTML = '<option value="">-- select playlist --</option>';
  for (const p of playlistsCache) {
    if (!playlistPassesFilter(p, settings.PlaylistFilter)) continue;
    const o = document.createElement("option");
    o.value = p.id; o.textContent = `${p.fullName || p.name}${p.count > 0 ? " [" + p.count + "]" : ""}`;
    sel.appendChild(o);
  }
  if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
}

$("playlists").onchange = () => {
  pickEpoch++;
  const id = parseInt($("playlists").value, 10);
  if (id) loadFiles(id); else { window._files = []; $("filelist").innerHTML = ""; }
};

let loadFilesSeq = 0;
async function loadFiles(id) {
  const seq = ++loadFilesSeq;
  $("filelist").innerHTML = "";
  $("filelist").textContent = "loading...";
  const r = await get("/api/files?playlist=" + id);
  if (seq !== loadFilesSeq) return; // a newer selection won; drop the stale response
  if (!r.ok) { $("filelist").textContent = r.error || "failed"; return; }
  window._files = r.files;
  renderFiles("");
}

function renderFiles(filter) {
  const list = $("filelist");
  list.innerHTML = "";
  const f = filter.toLowerCase();
  for (const file of (window._files || [])) {
    if (f && !(file.name || "").toLowerCase().includes(f) && !(file.year || "").includes(f)) continue;
    const div = document.createElement("div");
    div.textContent = `${file.name || "(unnamed)"}${file.year ? " (" + file.year + ")" : ""}`;
    div.title = `key=${file.key}`;
    div.onclick = () => {
      list.querySelectorAll(".sel").forEach(e => e.classList.remove("sel"));
      div.classList.add("sel");
      currentKey = file.key; currentName = file.name;
      $("fileinfo").textContent = `file #${file.key}: ${file.name}`;
    };
    list.appendChild(div);
  }
}
$("search").oninput = e => renderFiles(e.target.value);

// ---------- theme (mirrors SkinTheme: Auto follows prefers-color-scheme) ----------
const mqlDark = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const t = settings.Theme || "Auto";
  const dark = (t === "Dark") || (t === "Auto" && mqlDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
mqlDark.addEventListener("change", () => { if ((settings.Theme || "Auto") === "Auto") applyTheme(); });

// =====================================================================
//  expression tabs - port of DraggableTabControl / ExpressionTab
//  Each tab: name, expression, caret, resolved result, optional link to
//  a user-calculated MC field (linkedField + savedExpr baseline).
//  Persisted in localStorage so tabs survive reloads (the Windows
//  version persists them in its config file instead).
// =====================================================================
const TABS_KEY = "zeldaweb.tabs.v1";
let tabs = [], activeId = null, tabSeq = 0;
let dragTabId = null;

function active() { return tabs.find(t => t.id === activeId) || null; }
function stashCaret() { const t = active(); if (!t) return; t.expr = $("expr").value; t.caret = $("expr").selectionStart; }

function saveTabs() {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify({ seq: tabSeq, activeId, tabs }));
  } catch {}
}
let saveTabsTimer = null;
function saveTabsSoon() { clearTimeout(saveTabsTimer); saveTabsTimer = setTimeout(saveTabs, 300); }

function loadTabs() {
  try {
    const d = JSON.parse(localStorage.getItem(TABS_KEY));
    if (d && Array.isArray(d.tabs) && d.tabs.length) {
      tabs = d.tabs; activeId = d.activeId; tabSeq = d.seq || 0;
      if (!active()) activeId = tabs[0].id;
      return true;
    }
  } catch {}
  return false;
}

function makeTab(name, expr = "", linkedField = null, savedExpr = "") {
  return { id: ++tabSeq, name, expr, caret: 0, linkedField, savedExpr,
           resultHtml: "", resolvedExpr: null, history: [{ expr, caret: 0 }], hi: 0 };
}

function nextTabName() {   // same expr{n} naming as ZeldaUI.AddExpressionTab
  let n = 1;
  const names = tabs.map(t => t.name);
  while (names.includes("expr" + n)) n++;
  return "expr" + n;
}

function newTab(linkedField = null, expr = "", savedExpr = "") {
  stashCaret();
  const t = makeTab(linkedField || nextTabName(), expr, linkedField, savedExpr);
  tabs.push(t);
  showTab(t);
}

function showTab(t) {
  activeId = t.id;
  $("expr").value = t.expr;
  const c = Math.min(t.caret || 0, t.expr.length);
  $("expr").setSelectionRange(c, c);
  renderResult();
  renderTabs();
  syncHighlight();
  updateToolbarState();
  saveTabs();
}

function activateTab(id) {
  if (id === activeId) return;
  stashCaret();
  const t = tabs.find(x => x.id === id);
  if (t) showTab(t);
}

function closeTab(id) {
  const i = tabs.findIndex(t => t.id === id);
  if (i < 0) return;
  const t = tabs[i];
  if (t.linkedField && !isSameExpr(t.expr, t.savedExpr) &&
      !confirm(`"${t.name}" has unsaved changes to the linked MC field.\nClose the tab anyway?`)) return;
  tabs.splice(i, 1);
  if (!tabs.length) { newTab(); return; }   // web version keeps at least one tab (the Windows one allows an empty strip)
  if (activeId === id) showTab(tabs[Math.min(i, tabs.length - 1)]);
  else { renderTabs(); saveTabs(); }
}

function renderTabs() {
  const box = $("tabs");
  box.innerHTML = "";
  for (const t of tabs) {
    const el = document.createElement("div");
    // linked tabs carry the saved-state marker color (ZeldaUI.cs:372)
    let cls = "tab" + (t.id === activeId ? " active" : "");
    if (t.linkedField) cls += isSameExpr(t.expr, t.savedExpr) ? " link-saved" : " link-unsaved";
    el.className = cls;
    el.draggable = true;
    el.dataset.tid = t.id;
    el.title = t.linkedField ? `linked to MC field: ${t.linkedField}` : t.name;

    const nm = document.createElement("span");
    nm.textContent = t.name;
    el.appendChild(nm);

    if (t.linkedField) {
      const d = document.createElement("span");
      d.className = "linkdot"; d.textContent = "\u{1F517}";
      el.appendChild(d);
    }

    const x = document.createElement("button");
    x.className = "tclose"; x.textContent = "\u00D7"; x.title = "Close tab";
    x.onclick = ev => { ev.stopPropagation(); closeTab(t.id); };
    el.appendChild(x);

    el.onclick = () => activateTab(t.id);
    el.ondblclick = ev => { if (!t.linkedField && ev.target === nm) startRename(t, nm); };

    // drag to reorder (the Windows version uses DraggableTabControl)
    el.addEventListener("dragstart", ev => {
      dragTabId = t.id;
      el.classList.add("dragging");
      ev.dataTransfer.effectAllowed = "move";
    });
    el.addEventListener("dragover", ev => {
      ev.preventDefault();
      const dragging = box.querySelector(".dragging");
      if (!dragging || dragging === el) return;
      const r = el.getBoundingClientRect();
      const before = (ev.clientX - r.left) < r.width / 2;
      box.insertBefore(dragging, before ? el : el.nextSibling);
    });

    box.appendChild(el);
  }
}

// reorder sync: the DOM moved during dragover, so re-read the order on dragend
document.addEventListener("dragend", () => {
  const box = $("tabs");
  const dragging = box.querySelector(".dragging");
  if (dragging) dragging.classList.remove("dragging");
  dragTabId = null;
  const order = [...box.querySelectorAll(".tab")].map(el => Number(el.dataset.tid));
  tabs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  renderTabs();
  saveTabs();
});

function startRename(t, nm) {
  if (t.linkedField) return;   // linked tabs are named after the MC field (btnRename is disabled there)
  const inp = document.createElement("input");
  inp.className = "rename";
  inp.value = t.name;
  nm.replaceWith(inp);
  inp.focus(); inp.select();
  const commit = () => { const v = inp.value.trim(); if (v) t.name = v; renderTabs(); saveTabs(); };
  inp.onclick = ev => ev.stopPropagation();
  inp.ondblclick = ev => ev.stopPropagation();
  inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === "Enter") commit(); if (ev.key === "Escape") renderTabs(); };
  inp.onblur = commit;
}

function renameActive() {
  const t = active();
  if (!t || t.linkedField) return;
  const nm = $("tabs").querySelector(".tab.active span");
  if (nm) startRename(t, nm);
}

$("tabAdd").onclick = () => newTab();

// ---------- per-tab undo/redo (Scintilla stands in for this in the Windows version) ----------
let histTimer = null;
function pushHistoryNow() {
  const t = active();
  if (!t) return;
  stashCaret();
  const top = t.history[t.hi];
  if (top && top.expr === t.expr) return;
  t.history.splice(t.hi + 1);                       // drop the redo branch on a new edit
  t.history.push({ expr: t.expr, caret: t.caret });
  if (t.history.length > 200) t.history.shift();
  t.hi = t.history.length - 1;
}
function scheduleHistory() { clearTimeout(histTimer); histTimer = setTimeout(pushHistoryNow, 500); }

function applySnapshot(t) {
  const s = t.history[t.hi];
  t.expr = s.expr; t.caret = s.caret;
  $("expr").value = s.expr;
  const c = Math.min(s.caret, s.expr.length);
  $("expr").setSelectionRange(c, c);
  syncHighlight();
  scheduleAutoEvaluate();
  updateToolbarState();
  saveTabsSoon();
}
function undo() { const t = active(); if (!t || t.hi <= 0) return; pushHistoryNow(); if (t.hi > 0) { t.hi--; applySnapshot(t); } }
function redo() { const t = active(); if (!t || t.hi >= t.history.length - 1) return; t.hi++; applySnapshot(t); }

// ---------- expression editor ----------
let evalTimer = null;

function escHtml(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// Port of ExpressionTab.isUnsafeExpression() (Zelda/GUI/ExpressionTab.cs:160):
// strip ## comments (Util.StripComments), then look for SetField( / ShellRun( -
// expressions that can write to the MC database. With SafeMode on, these are
// never evaluated automatically; only an explicit F5/Resolve may run them.
function stripComments(expr) {
  expr = expr || "";
  if (expr.indexOf("##") !== -1) return expr.replace(/^##.*$\r?\n?/gm, "");
  return expr;
}
function isUnsafeExpr(expr) { return /setField\(|shellRun\(/i.test(stripComments(expr)); }

// port of Util.isSameExpression (Util/Util.cs:18) - the comparison ExpressionTab uses
// for isSaved (ExpressionTab.cs:176): comments stripped, CRLF normalized, "[Field, 1]"
// normalized to "[Field]" (the unformatted flag is not semantic), then trimmed compare.
// Drives the green/red linked-tab marker and the unsaved-change confirmations.
function isSameExpr(a, b) {
  a = stripComments(a || "").replace(/\r\n/g, "\n");
  b = stripComments(b || "").replace(/\r\n/g, "\n");
  if (a.includes("1]") || b.includes("1]")) {
    a = a.replace(/\[(.+?),\s?1]/g, "[$1]");
    b = b.replace(/\[(.+?),\s?1]/g, "[$1]");
  }
  return a.trim() === b.trim();
}

// simple Zelda-expression tokenizer for the highlight overlay
function highlightExpr(src) {
  const ws = ui.ws;   // "show whitespace": mark spaces/tabs like Scintilla's ViewWhitespace
  const mark = s => ws ? s.replace(/ /g, "\u00B7").replace(/\t/g, "\u2192") : s;
  const re = /(\[(?:[^\[\]]|\[[^\[\]]*\])*\])|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*(?=\s*\())|([+\-*/^%<>=&|!~])/g;
  let out = "", last = 0, m;
  while ((m = re.exec(src))) {
    out += mark(escHtml(src.slice(last, m.index)));
    const cls = m[1] ? "tk-field" : m[2] ? "tk-num" : m[3] ? "tk-func" : "tk-math";
    out += '<span class="' + cls + '">' + mark(escHtml(m[0])) + "</span>";
    last = re.lastIndex;
  }
  return out + mark(escHtml(src.slice(last)));
}
function syncHighlight() {
  const t = $("expr");
  $("exprHl").innerHTML = highlightExpr(t.value) + "\n";   // trailing newline keeps heights in sync
  $("exprHl").scrollTop = t.scrollTop;
  $("exprHl").scrollLeft = t.scrollLeft;
}
$("expr").addEventListener("scroll", () => { $("exprHl").scrollTop = $("expr").scrollTop; $("exprHl").scrollLeft = $("expr").scrollLeft; });

// Expression editor splitter: drag the grip below the editor to resize, double-click resets.
// (Native CSS resize is unusable here: flex-basis overrides the resized height in a column
//  flex container, and the UA handle is hidden behind the absolutely-positioned layers.)
(function () {
  const grip = $("editorGrip"), wrap = $("editorWrap"), MIN_H = 70;
  const maxH = () => Math.max(MIN_H, window.innerHeight - 330);
  grip.addEventListener("pointerdown", e => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("active");
    const startY = e.clientY, startH = wrap.getBoundingClientRect().height;
    const move = ev => { wrap.style.height = Math.min(maxH(), Math.max(MIN_H, startH + ev.clientY - startY)) + "px"; };
    const up = () => {
      grip.classList.remove("active");
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  grip.addEventListener("dblclick", () => { wrap.style.height = ""; });
})();

function effectiveAuto() {
  const t = active();
  // SafeMode blocks auto-run of unsafe expressions, like ZeldaUI.setAutorun() disabling the button
  const blocked = !!(t && settings.SafeMode && isUnsafeExpr(t.expr));
  return window._connected && settings.AutoEvaluate && !paused && !blocked;
}
function scheduleAutoEvaluate() {
  if (!effectiveAuto()) return;
  clearTimeout(evalTimer);
  evalTimer = setTimeout(resolve, settings.EvaluateDelay);
}

function onExprEdited() {
  stashCaret();
  syncHighlight();
  scheduleHistory();
  scheduleAutoEvaluate();
  updateToolbarState();
  saveTabsSoon();
}
$("expr").addEventListener("input", onExprEdited);

// port of ExpressionTab.InsertText (Scintilla semantics):
// wrap the selection (or the body placeholder when nothing is selected);
// select=true selects the body afterwards, replace=true ignores the selection
function insertText(prefix, body, suffix, select = true, replace = false) {
  const t = $("expr");
  const s = t.selectionStart, e = t.selectionEnd;
  let sel = replace ? body : t.value.slice(s, e);
  if (!sel) sel = body;
  const all = prefix + sel + suffix;
  t.setRangeText(all, s, e, "end");
  const pos = s + prefix.length;
  if (select) t.setSelectionRange(pos, pos + sel.length);
  else t.setSelectionRange(s + all.length, s + all.length);
  t.focus();
  pushHistoryNow();
  onExprEdited();
}

// find an existing <font ...> / <img ...> tag under the caret (for edit-in-place, like InsertFont/InsertImg)
function tagAtCaret(kind) {
  const t = $("expr");
  const v = t.value, c = t.selectionStart;
  const open = v.toLowerCase().lastIndexOf("<" + kind, c);
  if (open < 0 || open > c) return null;
  const close = v.indexOf(">", open);
  if (close < 0 || close + 1 < c) return null;
  return [open, close + 1];
}

$("expr").addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); resolve(); return; }
  if (settings.ReplaceTabs && e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    const t = e.target;
    t.setRangeText("    ", t.selectionStart, t.selectionEnd, "end");
    onExprEdited();
  }
});

// ---------- resolve ----------
async function resolve(forced) {
  const t = active();
  if (!t) return;
  // Port of ExpressionTab.Evaluate(bool forced) (Zelda/GUI/ExpressionTab.cs:417):
  // SafeMode blocks non-forced evaluation of SetField()/ShellRun() expressions;
  // F5/Resolve passes forced=true so a deliberate run still works.
  if (!forced && settings.SafeMode && isUnsafeExpr(t.expr)) {
    if (!t.resultHtml) {
      // Same raw text as Windows (ExpressionTab.cs:427); renderResult()'s
      // \n -> <br> conversion (the getHTML port) turns it into line breaks.
      t.resultHtml = "\r\n*** Safe Mode ***\r\n\r\nPress F5 for manual evaluation";
      renderResult();
    }
    return;
  }
  if (currentKey == null) { setStatus("select a file first", false); return; }
  stashCaret();
  const r = await post("/api/resolve", { key: currentKey, expression: t.expr });
  if (!r.ok) { setStatus(r.error || "failed", false); return; }
  t.resultHtml = r.html;
  t.resolvedExpr = t.expr;
  setStatus(`resolved for ${currentName}${r.ms != null ? ` (${r.ms} ms)` : ""}`, true);
  renderResult();
  updateToolbarState();
  saveTabsSoon();
}

// ---------- result rendering: port of ZeldaUI.getHTML() ----------
// Windows renders the resolved result through ZeldaUI.getHTML
// (Zelda/GUI/ZeldaUI.cs:649): fixWhitespace -> \n -> <br> -> fixFont -> fixImg.
// The \n -> <br> step is what preserves newlines; without it the browser
// collapses them into spaces ("spaces instead of enters").

function fixEntities(text) {
  // Port of ZeldaUI.fixEntities (ZeldaUI.cs:636): protect double spaces and
  // escape stray angle brackets in text outside formatting tags.
  text = text.replace(/  /g, "&nbsp;&nbsp;");
  text = text.replace(/</g, "&lt;");
  text = text.replace(/>/g, "&gt;");
  return text;
}

function fixWhitespace(text) {
  // Port of ZeldaUI.fixWhitespace (ZeldaUI.cs:617): run fixEntities over
  // everything except the formatting tags JRiver emits (font|img|b|i|u|br),
  // which pass through untouched.
  const r1 = /<\/?(?:font|img|b|i|u|br)(?:>|\s[\s\S]*?>)/gi;
  let sb = "", pos = 0, m;
  while ((m = r1.exec(text)) !== null) {
    sb += fixEntities(text.slice(pos, m.index));
    sb += m[0];
    pos = m.index + m[0].length;
  }
  return sb + fixEntities(text.slice(pos));
}

function parseColor(color) {
  // Port of ELFont.ParseColor (ELanguage/ELFont.cs:78): left-pad to 6 hex
  // digits (NOT CSS shorthand expansion - JRiver uses zero-padding), then
  // split into R/G/B. Throws on invalid input, like Color.FromArgb does.
  const hex = "0123456789abcdef";
  color = color.padStart(6, "0").toLowerCase();
  const r = hex.indexOf(color[0]) * 16 + hex.indexOf(color[1]);
  const g = hex.indexOf(color[2]) * 16 + hex.indexOf(color[3]);
  const b = hex.indexOf(color[4]) * 16 + hex.indexOf(color[5]);
  if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255)
    throw new Error("invalid color: " + color);
  const hx = n => n.toString(16).padStart(2, "0").toUpperCase();
  return "#" + hx(r) + hx(g) + hx(b);
}

function elFontToHTML(tag) {
  // Port of ELFont.Parse + ToHTML (ELanguage/ELFont.cs:26,54):
  // <font face= size= alpha= color= bgcolor=> -> <span style="...">.
  let style = '<span style="';
  let m;
  if ((m = /\bface\s*=\s*"?([\w\s]+)"?/i.exec(tag))) style += ` font-family: '${m[1]}';`;
  if ((m = /\bsize\s*=\s*"?(\d+)%?"?/i.exec(tag))) style += ` font-size: ${parseInt(m[1], 10)}%;`;
  if ((m = /\balpha\s*=\s*"?(\d+)%?"?/i.exec(tag))) style += ` opacity: ${(parseInt(m[1], 10) / 100).toFixed(1)};`;
  if ((m = /\bcolor\s*=\s*"?#?([a-f0-9]+)"?/i.exec(tag))) style += ` color: ${parseColor(m[1])};`;
  if ((m = /\bbgcolor\s*=\s*"?#?([a-f0-9]+)"?/i.exec(tag))) style += ` background-color: ${parseColor(m[1])};`;
  return style + '">';
}

function fixFont(text) {
  // Port of ZeldaUI.fixFont (ZeldaUI.cs:571): <font> -> <span> via ELFont.
  // Note the Windows original replaces only the lowercase </font> (ordinal
  // Replace) while the opening-tag scan is case-insensitive; kept as-is.
  try {
    text = text.replace(/<\/font>/g, "</span>");
    const re = /<font(.+?)>/gi;
    let m, pos = 0;
    while ((m = re.exec(text)) !== null) {
      const html = elFontToHTML(m[0]);
      text = text.slice(0, m.index) + html + text.slice(m.index + m[0].length);
      pos = m.index + html.length;
      re.lastIndex = pos;
    }
  } catch { /* like Windows: keep whatever was converted so far */ }
  return text;
}

function renderResult() {
  // Port of the ZeldaUI.getHTML() pipeline (ZeldaUI.cs:649), minus the
  // document/CSS wrapper: fixWhitespace -> \n -> <br> -> fixFont -> fixImg.
  let html = (active() || {}).resultHtml || "";
  html = fixWhitespace(html);
  html = html.replace(/\n/g, "<br>\n");
  html = fixFont(html);
  $("result").innerHTML = rewriteImgs(html);
}
$("btnResolve").onclick = () => resolve(true);

// Rewrite <img src> to go through the server's /api/img proxy: local file paths and
// MCWS URLs (which need Basic auth) aren't loadable directly from the browser.
// Also normalizes Zelda's size="WxH" syntax the way the Windows fixImg()/ELImg does.
function rewriteImgs(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  tpl.content.querySelectorAll("img").forEach(img => {
    const size = img.getAttribute("size");
    if (size != null) {
      const m = /^\s*(\d+)\s*x\s*(\d+)\s*$/i.exec(size);
      if (m) { img.setAttribute("width", m[1]); img.setAttribute("height", m[2]); }
      img.removeAttribute("size");
    }
    const src = img.getAttribute("src");
    if (!src) return;
    if (/^https?:\/\//i.test(src) && !/\/MCWS\//i.test(src)) return; // public URL: let the browser fetch it directly
    img.setAttribute("src", "/api/img?src=" + encodeURIComponent(src));
  });
  return tpl.innerHTML;
}

// =====================================================================
//  toolbar - mirrors toolStrip1 (ZeldaUI.Designer.cs): same items, same
//  order, same icons (embedded from Zelda/Resources), same tooltips.
// =====================================================================
const ui = { wrap: true, ws: false };
let paused = false;                                    // the toolbar's autorun switch (ZeldaUI.paused)
let zoom = parseInt(localStorage.getItem("zeldaweb.zoom") || "0", 10);   // Scintilla-style zoom, -5..20
const btnEls = {};

const TOOLBAR = [
  { id:"btnNew", icon:"script_add", title:"New tab (Ctrl+N)", run:() => newTab() },
  { id:"btnLink", icon:"link_add", title:"Open new tab linked to an MC field (Ctrl+L)\u2026 Requires MC v32.0.18 or above with MCWS connection", run:openLinkDlg },
  { id:"btnSave", icon:"disk", title:"Save to linked MC field (Ctrl+S)", run:saveField },
  { id:"btnRevert", icon:"reset_red_32", title:"Reload expression from linked MC field (discard changes)", run:revertField },
  { id:"btnClose", icon:"cross1", title:"Close tab (Ctrl+W)", run:() => { if (activeId != null) closeTab(activeId); } },
  { sep:true },
  { id:"btnUndo", icon:"undo_2a2b2c_32", title:"Undo (Ctrl+Z)", run:undo },
  { id:"btnRedo", icon:"redo_2a2b2c_32", title:"Redo (Ctrl+Y)", run:redo },
  { sep:true },
  { id:"btnInsertField", icon:"Field32", title:"Insert field\u2026", run:openFieldDlg },
  { id:"btnInsertFunction", icon:"Function32", title:"Insert function\u2026", run:openFuncDlg },
  { id:"btnFunctionHelp", icon:"book", title:"Function help", run:toggleFnPanel },
  { sep:true },
  { id:"btnBold", icon:"Bold32d", title:"Bold", run:() => insertText("<b>", "bold text", "<//b>") },
  { id:"btnUnderline", icon:"Underline32", title:"Underline", run:() => insertText("<u>", "underlined text", "<//u>") },
  { id:"btnItalic", icon:"Italic32b", title:"Italic", run:() => insertText("<i>", "italic text", "<//i>") },
  { id:"btnFont", icon:"Font32b", title:"Font\u2026", run:openFontDlg },
  { id:"btnImage", icon:"picture", title:"Image\u2026", run:openImgDlg },
  { sep:true },
  { id:"btnRename", icon:"rename_32_clear", title:"Rename tab (F2)", run:renameActive },
  { id:"btnWrap", icon:"text_wrap_32", title:"Toggle line wrap", run:toggleWrap },
  { id:"btnWhitespace", icon:"Pilcrow32", title:"Show/hide whitespace", run:toggleWs },
  { id:"btnZoomUp", icon:"zoom_in_2a2b2c_32", title:"Zoom in", run:() => zoomBy(1) },
  { id:"btnZoomDown", icon:"zoom_out_2a2b2c_32", title:"Zoom out", run:() => zoomBy(-1) },
  { id:"lblZoom" },
  { sep:true },
  { id:"btnAutorun", icon:"autoplayON32Red", title:"Auto-run: pause/resume evaluation", run:togglePause },
  { id:"btnRun", icon:"Play32", title:"Evaluate now (F5)", run:() => resolve(true) },
  { id:"lblChanged" }
];

function buildToolbar() {
  const bar = $("toolbar");
  bar.innerHTML = "";
  for (const item of TOOLBAR) {
    if (item.sep) {
      const s = document.createElement("div");
      s.className = "tsep";
      bar.appendChild(s);
      continue;
    }
    if (item.id === "lblChanged") {
      const l = document.createElement("span");
      l.id = "lblChanged";
      l.textContent = "modified!";
      bar.appendChild(l);
      continue;
    }
    if (item.id === "lblZoom") {
      const l = document.createElement("span");
      l.id = "lblZoom";
      bar.appendChild(l);
      continue;
    }
    const b = document.createElement("button");
    b.className = "tbtn";
    b.id = item.id;
    b.title = item.title;
    b.innerHTML = `<img src="/api/icon/${item.icon}" alt="">`;
    b.onclick = item.run;
    bar.appendChild(b);
    btnEls[item.id] = b;
  }
}

function setBtn(id, disabled) { const b = btnEls[id]; if (b) b.disabled = disabled; }

function updateToolbarState() {
  const t = active();
  const conn = window._connected;
  setBtn("btnLink", !conn);
  setBtn("btnSave", !conn || !t || !t.linkedField);
  setBtn("btnRevert", !conn || !t || !t.linkedField);
  setBtn("btnRename", !t || !!t.linkedField);
  setBtn("btnRun", !conn);
  setBtn("btnUndo", !t || t.hi <= 0);
  setBtn("btnRedo", !t || t.hi >= t.history.length - 1);

  btnEls.btnWrap?.classList.toggle("on", ui.wrap);
  btnEls.btnWhitespace?.classList.toggle("on", ui.ws);
  if (btnEls.btnAutorun) {
    // SafeMode disables the auto-run button for unsafe expressions (ZeldaUI.setAutorun())
    const unsafeBlocked = !!(t && settings.SafeMode && isUnsafeExpr(t.expr));
    btnEls.btnAutorun.disabled = unsafeBlocked;
    btnEls.btnAutorun.title = unsafeBlocked
      ? "*** UNSAFE EXPRESSION - contains ShellRun() or SetField() ***\nExecute manually (F5) or disable Safe Mode to allow continuous execution"
      : "Auto-run: pause/resume evaluation";
    btnEls.btnAutorun.querySelector("img").src = "/api/icon/" + (paused ? "autoplayOFF32Red" : "autoplayON32Red");
  }

  // keep the linked-tab marker in sync while typing - Windows does this via
  // NeedsSavingChanged -> tabsLeft.Invalidate() (ExpressionTab.cs:175-179)
  if (t && t.linkedField) {
    const tel = $("tabs").querySelector('.tab[data-tid="' + t.id + '"]');
    if (tel) {
      const unsaved = !isSameExpr(t.expr, t.savedExpr);
      tel.classList.toggle("link-unsaved", unsaved);
      tel.classList.toggle("link-saved", !unsaved);
    }
  }

  // "modified!" - like ZeldaUI: (paused || autorun off) && there are unevaluated changes
  $("lblChanged").style.display = (!effectiveAuto() && t && t.expr !== t.resolvedExpr) ? "inline" : "none";
}

function toggleWrap() {
  ui.wrap = !ui.wrap;
  $("editorWrap").classList.toggle("nowrap", !ui.wrap);
  updateToolbarState();
}

function toggleWs() {
  ui.ws = !ui.ws;
  syncHighlight();
  updateToolbarState();
}

function applyZoom() {
  document.documentElement.style.setProperty("--efs", (14 + zoom) + "px");
  const l = $("lblZoom");
  l.style.display = zoom !== 0 ? "inline" : "none";
  l.textContent = "Zoom " + (zoom > 0 ? "+" : "") + zoom;
  localStorage.setItem("zeldaweb.zoom", String(zoom));
}
function zoomBy(d) { zoom = Math.max(-5, Math.min(20, zoom + d)); applyZoom(); }

function togglePause() {
  paused = !paused;
  if (!paused) {
    const t = active();
    if (t && t.expr !== t.resolvedExpr) resolve();   // catching up, like btnAutorun_Click's tab.Evaluate()
  }
  updateToolbarState();
}

// ---------- MC field linking (Link / Save / Revert) ----------
let fieldsCache = null;
async function getFields() {
  if (fieldsCache) return fieldsCache;
  const r = await get("/api/fields");
  if (!r.ok) throw new Error(r.error || "failed to get fields");
  fieldsCache = r.fields;
  return fieldsCache;
}

async function openLinkDlg() {
  if (!window._connected) { setStatus("connect to a JRiver server first", false); return; }
  let fields;
  try { fields = await getFields(); } catch (e) { setStatus(e.message, false); return; }
  // same selection as ZeldaUI.btnLink_Click: calculated fields whose type contains "user"
  const userCalc = fields
    .filter(f => f.calculated && (f.type || "").toLowerCase().includes("user"))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!userCalc.length) {
    alert("No user-defined calculated fields found in MC. Please add a field in MC first.");
    return;
  }
  const list = $("mLinkList");
  list.innerHTML = "";
  for (const f of userCalc) {
    const row = document.createElement("div");
    row.textContent = f.name;
    row.title = f.description || "";
    row.onclick = () => {
      closeModals();
      newTab(f.name, f.expression || "", f.expression || "");
      setStatus(`new tab linked to [${f.name}]`, true);
    };
    list.appendChild(row);
  }
  openModal("mLink");
}

async function saveField() {
  const t = active();
  if (!t || !t.linkedField) return;
  stashCaret();
  // same warning as btnSave_Click when the last result looks like an expression error
  if ((t.resultHtml || "").toLowerCase().includes("expression error") &&
      !confirm("This seems to be an invalid expression!\nAre you sure you want to save it to MC?")) return;
  const r = await post("/api/savefield", { name: t.linkedField, expression: t.expr });
  if (r.ok && r.saved) {
    t.savedExpr = r.expression ?? t.expr;
    setStatus(`saved to MC field [${t.linkedField}]`, true);
  } else {
    setStatus(r.error || "Failed to save expression to linked MC field", false);
  }
  updateToolbarState();
  saveTabsSoon();
}

async function revertField() {
  const t = active();
  if (!t || !t.linkedField) return;
  if (!isSameExpr(t.expr, t.savedExpr) && !confirm("Discard current changes and reload field expression from MC?")) return;
  const r = await get("/api/fieldexpr?name=" + encodeURIComponent(t.linkedField));
  if (!r.ok) { setStatus(r.error || "failed", false); return; }
  t.expr = r.expression ?? "";
  t.savedExpr = t.expr;
  t.resolvedExpr = null;
  t.history = [{ expr: t.expr, caret: 0 }];
  t.hi = 0;
  t.caret = 0;
  $("expr").value = t.expr;
  $("expr").setSelectionRange(0, 0);
  syncHighlight();
  renderResult();
  renderTabs();
  updateToolbarState();
  saveTabs();
  setStatus(`reloaded [${t.linkedField}] from MC`, true);
}

// ---------- insert field / function / font / image dialogs ----------
function openModal(id) { $(id).classList.add("show"); }
function closeModals() { document.querySelectorAll(".modal.show").forEach(m => m.classList.remove("show")); }
document.querySelectorAll(".modal [data-close]").forEach(b => b.onclick = closeModals);
document.querySelectorAll(".modal").forEach(m => m.addEventListener("click", e => { if (e.target === m) closeModals(); }));

async function openFieldDlg() {
  if (!window._connected) { setStatus("connect to a JRiver server first", false); return; }
  let fields;
  try { fields = await getFields(); } catch (e) { setStatus(e.message, false); return; }
  const names = fields.map(f => f.display || f.name).sort((a, b) => a.localeCompare(b));
  const render = () => {
    const q = $("mFieldSearch").value.trim().toLowerCase();
    const list = $("mFieldList");
    list.innerHTML = "";
    for (const n of names) {
      if (q && !n.toLowerCase().includes(q)) continue;
      const row = document.createElement("div");
      row.textContent = n;
      row.onclick = () => {
        closeModals();
        // port of btnInsertField_Click: insert [DisplayName] (optionally unformatted with ",0")
        insertText("[", n + ($("mFieldUnform").checked ? ",0" : ""), "]", false, true);
      };
      list.appendChild(row);
    }
  };
  $("mFieldSearch").value = "";
  $("mFieldSearch").oninput = render;
  render();
  openModal("mField");
  $("mFieldSearch").focus();
}

let funcsCache = null;
async function getFunctions() {
  if (funcsCache) return funcsCache;
  const r = await get("/api/functions");
  if (!r.ok) throw new Error(r.error || "failed to get functions");
  funcsCache = r.functions;
  return funcsCache;
}

async function openFuncDlg() {
  let funcs;
  try { funcs = await getFunctions(); } catch (e) { setStatus(e.message, false); return; }
  const cat = $("mFuncCat");
  if (cat.options.length <= 1) {
    const cats = [...new Set(funcs.map(f => f.category))].sort();
    cat.innerHTML = "<option>All categories</option>" + cats.map(c => `<option>${c}</option>`).join("");
  }
  const render = () => {
    const q = $("mFuncSearch").value.trim().toLowerCase();
    const c = cat.value;
    const list = $("mFuncList");
    list.innerHTML = "";
    for (const f of funcs) {
      if (c !== "All categories" && f.category !== c) continue;
      if (q && !(f.name + " " + (f.blurb || "")).toLowerCase().includes(q)) continue;
      const row = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = f.name;
      const bl = document.createElement("span");
      bl.className = "blurb";
      bl.textContent = "  " + (f.blurb || "");
      row.appendChild(b); row.appendChild(bl);
      row.onclick = () => {
        closeModals();
        // port of btnInsertFunction_Click: insert func(args) with "args" selected
        insertText(f.name + "(", "args", ")");
        showFnHelp(f.name);
      };
      list.appendChild(row);
    }
  };
  $("mFuncSearch").value = "";
  $("mFuncSearch").oninput = render;
  cat.onchange = render;
  render();
  openModal("mFunc");
  $("mFuncSearch").focus();
}

function openFontDlg() {
  // pre-fill from an existing <font> tag under the caret (InsertFont(tag) does ELFont.Parse)
  const rng = tagAtCaret("font");
  const existing = rng ? $("expr").value.slice(rng[0], rng[1]) : null;
  $("mFontChk").checked = !!existing;
  $("mSizeChk").checked = false; $("mAlphaChk").checked = false;
  $("mColorChk").checked = false; $("mBgChk").checked = false;
  if (existing) {
    const m = /face="([^"]*)"/i.exec(existing); if (m) $("mFontFace").value = m[1];
    const s = /size="([^"]*)"/i.exec(existing); if (s) { $("mSizeChk").checked = true; $("mFontSize").value = s[1]; }
    const a = /alpha="([^"]*)"/i.exec(existing); if (a) { $("mAlphaChk").checked = true; $("mFontAlpha").value = a[1]; }
    const c = /color="([^"]*)"/i.exec(existing); if (c) { $("mColorChk").checked = true; $("mFontColor").value = c[1]; }
    const g = /bgcolor="([^"]*)"/i.exec(existing); if (g) { $("mBgChk").checked = true; $("mFontBg").value = g[1]; }
  }
  openModal("mFont");
}

$("mFontOk").onclick = () => {
  if ($("mSizeChk").checked && !(parseInt($("mFontSize").value, 10) > 0)) { alert("Invalid font size"); return; }
  if ($("mAlphaChk").checked && !(parseInt($("mFontAlpha").value, 10) >= 0)) { alert("Invalid Alpha value"); return; }
  // ELFont.ToExpression()
  let tag = "<font";
  if ($("mFontChk").checked) tag += ` face="${$("mFontFace").value.trim()}"`;
  if ($("mSizeChk").checked) tag += ` size="${$("mFontSize").value}"`;
  if ($("mAlphaChk").checked) tag += ` alpha="${$("mFontAlpha").value}"`;
  if ($("mColorChk").checked) tag += ` color="${$("mFontColor").value}"`;
  if ($("mBgChk").checked) tag += ` bgcolor="${$("mFontBg").value}"`;
  tag += ">";
  const rng = tagAtCaret("font");
  closeModals();
  if (rng) {
    const t = $("expr");
    t.setSelectionRange(rng[0], rng[1]);
    insertText(tag, "", "", false, true);          // replace the existing tag (InsertFont's isEdit path)
  } else {
    insertText(tag, "text content", "<//font>");   // new: body selected, like InsertFont's insert path
  }
};

function openImgDlg() {
  const rng = tagAtCaret("img");
  const existing = rng ? $("expr").value.slice(rng[0], rng[1]) : null;
  $("mImgPath").value = "";
  $("mImgWChk").checked = false; $("mImgHChk").checked = false; $("mImgVChk").checked = false;
  $("mImgW").value = "100"; $("mImgH").value = "100"; $("mImgV").value = "middle";
  if (existing) {
    const s = /src="([^"]*)"/i.exec(existing); if (s) $("mImgPath").value = s[1];
    const w = /width="([^"]*)"/i.exec(existing); if (w) { $("mImgWChk").checked = true; $("mImgW").value = w[1]; }
    const h = /height="([^"]*)"/i.exec(existing); if (h) { $("mImgHChk").checked = true; $("mImgH").value = h[1]; }
    const v = /valign="([^"]*)"/i.exec(existing); if (v) { $("mImgVChk").checked = true; $("mImgV").value = v[1]; }
  }
  openModal("mImg");
  $("mImgPath").focus();
}

$("mImgOk").onclick = () => {
  const path = $("mImgPath").value.trim();
  if (!path) { alert("Image file path is required"); return; }
  if ($("mImgWChk").checked && !(parseInt($("mImgW").value, 10) > 0)) { alert("Invalid width"); return; }
  if ($("mImgHChk").checked && !(parseInt($("mImgH").value, 10) > 0)) { alert("Invalid height"); return; }
  // ELImg.ToExpression()
  let tag = `<img src="${path}"`;
  if ($("mImgWChk").checked) tag += ` width="${$("mImgW").value}"`;
  if ($("mImgHChk").checked) tag += ` height="${$("mImgH").value}"`;
  if ($("mImgVChk").checked) tag += ` valign="${$("mImgV").value}"`;
  tag += ">";
  const t = $("expr");
  const rng = tagAtCaret("img");
  if (rng) t.setSelectionRange(rng[0], rng[1]);
  closeModals();
  insertText(tag, "", "", false, true);            // InsertImg always replaces (or inserts at the caret)
};

// ---------- function help panel (the Windows version shows the function wiki here) ----------
function fnAtCaret() {
  const t = $("expr");
  const m = /([A-Za-z_]\w*)\s*\($/.exec(t.value.slice(0, t.selectionStart));
  return m ? m[1] : null;
}

function showFnHelp(name) {
  const f = (funcsCache || []).find(x => x.name.toLowerCase() === (name || "").toLowerCase());
  if (!f) return;
  $("fnName").textContent = f.name + "()";
  $("fnCat").textContent = f.category;
  const w = $("fnWiki");
  w.href = f.wikiUrl || "#";
  w.style.display = f.wikiUrl ? "inline" : "none";
  $("fnBody").innerHTML =
    `<div>${escHtml(f.blurb || "")}</div>` +
    (f.prototype ? `<div style="margin-top:6px"><code>${escHtml(f.prototype)}</code></div>` : "");
  $("fnPanel").hidden = false;
  if (btnEls.btnFunctionHelp) btnEls.btnFunctionHelp.querySelector("img").src = "/api/icon/book_open";
}

function hideFnPanel() {
  $("fnPanel").hidden = true;
  if (btnEls.btnFunctionHelp) btnEls.btnFunctionHelp.querySelector("img").src = "/api/icon/book";
}

function toggleFnPanel() {
  if (!$("fnPanel").hidden) { hideFnPanel(); return; }
  const name = fnAtCaret();
  if (name && (funcsCache || []).some(x => x.name.toLowerCase() === name.toLowerCase())) {
    showFnHelp(name);
  } else {
    $("fnPanel").hidden = false;
    $("fnName").textContent = "Function help";
    $("fnCat").textContent = "";
    $("fnWiki").style.display = "none";
    $("fnBody").innerHTML = '<span class="dim">Put the caret after a function name (e.g. <code>Field(</code>), or insert one with the \u0192 button, to see its help here.</span>';
    if (btnEls.btnFunctionHelp) btnEls.btnFunctionHelp.querySelector("img").src = "/api/icon/book_open";
  }
}

$("fnClose").onclick = hideFnPanel;
// keep the panel in sync with the function under the caret (expression_FunctionChanged)
$("expr").addEventListener("keyup", () => { if (!$("fnPanel").hidden) { const n = fnAtCaret(); if (n) showFnHelp(n); } });
$("expr").addEventListener("click", () => { if (!$("fnPanel").hidden) { const n = fnAtCaret(); if (n) showFnHelp(n); } });

// ---------- keyboard shortcuts ----------
document.addEventListener("keydown", e => {
  const ctrl = e.ctrlKey || e.metaKey;
  const inField = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") && e.target.id !== "expr";
  if (e.key === "Escape") { closeModals(); $("overlay").classList.remove("show"); return; }
  if (ctrl && e.key.toLowerCase() === "n" && !inField) { e.preventDefault(); newTab(); return; }
  if (ctrl && e.key.toLowerCase() === "w" && !inField) { e.preventDefault(); if (activeId != null) closeTab(activeId); return; }
  if (ctrl && e.key.toLowerCase() === "s") { e.preventDefault(); saveField(); return; }
  if (ctrl && e.key.toLowerCase() === "l" && !inField) { e.preventDefault(); openLinkDlg(); return; }
  if (e.key === "F2" && !inField) { e.preventDefault(); renameActive(); return; }
  if (e.key === "F5" && !inField) { e.preventDefault(); resolve(true); return; }
  if (ctrl && !e.shiftKey && e.key.toLowerCase() === "z" && !inField) { e.preventDefault(); undo(); return; }
  if (ctrl && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z")) && !inField) { e.preventDefault(); redo(); return; }
});

window.addEventListener("beforeunload", saveTabs);

// ---------- init: load settings + remembered tabs ----------
(async () => {
  buildToolbar();
  const r = await get("/api/session");
  if (r.ok) {
    settings = fromServer(r.settings);
    if (!loadTabs()) {
      // first run: seed one tab, preferring the expression the server remembers
      const t = makeTab("expr1", settings.LastExpression || "");
      tabs = [t];
      activeId = t.id;
    }
  }
  applyTheme();
  applyZoom();
  if (tabs.length) showTab(active() || tabs[0]);
  else { renderTabs(); updateToolbarState(); }
  getFunctions().catch(() => {});   // pre-load the function wiki data for the help panel
})();
