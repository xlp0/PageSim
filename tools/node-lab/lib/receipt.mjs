import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { canonicalJson } from './canonical-json.mjs';

const schema = JSON.parse(readFileSync(new URL('../receipts/schema.json', import.meta.url)));
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const signingBytes = (body) =>
  Buffer.concat([Buffer.from('tkn-device-receipt-v1\0'), Buffer.from(canonicalJson(body))]);
export async function digestFile(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

function validate(value, rule, name) {
  if (rule.type === 'object') {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), name);
    for (const key of rule.required) assert.ok(Object.hasOwn(value, key), name + '.' + key);
    for (const [key, item] of Object.entries(value)) {
      assert.ok(Object.hasOwn(rule.properties, key), 'unexpected ' + name + '.' + key);
      validate(item, rule.properties[key], name + '.' + key);
    }
  }
  if (rule.type === 'array') {
    assert.ok(Array.isArray(value) && value.length >= rule.minItems, name);
    for (const item of value) validate(item, rule.items, name);
  }
  if (rule.type === 'string')
    assert.ok(typeof value === 'string' && value.length >= (rule.minLength ?? 0), name);
  if (rule.type === 'integer') assert.ok(Number.isSafeInteger(value) && value >= rule.minimum, name);
  if ('const' in rule) assert.equal(value, rule.const, name);
  if (rule.enum) assert.ok(rule.enum.includes(value), name);
  if (rule.pattern) assert.match(value, new RegExp(rule.pattern), name);
  if (rule.format === 'date-time') {
    assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(?:Z|\+00:00)$/, name);
    assert.equal(new Date(value).toISOString().slice(0, 19), value.slice(0, 19), name);
  }
}

function signerKey(did) {
  assert.match(did, /^did:key:z[1-9A-HJ-NP-Za-km-z]{46,48}$/);
  let n = 0n;
  for (const char of did.slice(9)) n = n * 58n + BigInt(alphabet.indexOf(char));
  const decoded = Buffer.from(n.toString(16).padStart(68, '0'), 'hex');
  assert.equal(decoded.length, 34);
  assert.deepEqual(decoded.subarray(0, 2), Buffer.from([0xed, 1]));
  return createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), decoded.subarray(2)]),
  });
}
const active = 'docs/sprints/_active/tkn/';
const completed = 'docs/sprints/programs/tkn/';
const books = [
  'registry/handle-moves.json',
  'README.md',
  'CHANGELOG.md',
  'docs/sprints/_active/README.md',
  'docs/sprints/README.md',
  'docs/changelog/2026-W50.md',
  'docs/changelog/README.md',
  'docs/decisions/DEC-27-mcard-filesystem-and-namespace-contract.md',
  'docs/decisions/DEC-32-tkn-desktop-composition-architecture-and-trust-boundary.md',
  'docs/theory/01_foundations/Equivalence_And_Necessary_Repetition.md',
];

const allowedEvidenceFiles = new Set([
  'evidence/tkn-graduation.json',
  'evidence/tkn-25-standalone-clones.json',
  'evidence/tkn-25-release-ready.json',
  'wave-4-reticulum-petri-alignment-and-certification/sprint-tkn-25-device-matrix-certification-clones-and-graduation.md',
]);

function allowedPaths(candidate) {
  const moves = candidate.relocations;
  assert.ok(moves && !Array.isArray(moves) && typeof moves === 'object', 'relocations');
  const paths = new Set();
  for (const [from, to] of Object.entries(moves)) {
    assert.ok(
      typeof to === 'string' && !from.split('/').includes('..') && !to.split('/').includes('..'),
      'relocation path',
    );
    if (from.startsWith(active) && to === completed + from.slice(active.length)) {
      paths.add(from);
      paths.add(to);
    } else {
      assert.ok(books.includes(from) && from === to, 'invalid relocation');
    }
  }
  if (paths.size) for (const book of books) if (moves[book] === book) paths.add(book);
  for (const prefix of [active, completed]) {
    for (const rel of allowedEvidenceFiles) paths.add(prefix + rel);
  }
  for (const path of candidate.changed_paths) {
    assert.ok(typeof path === 'string' && !path.split('/').includes('..'), 'changed path');
    const receipt = [active, completed].some(
      (prefix) => path.startsWith(prefix + 'evidence/receipts/') && path !== prefix + 'evidence/receipts/receipt-signers.json',
    );
    assert.ok(paths.has(path) || receipt, 'unapproved candidate change: ' + path);
  }
}

export function verifyReceipt(receipt, artifactDigest, signers, candidate, now = Date.now()) {
  validate(receipt, schema, 'receipt');
  assert.equal(
    Object.hasOwn(receipt, 'participant'),
    receipt.row_class === 'attested-manual',
    'manual participant',
  );
  assert.equal(new Set(receipt.suites.map((s) => s.name)).size, receipt.suites.length, 'duplicate suite');
  assert.equal(receipt.binary_sha256, artifactDigest, 'artifact digest');
  assert.deepEqual(receipt.commits, candidate.commits, 'candidate commits');
  assert.match(candidate.head, /^[0-9a-f]{40}$/);
  assert.equal(candidate.ancestor, true, 'tested root is not an ancestor');
  assert.ok(Array.isArray(candidate.changed_paths), 'candidate changed paths');
  allowedPaths(candidate);
  assert.ok(Array.isArray(signers?.signers) && Array.isArray(candidate.signers), 'candidate signer lists');
  assert.deepEqual([...signers.signers].sort(), [...candidate.signers].sort(), 'candidate signer list');
  assert.ok(candidate.signers.includes(receipt.signer), 'unlisted signer');
  const issued = Date.parse(receipt.issued_at),
    expires = Date.parse(receipt.expires_at);
  assert.ok(issued <= now && issued < expires && expires > now, 'receipt outside validity interval');
  const { signature, ...body } = receipt;
  assert.ok(
    verify(null, signingBytes(body), signerKey(body.signer), Buffer.from(signature, 'hex')),
    'invalid receipt signature',
  );
}
