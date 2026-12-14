const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');

process.env.JWT_SECRET = randomBytes(32).toString('hex');
const { signDocument, verifyDocumentLink } = require('../dist/modules/records/documents');

test('document links are scoped to one authenticated actor, record and expiry', () => {
  const now = 1_800_000_000_000;
  const { expires, proof } = signDocument('fixture', 'owner', now);
  assert.ok(verifyDocumentLink('fixture', 'owner', expires, proof, now + 59_999));
  assert.ok(!verifyDocumentLink('fixture', 'owner', expires, proof, now + 60_000));
  assert.ok(!verifyDocumentLink('fixture', 'other', expires, proof, now));
  assert.ok(!verifyDocumentLink('other', 'owner', expires, proof, now));
});
