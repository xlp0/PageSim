import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

function darwinLsofProcesses() {
  const out = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-u', String(process.getuid()), '-d', 'cwd', '-F', 'pcgR'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const rows = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') {
      if (cur && Number.isFinite(cur.pid)) rows.push(cur);
      cur = { pid: Number(val), parent: 0, group: 0, executable: '' };
    } else if (cur) {
      if (tag === 'R') cur.parent = Number(val);
      else if (tag === 'g') cur.group = Number(val);
      else if (tag === 'c') {
        cur.executable = val.replace(/\\x([0-9a-fA-F]{2})/g, (_, h) =>
          String.fromCharCode(parseInt(h, 16)),
        );
      }
    }
  }
  if (cur && Number.isFinite(cur.pid)) rows.push(cur);
  return rows;
}

export function processes() {
  if (process.platform === 'win32') {
    const json = powershell(
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath | ConvertTo-Json -Compress',
    );
    return JSON.parse(json).map((p) => ({
      pid: p.ProcessId,
      parent: p.ParentProcessId,
      executable: p.ExecutablePath,
    }));
  }
  try {
    const lines = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid=,comm='], { encoding: 'utf8' })
      .trim()
      .split('\n');
    return lines.map((line) => {
      const [, pid, parent, group, executable] = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      return { pid: +pid, parent: +parent, group: +group, executable };
    });
  } catch (err) {
    if (process.platform === 'darwin' && err?.code === 'EPERM') {
      return darwinLsofProcesses();
    }
    throw err;
  }
}

export function members(root, rows = processes()) {
  const children = new Set([root]);
  let prior;
  do {
    prior = children.size;
    for (const p of rows) if (children.has(p.parent) || p.group === root) children.add(p.pid);
  } while (prior !== children.size);
  return rows.filter((p) => children.has(p.pid));
}

export async function stopGroup(pid) {
  const original = members(pid).map((p) => p.pid);
  if (process.platform === 'win32') {
    if (original.length)
      execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
    }
  }
  const survivors = () =>
    processes()
      .filter((p) => original.includes(p.pid) || p.group === pid)
      .map((p) => p.pid);
  for (let i = 0; i < 30; i++) {
    if (!survivors().length) return [];
    await delay(100);
  }
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
    }
    for (let i = 0; i < 20; i++) {
      if (!survivors().length) return [];
      await delay(100);
    }
  }
  return survivors();
}
