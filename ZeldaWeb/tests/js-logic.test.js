// Unit tests for the pure expression logic embedded in wwwroot/index.html.
//
//   node tests/js-logic.test.js
//
// The functions under test are extracted from the shipped HTML by brace
// matching, so the tests always run against the real code, not a copy.
// Only DOM-free pure functions can be tested this way; anything touching
// the editor or the API is verified manually (see README "Build & run").

const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(
  path.join(__dirname, "..", "wwwroot", "index.html"),
  "utf8"
);

// Extract `function NAME(...) { ... }` by counting braces. Safe for the
// functions tested here because none of them contain { or } inside string
// or regex literals.
function extractFn(name) {
  const start = html.indexOf("function " + name + "(");
  if (start < 0) throw new Error("function " + name + " not found in index.html");
  let i = html.indexOf("{", start);
  let depth = 0;
  for (; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces in function " + name);
}

eval(extractFn("stripComments"));
eval(extractFn("isUnsafeExpr"));
eval(extractFn("isSameExpr"));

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

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);