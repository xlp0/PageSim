import esbuild from 'esbuild';

await esbuild.build({
    entryPoints: ['src/index.js'],
    bundle: true,
    format: 'esm',
    outfile: 'dist/index.js',
    platform: 'browser',
    target: 'es2020',
    external: ['@pkcjs/core', 'katex']
});

console.log('✅ @pkcjs/markdown-renderer built successfully');
