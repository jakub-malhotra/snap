import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_OUT_DIR =
  '/home/jakub/snap/antigravity-cli/common/.gemini/antigravity-cli/brain/ee0ef42c-9ddb-4f08-942a-0a0448724fdc';
const SCREENSHOT_DIR = process.env.SNAP_SCREENSHOT_DIR || DEFAULT_OUT_DIR;

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function checkPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 5173;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`);
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    }
  });
}

async function waitFrames(page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0;
        const step = () => {
          i++;
          if (i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

const consoleErrors = [];
const pageErrors = [];
const webglErrors = [];
const WEBGL_ERR_RE = /webgl|shader|program|gl_invalid|context lost|three\.webgl/i;

const port = (await checkPortFree(5173)) ? 5173 : await getFreePort();
const url = `http://127.0.0.1:${port}/`;

let viteProc = null;
let browser = null;

try {
  console.log(`Starting Vite dev server on ${url}...`);
  viteProc = spawn(
    'npx',
    ['vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );

  let viteLog = '';
  viteProc.stdout.on('data', (d) => {
    viteLog += d.toString();
  });
  viteProc.stderr.on('data', (d) => {
    viteLog += d.toString();
  });

  await waitForServer(url, 20000);
  console.log('Vite server ready.');

  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
    ],
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    const text = msg.text();
    const type = msg.type();
    if (type === 'error') {
      consoleErrors.push(text);
      if (WEBGL_ERR_RE.test(text)) {
        webglErrors.push(text);
      }
    } else if (type === 'warning' && WEBGL_ERR_RE.test(text)) {
      webglErrors.push(`[warn] ${text}`);
    }
  });

  page.on('pageerror', (err) => {
    const text = err.stack || err.message || String(err);
    pageErrors.push(text);
    if (WEBGL_ERR_RE.test(text)) {
      webglErrors.push(text);
    }
  });

  // 1. Open app URL & verify Main Menu
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__SNAP_DEBUG__), { timeout: 15000 });
  await waitFrames(page, 6);

  const menuCheck = await page.evaluate(() => ({
    screen: window.__SNAP_DEBUG__.screen,
    canvasStats: window.__SNAP_DEBUG__.getCanvasStats(),
  }));
  assert.equal(menuCheck.screen, 'menu', `Expected screen 'menu', got '${menuCheck.screen}'`);
  assert.equal(
    menuCheck.canvasStats.nonBlank,
    true,
    `Expected non-blank canvas, got ${JSON.stringify(menuCheck.canvasStats)}`,
  );
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'menu.png'), fullPage: false });
  console.log('✓ Main Menu verified and menu.png saved', menuCheck.canvasStats);

  // 2. Click Killhouse mode & verify HUD + firing
  await page.click('[data-testid="mode-killhouse"]');
  await page.waitForFunction(
    () => window.__SNAP_DEBUG__.screen === 'playing' && window.__SNAP_DEBUG__.mode === 'killhouse',
    { timeout: 10000 },
  );
  await waitFrames(page, 5);

  await page.locator('[data-testid="hud"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[data-testid="hud-timer"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[data-testid="crosshair"]').waitFor({ state: 'visible', timeout: 5000 });

  const khAmmoBefore = (await page.locator('[data-testid="hud-ammo"]').innerText()).trim();
  assert.equal(khAmmoBefore, '15 / 15', `Expected Killhouse ammo '15 / 15', got '${khAmmoBefore}'`);

  // Ensure clicking canvas / attempting pointer lock does not crash
  await page.evaluate(() => {
    const c = document.getElementById('game-canvas');
    if (c && c.requestPointerLock) {
      Promise.resolve(c.requestPointerLock()).catch(() => {});
    }
  });
  await waitFrames(page, 2);

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'killhouse.png'), fullPage: false });

  const khFire = await page.evaluate(() => {
    const before = window.__SNAP_DEBUG__.ammo;
    const fired = window.__SNAP_DEBUG__.simulateFire();
    const after = window.__SNAP_DEBUG__.ammo;
    return { before, fired, after };
  });
  assert.equal(khFire.fired, true, 'Expected simulateFire() to return true in Killhouse');
  assert.equal(khFire.before, 15, `Expected ammo before=15, got ${khFire.before}`);
  assert.equal(khFire.after, 14, `Expected ammo after=14, got ${khFire.after}`);
  await waitFrames(page, 2);
  const khAmmoAfter = (await page.locator('[data-testid="hud-ammo"]').innerText()).trim();
  assert.equal(khAmmoAfter, '14 / 15', `Expected Killhouse HUD ammo '14 / 15', got '${khAmmoAfter}'`);
  console.log('✓ Killhouse mode verified (HUD, fire 15->14) and killhouse.png saved');

  // 3. Pause menu + live settings update + return to menu
  await page.evaluate(() => window.__SNAP_DEBUG__.setPause(true));
  await page.waitForFunction(() => window.__SNAP_DEBUG__.screen === 'paused', { timeout: 5000 });
  await page.locator('[data-testid="pause-menu"]').waitFor({ state: 'visible', timeout: 5000 });

  await page.locator('[data-testid="slider-sensitivity"]').evaluate((el) => {
    el.value = '1.85';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('[data-testid="slider-fov"]').evaluate((el) => {
    el.value = '102';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFrames(page, 2);

  const updatedSettings = await page.evaluate(() => window.__SNAP_DEBUG__.settings);
  assert.ok(
    Math.abs(updatedSettings.sensitivity - 1.85) < 0.01,
    `Expected sensitivity 1.85, got ${updatedSettings.sensitivity}`,
  );
  assert.equal(updatedSettings.fov, 102, `Expected fov 102, got ${updatedSettings.fov}`);

  await page.click('[data-testid="btn-menu"]');
  await page.waitForFunction(() => window.__SNAP_DEBUG__.screen === 'menu', { timeout: 5000 });
  await waitFrames(page, 3);
  console.log('✓ Pause menu & live settings verified', updatedSettings);

  // 4. Gauntlet mode + HUD + sniper ADS scope + firing
  await page.click('[data-testid="mode-gauntlet"]');
  await page.waitForFunction(
    () => window.__SNAP_DEBUG__.screen === 'playing' && window.__SNAP_DEBUG__.mode === 'gauntlet',
    { timeout: 10000 },
  );
  await waitFrames(page, 6);

  const pillText = (await page.locator('[data-testid="hud-mode-pill"]').innerText()).trim();
  assert.ok(
    pillText.includes('WAVE 01'),
    `Expected hud-mode-pill to contain 'WAVE 01', got '${pillText}'`,
  );
  const gAmmoBefore = (await page.locator('[data-testid="hud-ammo"]').innerText()).trim();
  assert.equal(gAmmoBefore, '5 / 5', `Expected Gauntlet ammo '5 / 5', got '${gAmmoBefore}'`);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'gauntlet.png'), fullPage: false });
  console.log('✓ Gauntlet mode verified and gauntlet.png saved', { pillText, gAmmoBefore });

  // ADS scope
  await page.evaluate(() => window.__SNAP_DEBUG__.setAds(true));
  await page.waitForFunction(() => window.__SNAP_DEBUG__.scopeAlpha > 0.8, { timeout: 15000 });
  await waitFrames(page, 3);
  await page.locator('[data-testid="sniper-scope"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sniper_scope.png'), fullPage: false });

  const gFire = await page.evaluate(() => {
    const before = window.__SNAP_DEBUG__.ammo;
    const fired = window.__SNAP_DEBUG__.simulateFire();
    const after = window.__SNAP_DEBUG__.ammo;
    const scopeAlpha = window.__SNAP_DEBUG__.scopeAlpha;
    return { before, fired, after, scopeAlpha };
  });
  assert.equal(gFire.fired, true, 'Expected simulateFire() to return true in Gauntlet');
  assert.equal(gFire.before, 5, `Expected Gauntlet ammo before=5, got ${gFire.before}`);
  assert.equal(gFire.after, 4, `Expected Gauntlet ammo after=4, got ${gFire.after}`);
  await waitFrames(page, 2);
  console.log('✓ Sniper scope verified (5->4) and sniper_scope.png saved', gFire);

  // Release ADS and accumulate enough frames for highlight replay buffer (needs >= 12 frames)
  await page.evaluate(() => window.__SNAP_DEBUG__.setAds(false));
  const replayStarted = await page
    .waitForFunction(() => window.__SNAP_DEBUG__.triggerReplay() === true, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  assert.equal(replayStarted, true, 'Expected triggerReplay() to return true');

  await page.waitForFunction(() => window.__SNAP_DEBUG__.screen === 'replay', { timeout: 5000 });
  await page.locator('[data-testid="replay-overlay"]').waitFor({ state: 'visible', timeout: 5000 });
  await waitFrames(page, 4);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'replay.png'), fullPage: false });

  // Skip replay and confirm clean transition back to playing or summary
  await page.evaluate(() => window.__SNAP_DEBUG__.skipReplay());
  await page.waitForFunction(
    () => window.__SNAP_DEBUG__.screen === 'playing' || window.__SNAP_DEBUG__.screen === 'summary',
    { timeout: 5000 },
  );
  const afterSkipScreen = await page.evaluate(() => window.__SNAP_DEBUG__.screen);
  console.log(`✓ Replay verified and replay.png saved (skipped -> ${afterSkipScreen})`);

  // Assert zero errors across entire session
  assert.equal(
    consoleErrors.length,
    0,
    `Expected 0 console.error messages, got ${consoleErrors.length}:\n${consoleErrors.join('\n')}`,
  );
  assert.equal(
    pageErrors.length,
    0,
    `Expected 0 pageerror exceptions, got ${pageErrors.length}:\n${pageErrors.join('\n')}`,
  );
  assert.equal(
    webglErrors.length,
    0,
    `Expected 0 WebGL errors, got ${webglErrors.length}:\n${webglErrors.join('\n')}`,
  );

  console.log('ALL BROWSER VERIFICATION CHECKS PASSED (0 console, 0 page, 0 WebGL errors).');
  if (!viteLog.includes('ready')) {
    console.log('Vite log note:', viteLog.slice(0, 300));
  }
} finally {
  if (browser) {
    await browser.close().catch(() => {});
  }
  if (viteProc) {
    await stopProcess(viteProc);
  }
}
