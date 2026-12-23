'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { startMockWebshare } = require('./mock-webshare');
const { startApp, mockLogin, tempDir, sleep } = require('./helpers');

const dataDir = tempDir();
let proxy;
let app;

before(async () => {
  proxy = await startMockWebshare();
  app = await startApp({ dataDir, env: mockLogin(proxy) });
});
after(async () => {
  await app.stop();
  await proxy.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('a healthy page that embeds bot-protection scripts is not treated as blocked', async () => {
  for (const url of ['http://shop.test/turnstile', 'http://shop.test/datadome']) {
    const job = await app.view({ url, retries: 2 });
    assert.equal(job.result.blocked, null, url);
    assert.equal(job.result.attempts, 1, url);
  }
});

test('bandwidth covers every attempt, not just the last', async () => {
  const single = await app.view({ url: 'http://blocked.test/', retries: 0 });
  const triple = await app.view({ url: 'http://blocked.test/', retries: 2 });
  assert.equal(triple.result.attempts, 3);
  assert.ok(single.result.bytes > 0);
  const ratio = triple.result.bytes / single.result.bytes;
  assert.ok(ratio > 2.8 && ratio < 3.2, `expected about 3x, got ${ratio}`);
  assert.equal(triple.bytes, triple.result.bytes);
});

test('the Text and HTML tabs still have content when a view is reopened', async () => {
  const job = await app.view({ url: 'http://site.test/' });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage();
    await page.goto(app.base);
    for (const [tab, body, expected] of [['text', '#textBody', 'Hello from the mock site'], ['source', '#sourceBody', '<h1>Hello from the mock site']]) {
      for (const visit of ['first', 'second']) {
        await page.locator('.history-list li').first().click();
        await page.click(`[data-tab="${tab}"]`);
        await page.waitForFunction(([sel, text]) => document.querySelector(sel).textContent.includes(text), [body, expected], { timeout: 5000 }).catch(() => {
          throw new Error(`${tab} tab is empty on the ${visit} visit`);
        });
        await page.click('#viewerClose');
      }
    }
  } finally {
    await browser.close();
  }
  assert.equal(job.status, 'done');
});

// Last: restarts the app.
test('a view deleted while running stays deleted after a restart', async () => {
  const kept = await app.view({ url: 'http://site.test/' });
  const { body } = await app.post('/api/views', { url: 'http://slow.test/' });
  const id = body.jobs[0].id;
  const dir = path.join(dataDir, 'results', id);
  for (let i = 0; !proxy.hosts.includes('slow.test') && i < 100; i++) await sleep(50);
  assert.equal((await app.get(`/api/jobs/${id}`)).status, 'running');

  await app.del(`/api/jobs/${id}`);
  await sleep(1500); // let the cancelled run wind down
  assert.equal(fs.existsSync(dir), false, 'files removed');

  await app.stop();
  app = await startApp({ dataDir, env: mockLogin(proxy) });
  const ids = (await app.get('/api/jobs')).jobs.map((j) => j.id);
  assert.ok(!ids.includes(id), 'deleted view must not come back');
  assert.ok(ids.includes(kept.id), 'other views are kept');
});
