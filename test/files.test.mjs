import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { assertReadable, fileNameFromUrl, findTexture, lfsUrl, remoteTextureUrls, sniff, toDownloadUrl } from '../src/files.js';

const bytes = (text) => new TextEncoder().encode(text).buffer;
const entries = (...paths) => paths.map((path) => ({ path }));

test('findTexture matches by file name whatever folder the author used', () => {
  assert.equal(findTexture('C:\\Users\\me\\Wood.PNG', entries('a.png', 'tex/wood.png')).path, 'tex/wood.png');
  assert.equal(findTexture('wood.png', entries('a.png')), null);
});

test('findTexture uses parent folders to choose between duplicates', () => {
  assert.equal(findTexture('..\\car\\base.png', entries('m/tree/base.png', 'm/car/base.png')).path, 'm/car/base.png');
});

test('findTexture falls back to the same name in another image format', () => {
  assert.equal(findTexture('skin.psd', entries('skin.fbx', 'skin.jpg')).path, 'skin.jpg');
  assert.equal(findTexture('skin.png', entries('skin.jpg', 'skin.png')).path, 'skin.png');
});

test('remoteTextureUrls never leaves the site of the model', () => {
  const model = 'https://example.com/models/car.fbx?v=2';
  assert.deepEqual(remoteTextureUrls('tex\\a b.png', model), [
    'https://example.com/models/tex/a%20b.png?v=2',
    'https://example.com/models/a%20b.png?v=2',
    'https://example.com/models/textures/a%20b.png?v=2',
  ]);
  assert.deepEqual(remoteTextureUrls('https://evil.test/x.png', model), []);
  for (const path of ['//evil.test/x.png', '\\\\evil.test\\x.png', 'C:\\t\\x.png', 'C:/t/x.png', '/etc/x.png']) {
    for (const url of remoteTextureUrls(path, model)) assert.equal(new URL(url).origin, 'https://example.com', url);
  }
});

test('toDownloadUrl rewrites repository pages and rejects other schemes', () => {
  assert.equal(toDownloadUrl('https://github.com/o/r/blob/main/a/b.fbx'), 'https://raw.githubusercontent.com/o/r/main/a/b.fbx');
  assert.equal(toDownloadUrl('https://gitlab.com/o/r/-/blob/main/b.fbx'), 'https://gitlab.com/o/r/-/raw/main/b.fbx');
  assert.equal(toDownloadUrl('https://example.com/b.fbx?x=1'), 'https://example.com/b.fbx?x=1');
  assert.throws(() => toDownloadUrl('javascript:alert(1)'));
  assert.throws(() => toDownloadUrl('file:///etc/passwd'));
  assert.equal(lfsUrl('https://raw.githubusercontent.com/o/r/main/b.fbx'), 'https://media.githubusercontent.com/media/o/r/main/b.fbx');
  assert.equal(lfsUrl('https://example.com/b.fbx'), null);
});

test('fileNameFromUrl', () => {
  assert.equal(fileNameFromUrl('https://x.test/a/My%20Car.fbx?x=1'), 'My Car.fbx');
  assert.equal(fileNameFromUrl('https://x.test/get?file=dir/car.fbx'), 'car.fbx');
});

test('sniff and assertReadable', async () => {
  const file = await readFile(new URL('fixtures/cube.fbx', import.meta.url));
  const buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  assert.deepEqual(sniff(buffer), { kind: 'binary', version: 7400 });
  assert.deepEqual(sniff(bytes('; FBX 7.3.0 project file\n')), { kind: 'ascii', version: 7300 });
  assert.throws(() => assertReadable(bytes('; FBX 6.1.0 project file\n')), /FBX 6\.1, which is too old/);
  assert.throws(() => assertReadable(bytes('version https://git-lfs.github.com/spec/v1')), /LFS/);
  assert.throws(() => assertReadable(bytes('<!DOCTYPE html><p>')), /web page/);
  assert.throws(() => assertReadable(bytes('')), /empty/);
  assert.throws(() => assertReadable(bytes('hello')), /does not look like/);
});
