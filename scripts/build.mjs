// Bundles src/ into dist/, a folder that can be loaded as an unpacked extension.
//   --watch  rebuild scripts on change
//   --zip    also write fbx-viewer-<version>.zip for the Chrome and Edge stores
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const dist = path.join(root, 'dist');
const watch = process.argv.includes('--watch');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

async function copyStatic() {
  await mkdir(dist, { recursive: true });
  for (const item of ['viewer.html', 'viewer.css', 'icons']) {
    await cp(path.join(src, item), path.join(dist, item), { recursive: true });
  }
  await cp(path.join(root, 'node_modules/three/LICENSE'), path.join(dist, 'THREE-LICENSE.txt'));
  const manifest = JSON.parse(await readFile(path.join(src, 'manifest.json'), 'utf8'));
  await writeFile(path.join(dist, 'manifest.json'), JSON.stringify({ ...manifest, version }, null, 2));
}

await rm(dist, { recursive: true, force: true });

const options = {
  entryPoints: [path.join(src, 'viewer.js'), path.join(src, 'background.js')],
  outdir: dist,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: !watch,
  logLevel: 'info',
  plugins: [{ name: 'static', setup: (build) => build.onEnd(copyStatic) }],
};

if (watch) {
  await (await esbuild.context(options)).watch();
} else {
  await esbuild.build(options);
}

if (process.argv.includes('--zip')) {
  const files = {};
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files[path.relative(dist, full).split(path.sep).join('/')] = await readFile(full);
  }
  const out = path.join(root, `fbx-viewer-${version}.zip`);
  await writeFile(out, zipSync(files, { level: 9 }));
  console.log(`Wrote ${out}`);
}
