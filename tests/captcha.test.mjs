// CAPTCHA labels from raw HTML: only a real widget in the contact form blocks it. Stray words, loader scripts, hidden
// response fields and a CAPTCHA on another form of the page never do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { captchaFromHtml, isBlocking } from '../runner/forms/captcha-probe.mjs';
import { detectForm, checkSite, FORM } from '../runner/check.mjs';
import { pickSubmit } from '../runner/forms/filler.mjs';

const form = (inner = '') => `<form action="/send" method="post"><input name="your-name"><input type="email" name="your-email"><textarea name="your-message"></textarea>${inner}<button>Send</button></form>`;

test('real widgets block the form', () => {
  assert.equal(captchaFromHtml('<div class="g-recaptcha" data-sitekey="6Lc"></div>'), 'reCAPTCHA');
  assert.equal(captchaFromHtml(`<div class='ginput_recaptcha' data-sitekey='6Lc' data-theme='light' data-badge=''></div>`), 'reCAPTCHA');   // Gravity Forms checkbox
  assert.equal(captchaFromHtml('<div class="h-captcha" data-sitekey="x"></div>'), 'hCaptcha');
  assert.equal(captchaFromHtml('<div class="cf-turnstile" data-sitekey="x"></div>'), 'Turnstile');
  assert.equal(captchaFromHtml('<div class="frc-captcha" data-sitekey="x"></div>'), 'Friendly Captcha');
  assert.equal(captchaFromHtml('<iframe src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=x&size=normal"></iframe>'), 'reCAPTCHA');
  assert.equal(captchaFromHtml(form('<label>What is 3 + 4?</label><input name="quiz">')), 'Math question');
  assert.equal(captchaFromHtml(form('<img src="/wp-content/uploads/wpcf7_captcha/123.png"><input name="captcha-170">')), 'Text CAPTCHA');
});

test('score checks never block', () => {
  for (const html of [
    '<button class="g-recaptcha" data-sitekey="x" data-callback="go">Send</button>',               // bound to the send button
    '<div class="g-recaptcha" data-sitekey="x" data-size="invisible"></div>',
    '<div class="elementor-g-recaptcha" data-sitekey="x" data-type="v3" data-badge="bottomright"></div>',
    '<div class="cf-turnstile" data-sitekey="x" data-appearance="interaction-only"></div>',
    '<iframe src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=x&size=invisible"></iframe>',
    '<script src="https://www.google.com/recaptcha/api.js?render=6LcABCDEFGHIJKLMNOPQRSTUVWXYZ012"></script>',
    '<script>grecaptcha.execute("6Lc", {action: "contact"})</script>',
  ]) { const c = captchaFromHtml(html); assert.ok(c && !isBlocking(c), `${html} → ${c}`); }
});

test('stray mentions are not CAPTCHAs', () => {
  for (const html of [
    '<script>var elementorFrontendConfig={"recaptcha":{"enabled":false},"hcaptcha":"","cf-turnstile":false};</script>',
    '<script src="https://www.google.com/recaptcha/api.js"></script>',
    '<script src="https://js.hcaptcha.com/1/api.js" async></script>',
    '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>',
    '<p>We fight spam with reCAPTCHA and h-captcha style checks.</p>',
    '<!-- <div class="g-recaptcha" data-sitekey="old"></div> -->',
    '<textarea name="g-recaptcha-response" style="display:none"></textarea><input type="hidden" name="cf-turnstile-response">',
    '<div class="wrap user-friendly" data-sitekey="6Lc">hello</div>',
    form('<input type="hidden" name="captcha_token" value="abc">'),
    form('<label>Phone</label><input name="phone" placeholder="512-555-0142">'),
  ]) assert.equal(captchaFromHtml(html), null, html);
});

test('the website check labels a form CAPTCHA only for a widget inside it', () => {
  assert.equal(detectForm(form('<div class="g-recaptcha" data-sitekey="x"></div>')).captcha, 'reCAPTCHA');
  // A visible widget on the newsletter form in the footer belongs to that form.
  const page = form() + '<footer><form action="/subscribe"><input type="email" name="nl"><div class="g-recaptcha" data-sitekey="x"></div><button>Join</button></form></footer>';
  assert.equal(detectForm(page).captcha, null);
  // An invisible score check on the page is still noted (it never blocks).
  assert.equal(detectForm(form() + '<div class="grecaptcha-badge"></div>').captcha, 'reCAPTCHA (invisible)');
  assert.equal(detectForm('<script src="https://www.google.com/recaptcha/api.js"></script>' + form()).captcha, null);
});

test('the send button is chosen over Next, Back and Upload', () => {
  assert.equal(pickSubmit([{ id: 1, text: 'Upload file', type: 'button' }, { id: 2, text: 'Send Message', type: 'submit' }]).id, 2);
  assert.equal(pickSubmit([{ id: 1, text: 'Back', type: 'button' }, { id: 2, text: '', type: 'image' }]).id, 2);
  assert.equal(pickSubmit([{ id: '__form', text: '', type: 'submit', tag: 'form' }]).id, '__form');
  assert.equal(pickSubmit([{ id: 1, text: 'Get in touch', type: 'button' }, { id: 2, text: 'Close', type: 'button' }]).id, 1);
});

test('a page with only a reCAPTCHA loader is an open form, not a CAPTCHA', async () => {
  const http = await import('node:http');
  const html = `<html><head><script src="https://www.google.com/recaptcha/api.js"></script></head><body>${form()}</body></html>`;
  const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); });
  await new Promise(ok => srv.listen(0, ok));
  try {
    const r = await checkSite(`http://localhost:${srv.address().port}/`, { form: true });
    assert.equal(r.form, FORM.OPEN);
    assert.equal(r.captcha, null);
  } finally { srv.close(); }
});
