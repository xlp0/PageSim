import { fork } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

// Runs `phase`, exported by `moduleUrl`, in a child process that bubblewrap places in a new network
// namespace holding only loopback. The WebDriver client, tauri-driver, the webview driver and the
// packaged app it launches all start inside that namespace, so the app has no route off the host.
export function offline(moduleUrl, phase, input) {
  if (process.platform !== 'linux')
    return Promise.reject(new Error('no network cut on ' + process.platform + ': offline phases need Linux bubblewrap'));
  const child = fork(self, [], {
    execPath: 'bwrap',
    execArgv: ['--dev-bind', '/', '/', '--unshare-net', '--die-with-parent', '--', process.execPath],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  return new Promise((resolve, reject) => {
    let reply;
    child.once('error', reject);
    child.once('message', (message) => (reply = message));
    child.once('exit', (code, signal) =>
      code === 0 && reply?.result
        ? resolve(reply.result)
        : reject(new Error(reply?.error ?? 'offline phase exited: ' + (code ?? signal))),
    );
    child.send({ moduleUrl, phase, input });
  });
}

if (process.argv[1] === self && process.send)
  process.once('message', async ({ moduleUrl, phase, input }) => {
    let reply;
    try {
      // Positive control: refuse to report an offline result from a namespace that can reach a network.
      const routes = Object.entries(networkInterfaces()).filter(([, rows]) => rows.some((row) => !row.internal));
      if (routes.length) throw new Error('offline phase sees network interfaces: ' + routes.map(([name]) => name));
      const result = await (await import(moduleUrl))[phase](input);
      reply = { result: { ...result, interfaces: Object.keys(networkInterfaces()) } };
    } catch (error) {
      reply = { error: error.stack + (error.cause ? '\n' + error.cause.stack : '') };
    }
    process.send(reply, () => process.exit(0));
  });
