const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

function loadRenderer(name, imports = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, require: (name) => imports[name] || require(name) });
  return exports;
}
const helpers = loadRenderer("password-strength.ts");
const { passwordFeedback, passwordStrength } = helpers;

test("common passwords stay weak after predictable decorations and substitutions", () => {
  for (const value of ["P@ssword123!", "4dm1n2026!", "Welcome2026!", "123password!", "correct horse battery staple", "c0rrect h0rse battery staple"]) {
    const advice = passwordFeedback(value);
    assert.equal(advice.rating.level, "weak");
    assert.match(advice.message, /common/i);
    assert.match(advice.guidance, /unrelated/i);
  }
});

test("sequence and repetition advice identifies what to change, including cosmetic padding", () => {
  for (const value of ["Ab12".repeat(6), "violet violet violet violet", "abcdefgh".repeat(2000) + "!"]) {
    const advice = passwordFeedback(value);
    assert.equal(advice.rating.level, "weak");
    assert.match(advice.message, /repeat/i);
  }
  for (const value of ["9876543210!", "abcdefghijklmnop!", "asdfghjkl123!"]) {
    const advice = passwordFeedback(value);
    assert.equal(advice.rating.level, "weak");
    assert.match(advice.message, /sequence/i);
  }
});

test("length and distinct words help without requiring capitals, digits or symbols", () => {
  assert.equal(passwordFeedback("Maple7!Bird").rating.level, "fair");
  assert.match(passwordFeedback("Maple7!Bird").guidance, /another unrelated word/i);
  for (const value of ["violet harbor lantern meadow", "sunshine harbor lantern meadow", "fjordvelvetcobaltharbor"]) {
    assert.equal(passwordFeedback(value).rating.level, "strong");
  }
  assert.match(passwordFeedback("violet harbor lantern meadow").guidance, /quotations/i);
});

test("Unicode analysis respects code points and does not turn a short number suffix into the whole password", () => {
  assert.match(passwordFeedback("🔐🌿🪶🌊🪨").message, /short/i);
  assert.equal(passwordFeedback("بنفسج ميناء مصباح مرج 1234").rating.level, "strong");
  assert.equal(passwordFeedback("Ｐａｓｓｗｏｒｄ１２３！").rating.level, "weak");
});

test("empty advice and the rating-only API retain their contract", () => {
  assert.deepEqual({ ...passwordStrength("") }, { level: "empty", label: "Not rated", score: 0 });
  assert.deepEqual({ ...passwordStrength("Maple7!Bird") }, { level: "fair", label: "Fair", score: 2 });
  assert.equal(passwordFeedback("").rating.level, "empty");
  const { validateVault } = loadRenderer("vaultValidation.ts");
  assert.equal(Object.keys(validateVault({
    type: "standard", name: "Advisory fixture", capacity: "1", primary: "aaaaaaaaaaaaaaaaaaaa", primaryConfirm: "aaaaaaaaaaaaaaaaaaaa",
    hidden: "", hiddenConfirm: "", recovery: true, separation: false,
  }, 3)).length, 0, "weak advice must not become a password acceptance rule");
});

test("feedback handles large pasted Unicode and punctuation without backtracking patterns", { timeout: 3000 }, () => {
  assert.equal(passwordFeedback("شمس قمر بحر نهر ".repeat(10000)).rating.level, "weak");
  assert.equal(passwordFeedback("a" + "!".repeat(100000) + "b").rating.level, "weak");
});

test("rendered advisory status contains useful advice, three hidden bars and no password", () => {
  const { PasswordStrength } = loadRenderer("PasswordStrength.tsx", { "./password-strength": helpers });
  const value = "PrivateFixtureWord2026!";
  const html = renderToStaticMarkup(React.createElement(PasswordStrength, { value, id: "fixture-advice" }));
  assert.match(html, /id="fixture-advice"/);
  assert.match(html, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(html, /password-strength-guidance/);
  assert.match(html, /<span>Password strength:<\/span> <strong class="password-strength-rating">Strong<\/strong>/);
  assert.match(html, /password-strength-track" aria-hidden="true"/);
  assert.equal((html.match(/class="is-active"/g) || []).length, 3);
  assert.match(html, new RegExp(passwordFeedback(value).message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(html.includes(passwordFeedback(value).guidance), false);
  assert.doesNotMatch(html, /Advisory only|No breach check|guarantee/);
  assert.equal(html.includes(value), false);
});
