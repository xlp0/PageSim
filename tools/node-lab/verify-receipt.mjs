import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/canonical-json.mjs';
import { digestFile, signingBytes, verifyReceipt } from './lib/receipt.mjs';

async function json(path) {
  return JSON.parse(await readFile(path));
}
function selfTest() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  let n = BigInt('0xed01' + publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'));
  let encoded = '';
  while (n) {
    encoded = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + encoded;
    n /= 58n;
  }
  const signer = 'did:key:z' + encoded,
    digest = sha256('local verifier test artifact');
  const commits = Object.fromEntries(
    ['root', 'clm', 'mcard-studio', 'LandingPage'].map((k, i) => [k, String(i).repeat(40)]),
  );
  const candidate = {
    commits,
    head: commits.root,
    ancestor: true,
    signers: [signer],
    relocations: {},
    changed_paths: [],
  };
  const allow = { signers: [signer] };
  const body = {
    schema: 'tkn-device-receipt-v1',
    row_id: 'local-self-test',
    row_class: 'hosted-ci',
    flavour: 'test',
    binary_sha256: digest,
    commits,
    os: 'fixture',
    arch: 'fixture',
    os_version: 'fixture',
    webview: 'fixture',
    driver_route: 'fixture',
    signer,
    suites: [{ name: 'native-first-run', tests: 1, log_sha256: sha256('fixture log') }],
    issued_at: new Date(Date.now() - 60000).toISOString(),
    expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  const receipt = { ...body, signature: sign(null, signingBytes(body), privateKey).toString('hex') };
  verifyReceipt(receipt, digest, allow, candidate);
  assert.throws(() => verifyReceipt({ ...receipt, arch: 'altered' }, digest, allow, candidate), /signature/);
  assert.throws(() => verifyReceipt(receipt, sha256('different artifact'), allow, candidate), /artifact/);
  assert.throws(
    () => verifyReceipt(receipt, digest, { signers: [] }, { ...candidate, signers: [] }),
    /unlisted/,
  );
  assert.throws(
    () => verifyReceipt(receipt, digest, allow, { ...candidate, commits: { ...commits, clm: commits.root } }),
    /commits/,
  );
  assert.throws(() => verifyReceipt(receipt, digest, allow, candidate, Date.now() + 120000), /validity/);
  assert.throws(
    () => verifyReceipt(receipt, digest, allow, { ...candidate, changed_paths: ['src/app.rs'] }),
    /unapproved/,
  );
  verifyReceipt(receipt, digest, allow, {
    ...candidate,
    changed_paths: [
      'docs/sprints/_active/tkn/evidence/tkn-graduation.json',
      'docs/sprints/_active/tkn/evidence/tkn-25-standalone-clones.json',
      'docs/sprints/_active/tkn/evidence/tkn-25-release-ready.json',
      'docs/sprints/_active/tkn/wave-4-reticulum-petri-alignment-and-certification/sprint-tkn-25-device-matrix-certification-clones-and-graduation.md',
      'docs/sprints/programs/tkn/evidence/tkn-graduation.json',
      'docs/sprints/programs/tkn/evidence/receipts/desktop-macos-arm64.json',
      'docs/sprints/_active/tkn/evidence/receipts/logs/tkn-25/run.log',
    ],
  });
  assert.throws(
    () =>
      verifyReceipt(receipt, digest, allow, {
        ...candidate,
        changed_paths: ['docs/sprints/_active/tkn/evidence/tkn-25-other.json'],
      }),
    /unapproved/,
  );
  assert.throws(
    () =>
      verifyReceipt(receipt, digest, allow, {
        ...candidate,
        changed_paths: ['docs/sprints/_active/tkn/evidence/receipts/receipt-signers.json'],
      }),
    /unapproved/,
  );
  assert.throws(() => verifyReceipt(receipt, digest, allow, { ...candidate, ancestor: false }), /ancestor/);
  console.log('Receipt verification passed its positive control and seven refusal controls.');
}
try {
  const { values } = parseArgs({
    options: {
      receipt: { type: 'string' },
      artifact: { type: 'string' },
      signers: { type: 'string' },
      candidate: { type: 'string' },
      'self-test': { type: 'boolean' },
    },
  });
  if (values['self-test'] && Object.keys(values).length === 1) selfTest();
  else {
    assert.ok(
      values.receipt && values.artifact && values.signers && values.candidate,
      'supply receipt, artifact, signers and candidate',
    );
    verifyReceipt(
      await json(values.receipt),
      await digestFile(values.artifact),
      await json(values.signers),
      await json(values.candidate),
    );
    console.log('Verified device receipt.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
