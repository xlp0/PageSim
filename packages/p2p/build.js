import esbuild from 'esbuild';

// Keep a single instance of each class across the root and subpath exports.
const components = ['connection', 'discovery', 'qr-code', 'config'];
await esbuild.build({
    entryPoints: ['src/main.js'],
    bundle: true,
    format: 'esm',
    outfile: 'dist/index.js',
    platform: 'browser',
    target: 'es2020',
    external: ['@pkcjs/core', ...components.map(name => `./${name}.js`)]
});

// Build individual exports
await esbuild.build({
    entryPoints: components.map(name => `src/${name}.js`),
    bundle: false, // Don't bundle, just copy for subpath exports
    format: 'esm',
    outdir: 'dist',
    platform: 'browser',
    target: 'es2020'
});

console.log('✅ @pkcjs/p2p built successfully');
