import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadCore(storageImpl = null) {
  const store = new Map();
  const localStorage = storageImpl || {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const sandbox = { globalThis: null, console, localStorage };
  sandbox.globalThis = sandbox;
  const coreSrc = fs.readFileSync(path.join(ROOT, "runtime/core.js"), "utf8");
  vm.runInNewContext(coreSrc, sandbox);
  return { core: sandbox.__ReviewAnnotatorCore, store };
}

test("THEME_PALETTES defines all 6 curated palettes with light and dark swatches", () => {
  const { core } = loadCore();
  const ids = Array.from(core.THEME_PALETTES, (p) => p.id);
  assert.deepEqual(ids, ["paper", "ink", "sage", "rose", "amber", "indigo"]);
  for (const pal of core.THEME_PALETTES) {
    assert.ok(pal.label && pal.note, `Palette ${pal.id} missing label or note`);
    assert.equal(pal.lightSwatch.length, 3);
    assert.equal(pal.darkSwatch.length, 3);
  }
});

test("normalizeThemePrefs and resolveThemeMode validate modes, palettes, and defaults", () => {
  const { core } = loadCore();
  assert.deepEqual(
    structuredClone(core.normalizeThemePrefs(null)),
    { mode: "system", palette: "paper", custom: false }
  );
  assert.deepEqual(
    structuredClone(core.normalizeThemePrefs({ mode: "bogus", palette: "nope", custom: true }, { mode: "dark", palette: "sage" })),
    { mode: "dark", palette: "sage", custom: true }
  );
  assert.deepEqual(
    structuredClone(core.normalizeThemePrefs({ mode: "light", palette: "indigo", custom: true })),
    { mode: "light", palette: "indigo", custom: true }
  );

  assert.equal(core.resolveThemeMode("system", false), "light");
  assert.equal(core.resolveThemeMode("system", true), "dark");
  assert.equal(core.resolveThemeMode("light", true), "light");
  assert.equal(core.resolveThemeMode("dark", false), "dark");
});

test("loadThemePrefs / saveThemePrefs / clearThemePrefs persist cleanly and survive storage errors", () => {
  const { core } = loadCore();
  assert.deepEqual(
    structuredClone(core.loadThemePrefs()),
    { mode: "system", palette: "paper", custom: false }
  );
  core.saveThemePrefs(core.THEME_STORAGE_KEY, { mode: "dark", palette: "rose", custom: true });
  assert.deepEqual(
    structuredClone(core.loadThemePrefs()),
    { mode: "dark", palette: "rose", custom: true }
  );
  core.clearThemePrefs();
  assert.deepEqual(
    structuredClone(core.loadThemePrefs()),
    { mode: "system", palette: "paper", custom: false }
  );

  // Sandboxed iframe where localStorage throws SecurityError
  const throwingStorage = {
    getItem: () => { throw new Error("SecurityError"); },
    setItem: () => { throw new Error("SecurityError"); },
    removeItem: () => { throw new Error("SecurityError"); },
  };
  const { core: safeCore } = loadCore(throwingStorage);
  assert.doesNotThrow(() => safeCore.saveThemePrefs(safeCore.THEME_STORAGE_KEY, { mode: "dark", palette: "sage", custom: true }));
  assert.deepEqual(
    structuredClone(safeCore.loadThemePrefs()),
    { mode: "system", palette: "paper", custom: false }
  );
});

test("runtime/styles.css defines all 6 palettes and preserves host CSS-token compatibility", () => {
  const css = fs.readFileSync(path.join(ROOT, "runtime/styles.css"), "utf8");
  for (const id of ["paper", "ink", "sage", "rose", "amber", "indigo"]) {
    assert.ok(css.includes(`[data-rc-palette="${id}"]`), `Missing light palette rule for ${id}`);
    assert.ok(css.includes(`[data-rc-palette="${id}"][data-rc-mode="dark"]`), `Missing dark palette rule for ${id}`);
  }
  // Host tokens are only overridden when data-rc-theme-override="1" is set
  assert.ok(css.includes(':root[data-rc-theme-override="1"]'));
  assert.ok(css.includes("--rc-bg: var(--background, var(--rc-fb-bg))"));
  assert.ok(css.includes("--rc-primary: var(--primary, var(--rc-fb-primary))"));
  // Accessibility and html_render safety
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
  assert.ok(!/\b(?:html|body)\s*\{[^}]*height\s*:\s*100(?:%|vh)/i.test(css));
});
