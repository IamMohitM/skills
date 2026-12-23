import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBridge, waitForFeedback } from "../server/bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, "../examples");

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

async function launchHeadlessChrome(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-chrome-"));
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome failed to start:\n${stderr}`)), 10000);
    proc.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const baseHttp = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  const targets = await (await fetch(`${baseHttp}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  if (!pageTarget || !pageTarget.webSocketDebuggerUrl) {
    throw new Error("Could not find Chrome page target");
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 10000);
      pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async (expression) => {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`JS error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`);
    }
    return res.result ? res.result.value : undefined;
  };

  const waitFor = async (expr, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await evaluate(expr);
      if (val) return val;
      await new Promise((r) => setTimeout(r, 60));
    }
    throw new Error(`waitFor timed out: ${expr}`);
  };

  await send("Page.enable");
  await send("Runtime.enable");

  const close = async () => {
    try {
      ws.close();
    } catch (_) {}
    proc.kill("SIGTERM");
    await new Promise((r) => {
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        r();
      }, 1500);
      proc.once("exit", () => {
        clearTimeout(timer);
        r();
      });
    });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  return { send, evaluate, waitFor, close };
}

const CHROME_BIN = findChromeBinary();

test(
  "E2E Browser: multi-tab workspace switching, SSE background update dot, real <video> frame pin + PNG export, and 390px mobile Light/Dark layout",
  { skip: !CHROME_BIN || typeof WebSocket === "undefined" ? "Headless Chrome or WebSocket unavailable" : false },
  async (t) => {
    // Copy examples into an isolated temp directory so we can safely mutate Tab 1 on disk
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-e2e-"));
    fs.cpSync(EXAMPLES_DIR, workDir, { recursive: true });
    const showcaseFile = path.join(workDir, "showcase.html");
    const apiFile = path.join(workDir, "api-contract.html");

    const bridge = await startBridge({
      artifactPaths: [
        { path: showcaseFile, id: "showcase", label: "Showcase" },
        { path: apiFile, id: "api-contract", label: "API Contract" },
      ],
      mediaRoot: workDir,
      sessionId: "e2e-live",
      defaultFps: 30,
    });

    const chrome = await launchHeadlessChrome(CHROME_BIN);
    t.after(async () => {
      await chrome.close();
      await bridge.close();
      fs.rmSync(workDir, { recursive: true, force: true });
    });

    // 1. Desktop 1280x800: Multi-tab workspace + SSE background tab update
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await chrome.send("Page.navigate", { url: bridge.url });
    await chrome.waitFor(`Boolean(document.querySelector(".ra-tabbar.ra-tabbar-visible") && document.querySelectorAll(".ra-tab").length === 2)`);

    const desktopOverflow = await chrome.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`);
    assert.equal(desktopOverflow, true, "Desktop view should have zero horizontal overflow");

    // Mark a verdict on Tab 1
    await chrome.evaluate(`document.querySelector('[data-verdict-target="rollout-plan"][data-verdict="approve"]').click()`);
    await chrome.waitFor(`document.querySelector('.ra-tab[data-tab-id="showcase"] .ra-tab-count')?.textContent === "1"`);

    // Switch to Tab 2
    await chrome.evaluate(`document.querySelector('.ra-tab[data-tab-id="api-contract"]').click()`);
    await chrome.waitFor(`document.body.textContent.includes("Idempotent Billing Webhook Payload")`);

    // Verify runtime stylesheet & computed chrome styling survive tab switching intact
    const tab2StyleState = await chrome.evaluate(`(() => {
      const rt = document.querySelector("style[data-rc-runtime-style]");
      const toolbar = document.querySelector(".ra-toolbar");
      const tabbar = document.querySelector(".ra-tabbar");
      const vbar = document.querySelector(".ra-verdict-bar");
      return {
        hasRuntimeStyle: Boolean(rt),
        inHead: Boolean(rt && rt.parentNode === document.head),
        toolbarPos: toolbar ? getComputedStyle(toolbar).position : "",
        tabbarPos: tabbar ? getComputedStyle(tabbar).position : "",
        vbarDisplay: vbar ? getComputedStyle(vbar).display : "",
      };
    })()`);
    assert.equal(tab2StyleState.hasRuntimeStyle, true, "Runtime stylesheet must survive tab switch");
    assert.equal(tab2StyleState.inHead, true, "Runtime stylesheet should live in document.head");
    assert.equal(tab2StyleState.toolbarPos, "fixed", "Toolbar must stay fixed after tab switch");
    assert.equal(tab2StyleState.tabbarPos, "sticky", "Tab bar must stay sticky after tab switch");
    assert.equal(tab2StyleState.vbarDisplay, "inline-flex", "Verdict bar must remain styled after tab switch");

    const tab1BadgeStillVisible = await chrome.evaluate(
      `document.querySelector('.ra-tab[data-tab-id="showcase"] .ra-tab-count')?.textContent === "1"`
    );
    assert.equal(tab1BadgeStillVisible, true, "Tab 1 pending count badge should stay visible while viewing Tab 2");

    // Edit Tab 1 on disk while viewing Tab 2 (also inject an XSS probe to verify DOMParser sanitization)
    const updatedShowcase = fs
      .readFileSync(showcaseFile, "utf8")
      .replace(
        "Rollout Strategy &amp; Quota Enforcement",
        'Rollout Strategy v2 (Agent Updated)<img id="xss-probe-img" src="/media/nonexistent.png" onerror="window.__RC_XSS=1"><a id="xss-probe-link" href="javascript:window.__RC_XSS=2">link</a><iframe id="xss-probe-frame" src="about:blank"></iframe><script>window.__RC_XSS=3</script>'
      );
    fs.writeFileSync(showcaseFile, updatedShowcase, "utf8");

    await chrome.waitFor(`Boolean(document.querySelector('.ra-tab[data-tab-id="showcase"] .ra-tab-updated-dot'))`);

    // Switch back to Tab 1 → updated content loads, XSS vectors are stripped, & verdict state persists
    await chrome.evaluate(`document.querySelector('.ra-tab[data-tab-id="showcase"]').click()`);
    await chrome.waitFor(`document.body.textContent.includes("Rollout Strategy v2 (Agent Updated)")`);

    const xssCheck = await chrome.evaluate(`(() => {
      const img = document.getElementById("xss-probe-img");
      const link = document.getElementById("xss-probe-link");
      return {
        xssGlobal: window.__RC_XSS || null,
        imgHasOnerror: img ? img.hasAttribute("onerror") : false,
        linkHasHref: link ? link.hasAttribute("href") : false,
        hasIframe: Boolean(document.getElementById("xss-probe-frame")),
        hasInlineScriptInContent: Boolean(document.querySelector("#ra-content-root script")),
      };
    })()`);
    assert.equal(xssCheck.xssGlobal, null, "Injected scripts/handlers must never execute");
    assert.equal(xssCheck.imgHasOnerror, false, "onerror attribute must be stripped");
    assert.equal(xssCheck.linkHasHref, false, "javascript: href must be stripped");
    assert.equal(xssCheck.hasIframe, false, "iframe elements must be stripped");
    assert.equal(xssCheck.hasInlineScriptInContent, false, "script elements must be stripped");
    const verdictPersisted = await chrome.evaluate(
      `document.querySelector('[data-verdict-target="rollout-plan"][data-verdict="approve"]').classList.contains("ra-active")`
    );
    assert.equal(verdictPersisted, true, "Tab 1 verdict should persist across tab switch");

    // 2. Real <video> Range streaming, frame-accurate pin at 1.00s (frame 31), and PNG export
    await chrome.waitFor(`(() => {
      const v = document.querySelector("video");
      return Boolean(v && v.readyState >= 1 && v.videoWidth === 480 && v.videoHeight === 270);
    })()`, 8000);

    // Seek video to 1.0s and wait for seeked + decoded frame
    await chrome.evaluate(`new Promise((resolve, reject) => {
      const v = document.querySelector("video");
      v.scrollIntoView({ block: "center" });
      const done = () => resolve(true);
      v.addEventListener("seeked", done, { once: true });
      setTimeout(() => reject(new Error("video seek timed out")), 4000);
      v.currentTime = 1.0;
    })`);

    // Enable Pin mode and click center of <video> (well above 44px controls bar)
    const videoBox = await chrome.evaluate(`new Promise((resolve) => {
      const v = document.querySelector("video");
      v.scrollIntoView({ behavior: "instant", block: "center" });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const r = v.getBoundingClientRect();
        resolve({ cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height * 0.4), tagAtPoint: document.elementFromPoint(r.left + r.width / 2, r.top + r.height * 0.4)?.tagName });
      }));
    })`);
    assert.equal(videoBox.tagAtPoint, "VIDEO", `Expected VIDEO at (${videoBox.cx}, ${videoBox.cy}), got ${videoBox.tagAtPoint}`);

    await chrome.evaluate(`document.querySelector(".ra-toolbar button").click()`);
    await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x: videoBox.cx, y: videoBox.cy, button: "left", clickCount: 1 });
    await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: videoBox.cx, y: videoBox.cy, button: "left", clickCount: 1 });

    await chrome.waitFor(`Boolean(document.querySelector(".ra-popover textarea"))`);
    const popTargetText = await chrome.evaluate(`document.querySelector(".ra-pop-target").textContent`);
    assert.ok(popTargetText.includes("frame 31"), `Expected frame 31 in popover target, got: ${popTargetText}`);
    assert.ok(popTargetText.includes("1.00s"), `Expected 1.00s in popover target, got: ${popTargetText}`);

    // Save comment to batch, then scrub video away to 2.4s to prove batch PNG export seeks back accurately!
    await chrome.evaluate(`(() => {
      const ta = document.querySelector(".ra-popover textarea");
      ta.value = "Tighten easing on frame 31 transition.";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      const saveBtn = Array.from(document.querySelectorAll(".ra-popover button")).find((b) => b.textContent.includes("Add to batch"));
      saveBtn.click();
    })()`);
    await chrome.waitFor(`!document.querySelector(".ra-popover")`);

    await chrome.evaluate(`new Promise((resolve) => {
      const v = document.querySelector("video");
      v.addEventListener("seeked", () => resolve(true), { once: true });
      setTimeout(() => resolve(true), 2000);
      v.currentTime = 2.4;
    })`);

    // Arm waiter and click Send to Agent
    const waitPromise = waitForFeedback({ sessionId: "e2e-live", stateDir: bridge.stateDir, timeoutMs: 8000 });
    await chrome.evaluate(`document.querySelector(".ra-toolbar .ra-btn-primary").click()`);

    const feedback = await waitPromise;
    assert.ok(feedback, "Expected feedback payload from Send to Agent");
    assert.equal(feedback.tabId, "showcase");
    assert.ok(feedback.markdown.includes("Tab: Showcase (`showcase`)"));
    assert.ok(feedback.markdown.includes("frame 31 (1.00s)"));
    assert.ok(feedback.markdown.includes("Tighten easing on frame 31 transition."));
    assert.equal(feedback.savedPngs.length, 1, "Expected 1 annotated video frame PNG export");

    const exportedPngPath = feedback.savedPngs[0];
    assert.ok(path.basename(exportedPngPath).includes("frame-31"), `Expected frame-31 in PNG filename: ${exportedPngPath}`);
    const pngBytes = fs.readFileSync(exportedPngPath);
    assert.ok(pngBytes.length > 2000, `Expected non-empty rasterized video frame PNG, got ${pngBytes.length} bytes`);
    assert.deepEqual(
      Array.from(pngBytes.subarray(0, 8)),
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      "Exported file must have valid PNG magic header"
    );

    // 3. Mobile 390x844 layout & Light/Dark theme bottom-sheet ergonomics
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 150));

    for (const mode of ["light", "dark"]) {
      await chrome.evaluate(`(() => {
        document.querySelector(".ra-theme-trigger").click();
        const btn = document.querySelector('.ra-mode-btn[data-mode="${mode}"]');
        if (btn) btn.click();
      })()`);
      await new Promise((r) => setTimeout(r, 120));
      const mobileMetrics = await chrome.evaluate(`(() => {
        const pop = document.querySelector(".ra-theme-popover");
        const bar = document.querySelector(".ra-tabbar");
        const dock = document.querySelector(".ra-toolbar");
        return {
          mode: document.documentElement.getAttribute("data-rc-mode"),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          tabBarVisible: bar ? getComputedStyle(bar).display !== "none" : false,
          dockWidth: dock ? Math.round(dock.getBoundingClientRect().width) : 0,
          popoverOpen: pop ? pop.classList.contains("ra-open") : false,
        };
      })()`);
      assert.equal(mobileMetrics.mode, mode);
      assert.ok(
        mobileMetrics.scrollWidth <= mobileMetrics.innerWidth,
        `Mobile ${mode} overflow: scrollWidth=${mobileMetrics.scrollWidth} > innerWidth=${mobileMetrics.innerWidth}`
      );
      assert.equal(mobileMetrics.tabBarVisible, true);
      assert.equal(mobileMetrics.popoverOpen, true);
      assert.ok(mobileMetrics.dockWidth >= 380, `Expected full-width mobile bottom dock, got ${mobileMetrics.dockWidth}px`);
      // Close popover before next mode
      await chrome.evaluate(`document.querySelector(".ra-theme-trigger").click()`);
    }
  }
);
