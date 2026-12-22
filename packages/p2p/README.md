# @pkcjs/p2p

WebRTC serverless peer-to-peer package directory (`packages/p2p`).

## Ownership and package checks

- Ownership classification in `scripts/package-source-parity.json` is `unmigrated-exact-copy-gated`, owned by the P2P Feature Owner.
- The root workspace builds `@pkcjs/p2p` with `npm run build:packages`.
- `js/modules/p2p-serverless/` (`index.js`, `config.js`, `connection.js`, `discovery.js`, and `qr-code.js`) is the canonical shipped browser implementation used by `modules.json` and `public/examples/`.
- Run `npm run test:packages` at the workspace root to install local tarballs in a temporary consumer and compare the root exports with the subpath exports. `QRCode` names the generator and `QRCodeScanner` names the scanner.
- `scripts/check-package-source-parity.mjs` enforces byte-for-byte SHA-256 parity across all five copied source files.

## Supported browser import path inside PageSim

Browser callers inside `PageSim` must import from `js/modules/p2p-serverless/index.js` (or configure `modules.json` entry `./js/modules/p2p-serverless/index.js`) rather than `packages/p2p/dist/index.js`.

```javascript
import P2PServerless from '/js/modules/p2p-serverless/index.js';
```

## License

ISC
