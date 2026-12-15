import test from 'node:test';
import assert from 'node:assert/strict';
import { emailKind, emailDomain, isPersonalDomain, EK_NONE, EK_BUSINESS, EK_PERSONAL } from '../public/shared/emailkind.js';

test('free webmail and internet-provider mail are personal', () => {
  for (const e of ['joe@gmail.com', 'Joe@GMAIL.COM', 'a@googlemail.com', 'a@outlook.com', 'a@hotmail.com', 'a@hotmail.co.uk', 'a@live.ca',
    'a@yahoo.com', 'a@yahoo.co.uk', 'a@yahoo.com.au', 'a@ymail.com', 'a@icloud.com', 'a@me.com', 'a@mac.com', 'a@aol.com', 'a@msn.com',
    'a@proton.me', 'a@protonmail.com', 'a@gmx.de', 'a@mail.com', 'a@comcast.net', 'a@att.net', 'a@sbcglobal.net', 'a@verizon.net',
    'a@bellsouth.net', 'a@shaw.ca', 'a@btinternet.com', 'a@bigpond.com', 'a@outlook.com.'])
    assert.equal(emailKind(e), EK_PERSONAL, e);
});

test('company domains are business, including look-alike subdomains', () => {
  for (const e of ['info@joesplumbing.com', 'office@smith-roofing.co.uk', 'hello@gmailplumbing.com', 'a@mail.joesplumbing.com',
    'a@outlook.joesplumbing.com', 'a@yahoo.example.com', 'a@livewellclinic.com', 'a@me.co'])
    assert.equal(emailKind(e), EK_BUSINESS, e);
});

test('no email, or no usable address, is none', () => {
  for (const e of [null, undefined, '', '   ', 'not an email', 'a@localhost']) assert.equal(emailKind(e), EK_NONE, String(e));
});

test('a list of addresses goes by the first one', () => {
  assert.equal(emailDomain('info@joes.com, joe@gmail.com'), 'joes.com');
  assert.equal(emailKind('joe@gmail.com; info@joes.com'), EK_PERSONAL);
  assert.equal(isPersonalDomain(''), false);
});
