'use strict';

// Logins that come from .env / the environment rather than the Settings screen.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');
const { startMockWebshare } = require('./mock-webshare');
const { startApp, mockLogin, tempDir } = require('./helpers');

let proxy;
let api;
let apiBase;
const apiCalls = [];

before(async () => {
  proxy = await startMockWebshare();
  api = http.createServer((req, res) => {
    apiCalls.push({ url: req.url, auth: req.headers.authorization });
    const ok = req.headers.authorization === 'Token good-key';
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? { username: 'apiuser', password: 'secret', countries: { US: 5, DE: 2 } } : { detail: 'Invalid token.' }));
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  apiBase = `http://127.0.0.1:${api.address().port}`;
});
after(async () => {
  await proxy.close();
  await new Promise((r) => api.close(r));
});

async function withApp(t, env, dataDir = tempDir()) {
  const app = await startApp({ dataDir, env });
  t.after(async () => {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { app, dataDir };
}
const keyEnv = (key) => ({ ...mockLogin(proxy), WEBSHARE_USERNAME: '', WEBSHARE_PASSWORD: '', WEBSHARE_API_KEY: key, WEBSHARE_API_BASE: apiBase });

test('an API key in the environment is enough to connect', async (t) => {
  apiCalls.length = 0;
  const { app, dataDir } = await withApp(t, keyEnv('good-key'));
  const { settings, credentialsError } = await app.get('/api/status');
  assert.equal(credentialsError, null);
  assert.equal(settings.configured, true);
  assert.equal(settings.username, 'apiuser');
  assert.deepEqual(settings.planCountries.map((c) => c.code), ['US', 'DE']);

  const job = await app.view({ url: 'http://site.test/', countries: ['DE'], ipMode: 'rotate' });
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  assert.ok(proxy.usernames.includes('apiuser-DE-rotate'));
  assert.deepEqual(apiCalls, [{ url: '/proxy/config/', auth: 'Token good-key' }], 'fetched once');
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false, 'login is not written to disk');
});

test('a rejected API key in the environment is explained', async (t) => {
  const { app } = await withApp(t, keyEnv('bad-key'));
  const status = await app.get('/api/status');
  assert.equal(status.settings.configured, false);
  assert.match(status.credentialsError, /rejected the API key/);
  const r = await app.post('/api/views', { url: 'http://site.test/' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /rejected the API key/);
});

test('Disconnect stops using a login from the environment, also after a restart', async (t) => {
  for (const env of [mockLogin(proxy), keyEnv('good-key')]) {
    const dataDir = tempDir();
    const first = await startApp({ dataDir, env });
    try {
      assert.equal((await first.get('/api/status')).settings.configured, true);
      const { settings } = (await first.post('/api/settings', { clear: true })).body;
      assert.equal(settings.configured, false);
      assert.equal(settings.envLoginIgnored, true);
      assert.equal((await first.post('/api/views', { url: 'http://site.test/' })).body.code, 'NOT_CONFIGURED');
    } finally {
      await first.stop();
    }
    const { app } = await withApp(t, env, dataDir);
    assert.equal((await app.get('/api/status')).settings.configured, false, 'still disconnected');

    await app.post('/api/settings', { useEnvLogin: true });
    const { settings } = await app.get('/api/status');
    assert.equal(settings.configured, true, 'can be turned back on');
    assert.equal(settings.envLoginIgnored, false);
  }
});

test('Disconnect and "Use login from .env" work from the Settings screen', async (t) => {
  const { app } = await withApp(t, mockLogin(proxy));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto(app.base);
  await page.waitForSelector('#connBtn.ok');
  await page.click('#settingsBtn');
  assert.equal(await page.isVisible('#useEnvBtn'), false);
  await page.click('#disconnectBtn');
  await page.waitForSelector('#connBtn.warn');
  await page.click('#settingsBtn');
  await page.click('#useEnvBtn');
  await page.waitForSelector('.test-result.ok');
  assert.equal(await page.isVisible('#useEnvBtn'), false);
  assert.equal(await page.isVisible('#disconnectBtn'), true);
});
