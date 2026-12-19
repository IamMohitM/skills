#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAnnotatorSnippet, loadRuntimeAssets } from "../server/inject.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, "../dist");

fs.mkdirSync(DIST_DIR, { recursive: true });

const snippet = buildAnnotatorSnippet();
const bundlePath = path.join(DIST_DIR, "annotator.bundle.html");
fs.writeFileSync(bundlePath, snippet + "\n", "utf8");

const { css, js } = loadRuntimeAssets();
fs.writeFileSync(path.join(DIST_DIR, "runtime.css"), css, "utf8");
fs.writeFileSync(path.join(DIST_DIR, "runtime.js"), js, "utf8");

const kb = (Buffer.byteLength(snippet, "utf8") / 1024).toFixed(1);
console.log(`Built ${path.relative(process.cwd(), bundlePath)} (${kb} KB)`);
