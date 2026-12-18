// Unit tests for the pure expression logic in wwwroot/js/zeldaweb.js.
//
//   node tests/js-logic.test.js
//
// The functions under test are extracted from the shipped script by brace
// matching, so the tests always run against the real code, not a copy.
// Only DOM-free pure functions can be tested this way; anything touching
// the editor or the API is verified manually (see README "Build & run").

const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(
  path.join(__dirname, "..", "wwwroot", "js", "zeldaweb.js"),
  "utf8"
);

// Extract `function NAME(...) { ... }` by counting braces. Safe for the
// functions tested here because none of them contain { or } inside string
// or regex literals.
function extractFn(name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) throw new Error("function " + name + " not found in zeldaweb.js");
  let i = src.indexOf("{", start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces in function " + name);
}

eval(extractFn("stripComments"));
eval(extractFn("isUnsafeExpr"));
eval(extractFn("isSameExpr"));
eval(extractFn("fixEntities"));
eval(extractFn("fixWhitespace"));
eval(extractFn("parseColor"));
eval(extractFn("elFontToHTML"));
eval(extractFn("fixFont"));

let pass = 0, fail = 0;
function check(desc, got, want) {
  if (got === want) pass++;
  else {
    fail++;
    console.error("FAIL: " + desc + " - want " + want + ", got " + got);
  }
}

// ---------------------------------------------------------------------------
// stripComments - port of Util.StripComments (Zelda/Util/Util.cs:33).
// Strips only WHOLE lines that start with ## (regex ^##.*$, Multiline);
// a mid-line ## is not a comment.
// ---------------------------------------------------------------------------
check("strip: no ## passthrough", stripComments("[Artist]"), "[Artist]");
check("strip: whole-line comment removed", stripComments("## note\n[A]"), "[A]");
check("strip: comment line + newline removed", stripComments("## note\r\n[A]"), "[A]");
check("strip: mid-line ## kept", stripComments("[A] ## note"), "[A] ## note");
// the \r?\n? consumes the newline AFTER a comment line; a trailing comment
// line has none, so the newline before it survives -> "[B]\n" (same in C#)
check("strip: only leading ## lines", stripComments("## a\n[B]\n## c"), "[B]\n");

// ---------------------------------------------------------------------------
// isUnsafeExpr - port of ExpressionTab.isUnsafeExpression()
// (Zelda/GUI/ExpressionTab.cs:160): comments stripped, then unanchored
// case-insensitive match of setField\( / shellRun\( . The pattern has no word
// boundary, so ListSetField( is flagged there too - faithfully reproduced.
// ---------------------------------------------------------------------------
check("unsafe: SetField(", isUnsafeExpr('SetField([Artist],"x")'), true);
check("unsafe: lowercase", isUnsafeExpr("setfield([X],1)"), true);
check("unsafe: uppercase", isUnsafeExpr("SETFIELD([X],1)"), true);
check("unsafe: ShellRun(", isUnsafeExpr('ShellRun("cmd")'), true);
check("unsafe: shellrun lowercase", isUnsafeExpr("shellrun(1)"), true);
check("safe: plain expression", isUnsafeExpr("[Artist] - [Title]"), false);
check("safe: SetField2 is not SetField(", isUnsafeExpr("SetField2([X],1)"), false);
check("safe: [SetField Name] no paren", isUnsafeExpr("[SetField Name]"), false);
check("safe: commented out", isUnsafeExpr("## SetField([X],1)\n[Artist]"), false);
check("unsafe: after comment line", isUnsafeExpr("## comment\r\nSetField([X],1)"), true);
check("unsafe: substring in ListSetField( (C# regex has no boundary)", isUnsafeExpr("ListSetField([X])"), true);
check("safe: empty", isUnsafeExpr(""), false);

// ---------------------------------------------------------------------------
// isSameExpr - port of Util.isSameExpression (Zelda/Util/Util.cs:18), the
// comparison ExpressionTab uses for isSaved (ExpressionTab.cs:176). Drives
// the green/red linked-tab marker and the unsaved-change confirmations.
//
// NOTE: both sides are Trim()ed, so trailing whitespace/newlines do NOT count
// as changes - typing a space or Enter at the END of an expression leaves the
// tab green, exactly like the Windows app. This is intentional.
// ---------------------------------------------------------------------------
check("same: identical", isSameExpr("[Artist]", "[Artist]"), true);
check("same: trailing space trimmed", isSameExpr("[Artist] ", "[Artist]"), true);
check("same: trailing newline (Enter at end) trimmed", isSameExpr("[Artist]\n", "[Artist]"), true);
check("same: trailing CRLF trimmed", isSameExpr("[Artist]\r\n", "[Artist]"), true);
check("same: comment line ignored", isSameExpr("SetField([X],1)\n## note", "SetField([X],1)"), true);
check("same: comments + CRLF", isSameExpr("## c\r\n[A]\r\n## d", "[A]"), true);
check("same: CRLF normalized", isSameExpr("[A]\r\n[B]", "[A]\n[B]"), true);
check("same: [Field, 1] unformatted flag", isSameExpr("[Field, 1]", "[Field]"), true);
check("same: [Field,1] no space", isSameExpr("[Field,1]", "[Field]"), true);
check("diff: only one side normalizes", isSameExpr("[Foo, 1]", "[Foo, 2]"), false);
check("diff: different fields", isSameExpr("[Artist]", "[Title]"), false);
check("diff: order matters", isSameExpr("[A]\n[B]", "[B]\n[A]"), false);
check("diff: mid-line ## is NOT a comment", isSameExpr("[A] ## x", "[A]"), false);
check("same: empty", isSameExpr("", ""), true);
check("same: null-safe", isSameExpr(null, ""), true);

// ---------------------------------------------------------------------------
// Result rendering pipeline - port of ZeldaUI.getHTML()
// (Zelda/GUI/ZeldaUI.cs:649): fixWhitespace -> \n -> <br> -> fixFont -> fixImg
// (fixImg = rewriteImgs, DOM-bound, verified manually). The \n -> <br> step is
// what preserves newlines: without it the browser collapses them and
// "[name]\n\n[name]" renders on one line (the reported bug).
// ---------------------------------------------------------------------------
check("entities: double space -> nbsp", fixEntities("a  b"), "a&nbsp;&nbsp;b");
check("entities: triple space", fixEntities("a   b"), "a&nbsp;&nbsp; b");
check("entities: stray brackets escaped", fixEntities("a < b > c"), "a &lt; b &gt; c");
check("entities: plain text untouched", fixEntities("abc"), "abc");

check("whitespace: b tag preserved", fixWhitespace("<b>bold</b>"), "<b>bold</b>");
check("whitespace: font tag with attrs preserved", fixWhitespace('<font color="#ff0000">x</font>'), '<font color="#ff0000">x</font>');
check("whitespace: img tag preserved", fixWhitespace('<img src="a.png" size="10x20">'), '<img src="a.png" size="10x20">');
check("whitespace: br preserved", fixWhitespace("a<br>b"), "a<br>b");
check("whitespace: stray bracket outside tags escaped", fixWhitespace("a < b"), "a &lt; b");
check("whitespace: unlisted tag escaped", fixWhitespace("<a href=x>y</a>"), "&lt;a href=x&gt;y&lt;/a&gt;");

check("color: 6-digit", parseColor("FF0000"), "#FF0000");
check("color: left-padded like ELFont (not CSS shorthand)", parseColor("F00"), "#000F00");
check("color: invalid throws (like Color.FromArgb)", (function () { try { parseColor("zzzzzz"); return false; } catch (e) { return true; } })(), true);

check("font: color attr", elFontToHTML('<font color="#FF0000">'), '<span style=" color: #FF0000;">');
check("font: size attr", elFontToHTML("<font size=150>"), '<span style=" font-size: 150%;">');
check("font: alpha attr", elFontToHTML("<font alpha=50%>"), '<span style=" opacity: 0.5;">');
check("font: face attr", elFontToHTML('<font face="Arial">'), "<span style=\" font-family: 'Arial';\">");
check("font: no attrs -> empty style", elFontToHTML("<font>"), '<span style="">');

check("fixFont: lowercase closing tag", fixFont("x</font>y"), "x</span>y");
check("fixFont: uppercase closing tag untouched (Windows ordinal Replace)", fixFont("x</FONT>y"), "x</FONT>y");
check("fixFont: opening tag converted", fixFont("<font size=150>big</font>"), '<span style=" font-size: 150%;">big</span>');

// The reported bug: "[name]\n\n[name]" must render with line breaks, not spaces.
function renderPipeline(html) {
  return fixFont(fixWhitespace(html).replace(/\n/g, "<br>\n"));
}
check("pipeline: newlines become <br>", renderPipeline("[name]\n\n[name]"), "[name]<br>\n<br>\n[name]");
check("pipeline: safe-mode placeholder text", renderPipeline("*** Safe Mode ***\r\n\r\nPress F5 for manual evaluation"), "*** Safe Mode ***\r<br>\n\r<br>\nPress F5 for manual evaluation");
check("pipeline: font tag converted after <br> insert", renderPipeline('<font color="#FF0000">x</font>\n[y]'), '<span style=" color: #FF0000;">x</span><br>\n[y]');

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);