const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidPassword, getPasswordError } = require('../src/utils/auth');

test('letters-and-numbers password is accepted', () => {
  assert.equal(isValidPassword('abc123xyz'), true);
  assert.equal(isValidPassword('user2024pass'), true);
});

test('all-lowercase password of 8+ characters is accepted', () => {
  assert.equal(isValidPassword('alllowercase'), true);
  assert.equal(isValidPassword('abcdefgh'), true);
});

test('passwords with symbols and spaces are accepted', () => {
  assert.equal(isValidPassword('my pass!123'), true);
  assert.equal(isValidPassword('p@ss word#1'), true);
});

test('password under 8 characters is rejected', () => {
  assert.equal(isValidPassword('abc1234'), false);
  assert.equal(isValidPassword('short'), false);
  assert.match(getPasswordError('abc1234'), /between 8 and 128/);
});

test('password over 128 characters is rejected', () => {
  assert.equal(isValidPassword('a'.repeat(129)), false);
});

test('common passwords are rejected, case-insensitively', () => {
  for (const common of ['password', 'Password', 'PASSWORD', '12345678', 'qwerty123']) {
    assert.equal(isValidPassword(common), false, `${common} should be rejected`);
    assert.match(getPasswordError(common), /too common/i);
  }
});

test('existing password styles still validate for login compatibility', () => {
  // Login does not run isValidPassword — it compares stored values directly,
  // so any password an old account already has keeps working. This test pins
  // the rule: only signup/reset enforce the policy.
  assert.equal(isValidPassword('hashed-password'), true);
  assert.equal(isValidPassword('StrongPass123!'), true);
});
