'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'search-checker-test-'));

/** Environment that points the app at the mock proxy, with a working login. */
const mockLogin = (proxy) => ({
  WEBSHARE_USERNAME: 'testuser',
  WEBSHARE_PASSWORD: 'secret',
  WEBSHARE_PROXY_HOST: '127.0.0.1',
  WEBSHARE_PROXY_PORT: String(proxy.port),
});

/** Start the real server on a free port. WEBSHARE_* settings come only from `env`. */
async function startApp({ dataDir, env = {} }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // Blank rather than unset, so a developer's own .env is not picked up.
  const clean = { ...process.env };
  for (const k of ['API_KEY', 'USERNAME', 'PASSWORD', 'PROXY_HOST', 'PROXY_PORT', 'ROTATE_TEMPLATE', 'STICKY_TEMPLATE']) clean[`WEBSHARE_${k}`] = '';
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...clean, HOST: '127.0.0.1', APP_PASSWORD: '', IP_LOOKUP_URLS: 'http://ip.test/json', NAV_TIMEOUT_MS: '15000', ...env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 20000);
    child.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
    child.stdout.on('data', (d) => {
      if (!String(d).includes('running')) return;
      clearTimeout(t);
      resolve();
    });
  });

  const get = (p) => fetch(base + p).then((r) => r.json());
  const send = (method) => (p, body = {}) =>
    fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const post = send('POST');

  async function waitFor(id, ms = 60000) {
    const t0 = Date.now();
    for (;;) {
      const job = await get(`/api/jobs/${id}`);
      if (!['queued', 'running'].includes(job.status)) return job;
      if (Date.now() - t0 > ms) throw new Error(`job ${id} timed out in ${job.phase}`);
      await sleep(100);
    }
  }
  /** Run one view to completion. */
  async function view(options) {
    const r = await post('/api/views', options);
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return waitFor(r.body.jobs[0].id);
  }
  async function stop() {
    if (child.exitCode !== null) return;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await exited;
  }
  return { base, get, post, del: send('DELETE'), waitFor, view, stop };
}

module.exports = { startApp, mockLogin, tempDir, sleep };
