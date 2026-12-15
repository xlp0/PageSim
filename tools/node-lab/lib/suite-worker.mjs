import { withNode } from './stdio-node.mjs';
import { checkMethodTable } from './preflight.mjs';

const phaseQueue = [];
let phaseHandler = null;
let initialized = false;

const phaseChannel = {
  onPhase(fn) {
    phaseHandler = fn;
    while (phaseQueue.length > 0 && phaseHandler) {
      phaseHandler(phaseQueue.shift());
    }
  },
  sendPhase(payload) {
    process.send({ type: 'phase_result', payload });
  },
};

// Keep the worker as the group leader until the parent has counted and cleaned its children.
process.on('message', async (msg) => {
  if (!initialized && msg && msg.moduleUrl) {
    initialized = true;
    const { moduleUrl, paths, profile, baseline, output } = msg;
    try {
      const suite = await import(moduleUrl);
      if (suite.meta.requires.includes('TKN_NODE_BIN')) {
        const rows = await withNode(paths.TKN_NODE_BIN, profile, 'workbench', (n) =>
          n.call('node.methods', {}),
        );
        checkMethodTable(rows, baseline);
      }
      const result = await suite.run({ paths, profile, baseline, output, phaseChannel });
      process.stdout.write(JSON.stringify({ suite: suite.meta.name, ...result }) + '\n', () =>
        process.send({ result }),
      );
    } catch (error) {
      const diagnostic = error.stack + (error.cause ? '\n' + error.cause.stack : '');
      process.stderr.write(diagnostic + '\n', () => process.send({ error: diagnostic }));
    }
    return;
  }
  if (msg && msg.type === 'phase') {
    if (phaseHandler) phaseHandler(msg.message);
    else phaseQueue.push(msg.message);
  }
});
