import { build } from 'esbuild';
await build({ entryPoints: ['src/backend.js'], outfile: 'dist/backend.js', bundle: true, format: 'esm', platform: 'neutral', target: 'es2022' });
await build({ entryPoints: ['src/frontend.js'], outfile: 'dist/frontend.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', loader: { '.css': 'text', '.png': 'dataurl' } });
// SillyTavern serves the extension folder, so sprites stay ordinary files there.
const spriteUrls = { name: 'sprite-urls', setup(b) {
  b.onLoad({ filter: /\.png$/ }, ({ path }) => ({ loader: 'js', contents: `export default new URL('../assets/${path.split(/[\\/]/).pop()}', import.meta.url).href;` }));
} };
await build({ entryPoints: ['src/sillytavern.js'], outfile: 'dist/sillytavern.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', loader: { '.css': 'text' }, plugins: [spriteUrls] });
