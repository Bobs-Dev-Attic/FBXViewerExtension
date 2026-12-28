// Loads dist/ into Chromium and drives the viewer. Needs Playwright (any recent version);
// skipped when it is not installed.  Set SCREENSHOTS=<folder> to keep pictures.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }
const skip = !chromium && 'Playwright is not installed';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '../dist');
const fixture = (name) => path.join(here, 'fixtures', name);

let context;
let profile;
let server;
let port;
let viewer;
let page;
const requests = [];

before(async () => {
  if (skip) return;
  server = createServer(async (req, res) => {
    requests.push(req.url);
    const [, access, name] = req.url.split('/');
    if (access === 'open') res.setHeader('access-control-allow-origin', '*');
    try {
      res.end(await readFile(fixture(path.basename(name))));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port;
  profile = await mkdtemp(path.join(tmpdir(), 'fbx-viewer-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  context.setDefaultTimeout(10_000);
  viewer = `chrome-extension://${new URL(worker.url()).host}/viewer.html`;
});

after(async () => {
  await context?.close();
  server?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

async function openPage(query = '') {
  await page?.close();
  page = await context.newPage();
  await page.goto(viewer + query);
}

const open = (...files) => page.setInputFiles('#file-input', files);
const loaded = (name) => page.waitForFunction((n) => document.querySelector('#name').textContent === n
  && document.querySelector('#busy').hidden, name, { timeout: 15_000 });
const stat = (key) => page.evaluate((k) => [...document.querySelectorAll('#stats dt')]
  .find((dt) => dt.textContent === k)?.nextSibling.textContent, key);

/** Colour families in the middle of the rendered view. */
async function colours() {
  const shot = await page.locator('#viewport').screenshot();
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    const { data: px } = g.getImageData(image.width / 4, image.height / 4, image.width / 2, image.height / 2);
    const count = { orange: 0, blue: 0 };
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] > px[i + 2] * 2 && px[i] > 90) count.orange++;
      if (px[i + 2] > px[i] * 2 && px[i + 2] > 90) count.blue++;
    }
    return count;
  }, shot.toString('base64'));
}

/** Number of clearly different pixels between two base64 PNGs of the same size. */
const difference = (a, b) => page.evaluate(async (images) => {
  const [one, two] = await Promise.all(images.map(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    return g.getImageData(0, 0, image.width, image.height).data;
  }));
  let count = 0;
  for (let i = 0; i < one.length; i += 4) if (Math.abs(one[i] - two[i]) > 24) count++;
  return count;
}, [a, b]);

async function keep(name) {
  if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}.png`) });
}

test('missing textures are listed, then applied when dropped in', { skip }, async () => {
  await openPage();
  await keep('welcome');
  await open(fixture('cube.fbx'));
  await loaded('cube.fbx');
  assert.equal(await stat('Triangles'), '12');
  assert.equal(await stat('Width'), '2 m');
  assert.equal(await page.locator('#missing-list').textContent(), 'checker.png');
  assert.equal((await colours()).orange, 0);

  await open(fixture('checker.png'));
  await page.locator('#missing').waitFor({ state: 'hidden' });
  const after = await colours();
  assert.ok(after.orange > 500 && after.blue > 500, JSON.stringify(after));
  await keep('cube');
});

test('embedded textures', { skip }, async () => {
  await openPage();
  await open(fixture('cube-embedded.fbx'));
  await loaded('cube-embedded.fbx');
  assert.ok(await page.locator('#missing').isHidden());
  const found = await colours();
  assert.ok(found.orange > 500 && found.blue > 500, JSON.stringify(found));
});

test('TGA textures', { skip }, async () => {
  await openPage();
  const header = Buffer.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0]);
  const orange = [20, 90, 230]; // stored as blue, green, red
  const tga = Buffer.concat([header, Buffer.from([orange, orange, orange, orange].flat())]);
  await open(fixture('cube.fbx'));
  await loaded('cube.fbx');
  await open({ name: 'checker.tga', mimeType: 'image/x-tga', buffer: tga });
  await page.locator('#missing').waitFor({ state: 'hidden' });
  const found = await colours();
  assert.ok(found.orange > 1000 && found.blue === 0, JSON.stringify(found));
});

test('zip with several models', { skip }, async () => {
  await openPage();
  const zip = zipSync({
    'pack/arm.fbx': await readFile(fixture('arm.fbx')),
    'pack/cube.fbx': await readFile(fixture('cube.fbx')),
    'pack/tex/checker.png': await readFile(fixture('checker.png')),
  });
  await open({ name: 'pack.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await loaded('arm.fbx');
  await page.selectOption('#model-select', { label: 'pack/cube.fbx' });
  await loaded('cube.fbx');
  assert.ok(await page.locator('#missing').isHidden());
  assert.equal(await page.locator('#model-select').inputValue(), '1');
  assert.ok(await page.locator('#player').isHidden());
});

test('drag and drop', { skip }, async () => {
  await openPage();
  const data = (await readFile(fixture('cube.fbx'))).toString('base64');
  await page.evaluate((b64) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'dropped.fbx'));
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, data);
  await loaded('dropped.fbx');
});

test('skinned animation plays, pauses, scrubs and can be switched off', { skip }, async () => {
  await openPage();
  await open(fixture('arm.fbx'));
  await loaded('arm.fbx');
  const time = () => page.evaluate(() => Number(document.querySelector('#scrub').value));
  const t = await time();
  await page.waitForFunction((v) => Number(document.querySelector('#scrub').value) !== v, t);
  await page.click('#play');
  const paused = await time();
  await page.waitForTimeout(200);
  assert.equal(await time(), paused);

  const seek = (value) => page.locator('#scrub').evaluate((el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input'));
  }, value);
  const picture = async () => {
    await page.waitForTimeout(300);
    return (await page.locator('#canvas').screenshot()).toString('base64');
  };
  await seek(0);
  const straight = await picture();
  await seek(1);
  await page.check('[data-view=skeleton]');
  await keep('arm');
  await page.uncheck('[data-view=skeleton]');
  const bent = await difference(await picture(), straight);
  assert.ok(bent > 5000, `the mesh bends (${bent} pixels changed)`);
  await page.selectOption('#clip', 'rest');
  const rest = await difference(await picture(), straight);
  assert.ok(rest < 100, `the rest pose is straight (${rest} pixels changed)`);

  // Without looping, playback stops at the end and Play starts again.
  await page.selectOption('#clip', '0');
  await page.uncheck('#loop');
  await page.selectOption('#speed', '2');
  await page.waitForFunction(() => document.querySelector('#play').textContent === 'Play');
  await page.click('#play');
  await page.waitForFunction(() => document.querySelector('#play').textContent === 'Pause' && Number(document.querySelector('#scrub').value) < 1);
});

test('rig check and skin weights', { skip }, async () => {
  await openPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const report = () => page.locator('#rig-report').innerText();
  await open(fixture('arm.fbx'));
  await loaded('arm.fbx');
  assert.match(await report(), /Every skinned vertex follows a bone/);
  assert.match(await report(), /1 of 1 mesh skinned/);
  await page.click('#play');
  await page.click('[data-rig=skeleton]');
  assert.ok(await page.locator('[data-view=skeleton]').isChecked());
  await page.waitForTimeout(150);
  await keep('rig-skeleton');
  await page.click('[data-rig=weights]');
  await page.waitForTimeout(150);
  await keep('rig-weights-all');
  await page.selectOption('#bone', { label: 'Upper' });
  await page.waitForTimeout(150);
  await keep('rig-weights-upper');
  const upper = (await page.locator('#canvas').screenshot()).toString('base64');
  await page.selectOption('#bone', { label: 'Lower' });
  await page.waitForTimeout(150);
  const changed = await difference((await page.locator('#canvas').screenshot()).toString('base64'), upper);
  assert.ok(changed > 5000, `weights follow the chosen bone (${changed} pixels changed)`);
  await page.locator('#canvas').press('r');
  assert.equal(await page.locator('#mode').inputValue(), 'textured');

  await open(fixture('cube.fbx'));
  await loaded('cube.fbx');
  assert.match(await report(), /no rig/);
  assert.ok(await page.locator('#rig-tools').isHidden());
  assert.deepEqual(errors, []);
});

test('rig problems, blend shapes and the file\'s own vertex colours', { skip }, async () => {
  await openPage();
  await open(fixture('rig-problems.fbx'));
  await loaded('rig-problems.fbx');
  const report = await page.locator('#rig-report').innerText();
  assert.match(report, /1 vertex follows no bone/);
  assert.match(report, /more than 4 bones/);
  assert.match(report, /B5/);

  const picture = async () => {
    await page.waitForTimeout(200);
    return (await page.locator('#canvas').screenshot()).toString('base64');
  };
  const before = await picture();
  await page.click('[data-rig=weights]');
  assert.ok(await difference(await picture(), before) > 5000);
  await keep('rig-problems');
  await page.selectOption('#mode', 'uv');
  await page.waitForTimeout(150);
  await keep('uv');
  await page.click('[data-rig=model]');
  assert.ok(await difference(await picture(), before) < 100, 'original colours return');

  await page.locator('.shape input').fill('1');
  assert.ok(await difference(await picture(), before) > 2000, 'the shape moves the mesh');
  await keep('shape');
  await page.click('#shapes-reset');
  assert.ok(await difference(await picture(), before) < 100, 'reset');
});

test('view options, object tree and image export', { skip }, async () => {
  await openPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(fixture('cube-embedded.fbx'));
  await loaded('cube-embedded.fbx');
  for (const mode of ['solid', 'normals', 'wireframe']) {
    await page.selectOption('#mode', mode);
    await page.waitForTimeout(150);
    await keep(`mode-${mode}`);
  }
  await page.selectOption('#mode', 'textured');
  await page.click('#theme');
  await page.getByRole('button', { name: 'Crate mesh' }).click();
  await page.click('#tip');
  await page.waitForTimeout(150);
  assert.ok((await colours()).orange > 500);
  await keep('light');
  await page.getByLabel('Show Crate').uncheck();
  await page.waitForTimeout(150);
  assert.equal((await colours()).blue, 0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#screenshot')]);
  assert.equal(download.suggestedFilename(), 'cube-embedded.png');
  await page.click('#theme');
  assert.deepEqual(errors, []);
});

test('links load with their textures', { skip }, async () => {
  await openPage(`?src=${encodeURIComponent(`http://127.0.0.1:${port}/open/cube.fbx`)}`);
  await loaded('cube.fbx');
  assert.ok(await page.locator('#missing').isHidden());
  assert.ok(requests.includes('/open/checker.png'));
});

test('a blocked link asks for access to that site only', { skip }, async () => {
  await openPage(`?src=${encodeURIComponent(`http://127.0.0.1:${port}/closed/cube.fbx`)}`);
  await page.getByRole('button', { name: 'Allow 127.0.0.1' }).waitFor();
  await keep('access');
});

test('bad input is explained and keeps the current model', { skip }, async () => {
  await openPage();
  await open(fixture('cube.fbx'));
  await loaded('cube.fbx');
  const whole = await readFile(fixture('cube.fbx'));
  for (const [name, buffer, expected] of [
    ['junk.fbx', Buffer.from('junk'), /does not look like/],
    ['cut.fbx', whole.subarray(0, 9000), /damaged/],
    ['broken.zip', Buffer.from('junk'), /could not be unzipped/],
  ]) {
    await open({ name, mimeType: 'application/octet-stream', buffer });
    await page.locator('#message').waitFor();
    assert.match(await page.locator('#message-text').textContent(), expected);
    await page.click('#message-close');
  }
  assert.equal(await page.locator('#name').textContent(), 'cube.fbx');
});
