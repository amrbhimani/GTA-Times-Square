// Reference screenshots of the JS vehicles showcase for comparing with the Godot showroom:
//   node godot/tools/ref_cars.mjs   -> godot/shots/ref_cars_night.png, ref_cars_midday.png
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { createServer } = await import('vite');
const server = await createServer({ root: ROOT, server: { port: 5199, strictPort: false }, logLevel: 'warn' });
await server.listen();
const base = `http://localhost:${server.config.server.port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
for (const tod of ['night', 'midday']) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto(`${base}/?show=vehicles&noaudio=1&tod=${tod}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000, polling: 500 });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(ROOT, 'godot', 'shots', `ref_cars_${tod}.png`) });
  await page.close();
}
await browser.close(); await server.close();
