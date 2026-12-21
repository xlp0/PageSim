import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { offline } from '../lib/offline.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-identity-console',
  requires: ['TKN_APP_BINARY'],
  min_tests: 10,
};

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58Encode(bytes) {
  let num = BigInt('0x' + Buffer.from(bytes).toString('hex'));
  let out = '';
  while (num > 0n) { out = B58[Number(num % 58n)] + out; num /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}

function randomPeerKeyB58() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return b58Encode(der.subarray(der.length - 32));
}

const CONVERSATION_BODY = 'offline conversation before rotation';

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary } = paths;

  const online = await withApp({ binary, profile, output }, async ({ browser }) => {
    let tests = 0;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    tests++;

    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');

    // Wait for the console IdentityChainPresenter to render seq 0 and "not bound yet".
    await browser.waitUntil(
      async () => (await browser.$('[data-testid="identity-seq-node"]').isExisting()),
      { timeout: 15000, timeoutMsg: 'IdentityChainPresenter did not render initial node sequence' },
    );
    const initialSeqText = await browser.$('[data-testid="identity-seq-node"]').getText();
    assert.match(initialSeqText, /seq 0/i, initialSeqText);
    const rnsStatus = await browser.$('[data-testid="identity-reticulum-status"]').getText();
    assert.equal(rnsStatus, 'not bound yet');
    tests++;

    // Store a conversation card with author attribution before rotation.
    const chainBefore = await gateway(browser, 'identity.chain', {});
    const conversationDoc = JSON.stringify({
      schema: 'tkn.conversation.v1',
      author: chainBefore.root.did,
      body: CONVERSATION_BODY,
    });
    const convHandle = 'urn:mcard:mcard:content:conv-1';
    const putRes = await gateway(browser, 'card.put', {
      content: Buffer.from(conversationDoc, 'utf8').toString('base64'),
      handle: convHandle,
    });
    const convHash = putRes.hash;
    assert.ok(typeof convHash === 'string' && convHash.length > 0);
    tests++;

    // Workbench must be denied all console identity methods and must never hold browser identity keys.
    await selectWindow(browser, 'workbench');
    for (const method of ['identity.chain', 'identity.rotate_node', 'petname.list']) {
      await assert.rejects(
        gateway(browser, method, {}),
        /not allowed|CapabilityDenied|denied/i,
        `workbench must be denied ${method}`,
      );
    }
    const browserStorage = await browser.executeAsync((done) => {
      const lsKeys = Object.keys(window.localStorage || {});
      const checkIdb = typeof indexedDB?.databases === 'function'
        ? indexedDB.databases().then((dbs) => dbs.map((d) => d.name || ''))
        : Promise.resolve([]);
      checkIdb.then((idbNames) => done({ lsKeys, idbNames }));
    });
    assert.equal(
      browserStorage.lsKeys.some((k) => /identity|credential|private|did/i.test(k)),
      false,
      'desktop workbench must never store identity keys in localStorage: ' + JSON.stringify(browserStorage.lsKeys),
    );
    assert.equal(
      browserStorage.idbNames.some((n) => /sovereign|identity|mcard/i.test(n)),
      false,
      'desktop workbench must never open browser IndexedDB identity store: ' + JSON.stringify(browserStorage.idbNames),
    );
    tests++;

    try {
      await gateway(browser, 'session.open', { window: 'workbench' });
    } catch (err) {
      if (!/InvalidParams/i.test(String(err))) throw err;
    }

    // Workbench CAN relocate a workspace handle via handle.relocate.
    const relocatedHandle = 'urn:mcard:mcard:content:conv-1-archived';
    const reloc = await gateway(browser, 'handle.relocate', { from: convHandle, to: relocatedHandle });
    assert.equal(reloc.hash, convHash);
    tests++;

    // Back to console: click Rotate node key button in the live IdentityChainPresenter!
    await selectWindow(browser, 'console');
    await browser.$('[data-testid="identity-rotate-node-btn"]').click();
    await browser.waitUntil(
      async () => {
        const el = await browser.$('[data-testid="identity-seq-node"]');
        return (await el.isExisting()) && /seq 1/i.test(await el.getText());
      },
      { timeout: 15000, timeoutMsg: 'IdentityChainPresenter did not advance to seq 1 after rotation' },
    );
    tests++;

    // Verify rotated chain via gateway, set a peer petname, and issue a peer grant.
    const chainAfter = await gateway(browser, 'identity.chain', {});
    assert.equal(chainAfter.node.sequence, 1);
    assert.notEqual(chainAfter.node.did, chainBefore.node.did);
    tests++;

    const peerKey = randomPeerKeyB58();
    const pet = await gateway(browser, 'petname.set', { name: 'Studio Peer', subject: peerKey });
    assert.equal(pet.name, 'Studio Peer');
    assert.equal(pet.identity_code.length, 16);
    const listedPets = await gateway(browser, 'petname.list', {});
    assert.ok(listedPets.items.some((p) => p.name === 'Studio Peer' && p.subject_key === peerKey));
    tests++;

    const grant = await gateway(browser, 'grant.issue', { peer: peerKey, actions: ['service.pkc.asset.read'] });
    assert.equal(grant.revoked, false);
    assert.deepEqual(grant.actions, ['service.pkc.asset.read']);
    tests++;

    const card = { handle: relocatedHandle, hash: convHash, author: chainBefore.root.did, rotated: chainAfter.node.did };
    return { tests, card };
  });

  // withApp has closed the app. Restart it on the same profile with no network route and reopen the card.
  const reopened = await offline(import.meta.url, 'reopenOffline', {
    binary,
    profile,
    output: join(output, 'offline'),
    baseline,
    ...online.card,
  });
  return {
    tests: online.tests + reopened.tests,
    skips: 0,
    sockets: online.sockets,
    offline: {
      network: reopened.mechanism ?? 'bwrap --unshare-net',
      interfaces: reopened.interfaces,
      sockets: reopened.sockets,
    },
  };
}

// Runs in the lib/offline.mjs child, whose network namespace holds only loopback.
export async function reopenOffline({ binary, profile, output, baseline, handle, hash, author, rotated }) {
  return withApp({ binary, profile, output }, async ({ browser }) => {
    let tests = 0;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    assert.equal((await gateway(browser, 'identity.first_run_status')).step, 'initialized');
    tests++;

    // Reopen the existing conversation card after the restart; hash and original author survive intact.
    const resolved = await gateway(browser, 'handle.resolve', { handle });
    assert.equal(resolved.hash, hash);
    const card = await gateway(browser, 'card.get', { hash });
    const decoded = JSON.parse(Buffer.from(card.content, 'base64').toString('utf8'));
    assert.equal(decoded.author, author);
    assert.equal(decoded.body, CONVERSATION_BODY);
    tests++;

    const v2Doc = JSON.stringify({
      schema: 'tkn.conversation.v1',
      author: rotated,
      body: 'follow-up after rotation',
    });
    const putV2 = await gateway(browser, 'card.put', {
      content: Buffer.from(v2Doc, 'utf8').toString('base64'),
      handle,
    });
    assert.notEqual(putV2.hash, hash);
    const hist = await gateway(browser, 'handle.history', { handle });
    assert.ok(
      Array.isArray(hist.items) && hist.items.includes(hash),
      `expected ${hash} in handle.history: ${JSON.stringify(hist)}`,
    );
    tests++;

    return { tests };
  });
}
