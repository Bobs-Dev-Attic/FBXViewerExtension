import { Loader, LoadingManager, Texture } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { recordRigProblems } from './rig.js';
import { assertReadable, findTexture, lfsUrl, remoteTextureUrls, sniff } from './files.js';

/** The browser blocked a cross-site download; host permission may fix it. */
export class AccessError extends Error {}

const originPattern = (url) => `${new URL(url).protocol}//${new URL(url).hostname}/*`;

export const requestAccess = (url) => chrome.permissions.request({ origins: [originPattern(url)] });

export async function download(url, { signal, onProgress } = {}) {
  const granted = await chrome.permissions.contains({ origins: [originPattern(url)] });
  // Cookies are only useful (and only allowed) once the user granted access to the site.
  // Retry without them for servers that answer with a wildcard CORS header.
  let response;
  for (const credentials of granted ? ['include', 'omit'] : ['omit']) {
    try {
      response = await fetch(url, { signal, credentials });
      break;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  if (!response) {
    if (granted) throw new Error('The file could not be downloaded. Save it to your computer and open it from there.');
    throw new AccessError(`The browser needs your permission to download from ${new URL(url).hostname}.`);
  }
  if (!response.ok) throw new Error(`The server answered with an error (${response.status}).`);
  if (!onProgress || !response.body) return response.arrayBuffer();

  // Content-Length counts compressed bytes, so it is only a usable total without compression.
  const total = response.headers.get('content-encoding') ? 0 : Number(response.headers.get('content-length'));
  let loaded = 0;
  const counter = new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      onProgress(loaded, total);
      controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(counter)).arrayBuffer();
}

export async function downloadModel(url, options) {
  const buffer = await download(url, options);
  const lfs = sniff(buffer).kind === 'lfs' && lfsUrl(url);
  return lfs ? download(lfs, options) : buffer;
}

function decodeTga(buffer) {
  const { data, width, height } = new TGALoader().parse(buffer);
  return new ImageData(new Uint8ClampedArray(data), width, height);
}

async function decodeImage(blob, isTga) {
  if (isTga) return decodeTga(await blob.arrayBuffer());
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Stands in for every image loader FBXLoader would use. Textures come from data embedded
 * in the FBX, from files the user supplied, or from next to a model opened from the web.
 */
class TextureResolver extends Loader {
  constructor(manager, { files, baseUrl, signal }) {
    super(manager);
    Object.assign(this, { files, baseUrl, signal });
    this.images = new Map();
    this.missing = new Set();
  }

  load(name) {
    const texture = new Texture();
    if (!this.images.has(name)) this.images.set(name, this.#fetchImage(name));
    this.images.get(name).then((image) => {
      if (!image) return;
      texture.image = image;
      texture.needsUpdate = true;
    });
    return texture;
  }

  async #fetchImage(name) {
    const embedded = /^(blob|data):/.test(name);
    try {
      const { blob, isTga } = await this.#find(name, embedded);
      return await decodeImage(blob, isTga);
    } catch {
      this.missing.add(embedded ? 'Embedded image in an unsupported format' : name.split(/[\\/]/).pop());
      return null;
    } finally {
      if (name.startsWith('blob:')) URL.revokeObjectURL(name);
    }
  }

  async #find(name, embedded) {
    if (embedded) {
      const blob = await (await fetch(name)).blob();
      return { blob, isTga: blob.type === 'image/tga' };
    }
    const local = findTexture(name, this.files);
    if (local) return { blob: local.file, isTga: /\.tga$/i.test(local.path) };
    for (const url of this.baseUrl ? remoteTextureUrls(name, this.baseUrl) : []) {
      try {
        return { blob: new Blob([await download(url, { signal: this.signal })]), isTga: /\.tga$/i.test(name) };
      } catch { /* try the next location */ }
    }
    throw new Error('not found');
  }

  async settled() {
    await Promise.all(this.images.values());
  }
}

/** A map without an image renders black, so drop those and show the plain material. */
function dropEmptyMaps(model) {
  model.traverse((object) => {
    for (const material of [object.material].flat()) {
      if (!material) continue;
      for (const [key, value] of Object.entries(material)) {
        if (value?.isTexture && !value.image) {
          material[key] = null;
          material.needsUpdate = true;
        }
      }
    }
  });
}

/**
 * @param {{buffer: ArrayBuffer, files: {path: string, file: Blob}[], baseUrl?: string}} source
 */
export async function parseModel({ buffer, files, baseUrl }, signal) {
  const format = assertReadable(buffer);
  const manager = new LoadingManager();
  const textures = new TextureResolver(manager, { files, baseUrl, signal });
  manager.addHandler(/^/, textures);

  let model;
  let tooManyWeights;
  try {
    ({ model, tooManyWeights } = recordRigProblems(() => new FBXLoader(manager).parse(buffer, '')));
  } catch (error) {
    console.error(error);
    throw new Error('This FBX file is damaged or uses a feature the viewer does not support.', { cause: error });
  }
  await textures.settled();
  dropEmptyMaps(model);
  return { model, format, tooManyWeights, missingTextures: [...textures.missing].sort() };
}
