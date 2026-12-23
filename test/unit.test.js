'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderTemplate } = require('../src/webshare');
const { classifyError, classifyBlock } = require('../src/viewer');

test('username templates', () => {
  const t = '{user}[-{country}]-rotate';
  assert.equal(renderTemplate(t, { user: 'abc', country: '' }), 'abc-rotate');
  assert.equal(renderTemplate(t, { user: 'abc', country: 'US' }), 'abc-US-rotate');
  assert.equal(renderTemplate('{user}[-{country}]-{session}', { user: 'abc', country: 'DE', session: '42' }), 'abc-DE-42');
  assert.equal(renderTemplate('{user}[-country-{country}][-session-{session}]', { user: 'abc', session: '9' }), 'abc-session-9');
});

test('error classification', () => {
  assert.equal(classifyError(new Error('net::ERR_TUNNEL_CONNECTION_FAILED at x')).retry, true);
  assert.equal(classifyError(new Error('page.goto: Timeout 45000ms exceeded.')).code, 'TIMEOUT');
  assert.equal(classifyError(new Error('net::ERR_INVALID_AUTH_CREDENTIALS')).retry, false);
  assert.equal(classifyError(new Error('net::ERR_NAME_NOT_RESOLVED')).code, 'DNS');
});

test('block detection: real challenge pages', () => {
  const long = 'word '.repeat(200);
  const cases = [
    [{ url: 'https://www.google.com/sorry/index?continue=x', text: long }, 429, /Google/],
    [{ title: 'Just a moment...', text: long }, 403, /Cloudflare/],
    [{ title: 'Access Denied' }, 403, /Access denied/],
    [{ text: long, html: '<script src="https://ct.captcha-delivery.com/c.js"></script>' }, 403, /DataDome/],
    [{ text: 'Press & Hold to confirm', html: '<div id="px-captcha"></div>' }, 200, /PerimeterX/],
    [{ html: '<iframe src="/_Incapsula_Resource?x=1"></iframe>' }, 200, /Imperva/],
    [{ text: 'slow down' }, 429, /429/],
  ];
  for (const [page, status, reason] of cases) assert.match(classifyBlock(page, status)?.reason ?? 'not blocked', reason);
});

test('block detection: healthy pages that embed the same vendors', () => {
  const long = 'word '.repeat(200);
  const widgets = ['<div class="cf-turnstile"></div>', '<script src="https://js.datadome.co/tags.js"></script>', '<script>perimeterx()</script>', '<script src="https://www.google.com/recaptcha/api.js"></script>'];
  for (const html of widgets) {
    assert.equal(classifyBlock({ title: 'Shop', text: long, html }, 200), null, html);
    assert.equal(classifyBlock({ title: 'Log in', text: 'Email Password', html, hasForm: true }, 200), null, `login page: ${html}`);
  }
});
