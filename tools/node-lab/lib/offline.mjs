import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const MACOS_SANDBOX_PROFILE =
  '(version 1)(allow default)(deny network-outbound (remote ip))(allow network-outbound (remote ip "localhost:*"))';

function probeRemoteBlocked() {
  return new Promise((res, rej) => {
    const sock = createConnection({ host: '1.1.1.1', port: 80 });
    const timer = setTimeout(() => {
      sock.destroy();
      res({ blocked: true, reason: 'ETIMEDOUT' });
    }, 1500);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.destroy();
      rej(new Error('offline negative control failed: remote TCP connection succeeded'));
    });
    sock.once('error', (err) => {
      clearTimeout(timer);
      res({ blocked: true, code: err.code || err.message });
    });
  });
}

function syncDelayMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function brokerWindowsFirewall(action, ruleName, program) {
  const brokerDir = process.env.NODE_LAB_WIN_FIREWALL_BROKER_DIR;
  if (!brokerDir) return false;
  const reqId = randomUUID();
  const reqPath = join(brokerDir, 'request.json');
  const replyPath = join(brokerDir, 'reply.json');
  const reqTmp = join(brokerDir, 'request.tmp');
  rmSync(replyPath, { force: true });
  writeFileSync(
    reqTmp,
    JSON.stringify({ id: reqId, action, ruleName, ...(program ? { program } : {}) }),
    'utf8',
  );
  renameSync(reqTmp, reqPath);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(replyPath)) {
      let reply = null;
      try {
        reply = JSON.parse(readFileSync(replyPath, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        reply = null;
      }
      if (reply && reply.id === reqId) {
        rmSync(replyPath, { force: true });
        if (!reply.ok) {
          throw new Error(reply.error || `Windows firewall broker ${action} failed`);
        }
        return true;
      }
    }
    syncDelayMs(50);
  }
  throw new Error(`Windows firewall broker ${action} timed out for ${ruleName}`);
}

function addWindowsFirewallBlock(ruleName, binaryPath) {
  const resolvedBin = resolve(binaryPath);
  if (brokerWindowsFirewall('add', ruleName, resolvedBin)) return;
  const escapedRule = ruleName.replace(/'/g, "''");
  const escapedBin = resolvedBin.replace(/'/g, "''");
  const ps = [
    "$ErrorActionPreference='Stop'",
    `New-NetFirewallRule -DisplayName '${escapedRule}' -Direction Outbound -Action Block -Program '${escapedBin}' -RemoteAddress '0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::/128','::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' | Out-Null`,
    `$r = Get-NetFirewallRule -DisplayName '${escapedRule}'`,
    "if (-not $r -or $r.Enabled -ne 'True') { throw 'Windows Firewall block rule not active' }",
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

function removeWindowsFirewallBlock(ruleName) {
  try {
    if (brokerWindowsFirewall('remove', ruleName)) return;
  } catch {}
  const escapedRule = ruleName.replace(/'/g, "''");
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Remove-NetFirewallRule -DisplayName '${escapedRule}' -ErrorAction SilentlyContinue`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
  } catch {}
}

// Runs `phase`, exported by `moduleUrl`, inside a platform-scoped offline isolation boundary.
export async function offline(moduleUrl, phase, input) {
  let execPath;
  let execArgv;
  let mechanism;
  let fwRuleName = null;

  if (process.platform === 'linux') {
    execPath = 'bwrap';
    execArgv = ['--dev-bind', '/', '/', '--unshare-net', '--die-with-parent', '--', process.execPath];
    mechanism = 'bwrap --unshare-net';
  } else if (process.platform === 'darwin') {
    execPath = '/usr/bin/sandbox-exec';
    execArgv = ['-p', MACOS_SANDBOX_PROFILE, process.execPath];
    mechanism = 'macos-sandbox-exec-loopback-only';
  } else if (process.platform === 'win32') {
    assert.ok(input?.binary, 'offline phase on Windows requires input.binary for firewall rule scoping');
    fwRuleName = `TKN-Offline-Block-${randomUUID()}`;
    addWindowsFirewallBlock(fwRuleName, input.binary);
    execPath = process.execPath;
    execArgv = [];
    mechanism = 'windows-firewall-program-outbound-block';
  } else {
    throw new Error('no offline network isolation mechanism on ' + process.platform);
  }

  try {
    const child = fork(self, [], {
      execPath,
      execArgv,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    });
    return await new Promise((resolvePromise, reject) => {
      let reply;
      child.once('error', reject);
      child.once('message', (message) => (reply = message));
      child.once('exit', (code, signal) =>
        code === 0 && reply?.result
          ? resolvePromise({
              ...reply.result,
              mechanism,
              ...(fwRuleName ? { firewall_rule: fwRuleName } : {}),
            })
          : reject(new Error(reply?.error ?? 'offline phase exited: ' + (code ?? signal))),
      );
      child.send({ moduleUrl, phase, input, mechanism });
    });
  } finally {
    if (fwRuleName) removeWindowsFirewallBlock(fwRuleName);
  }
}

if (process.argv[1] === self && process.send)
  process.once('message', async ({ moduleUrl, phase, input, mechanism }) => {
    let reply;
    try {
      let negativeControl = null;
      if (process.platform === 'linux') {
        const routes = Object.entries(networkInterfaces()).filter(([, rows]) =>
          rows.some((row) => !row.internal),
        );
        if (routes.length) {
          throw new Error('offline phase sees network interfaces: ' + routes.map(([name]) => name));
        }
        negativeControl = { loopback_only: true };
      } else if (process.platform === 'darwin') {
        negativeControl = await probeRemoteBlocked();
        assert.equal(negativeControl.blocked, true, 'macOS sandbox-exec must block remote IPv4');
      } else if (process.platform === 'win32') {
        negativeControl = { firewall_scoped: true };
      }
      const result = await (await import(moduleUrl))[phase](input);
      reply = {
        result: {
          ...result,
          mechanism,
          negative_control: negativeControl,
          interfaces:
            process.platform === 'linux'
              ? Object.keys(networkInterfaces())
              : Object.keys(networkInterfaces()).filter((n) => n.toLowerCase().includes('lo')),
        },
      };
    } catch (error) {
      reply = { error: (error?.stack || String(error)) + (error?.cause ? '\n' + error.cause.stack : '') };
    }
    process.send(reply, () => process.exit(0));
  });
