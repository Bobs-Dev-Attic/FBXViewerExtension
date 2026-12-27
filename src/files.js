// File and URL helpers with no DOM or three.js dependency, so they can be unit tested.

const DECODABLE = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif', 'tga'];

const extension = (name) => (/\.([^./\\]+)$/.exec(name)?.[1] ?? '').toLowerCase();
const segments = (path) => path.toLowerCase().split(/[\\/]+/).filter((s) => s && s !== '.' && s !== '..');
const stem = (name) => name.replace(/\.[^.]*$/, '');

export const isFbx = (name) => extension(name) === 'fbx';
export const isZip = (name) => extension(name) === 'zip';
export const isImage = (name) => DECODABLE.includes(extension(name));

/**
 * Finds the entry that best matches a texture path stored in an FBX file.
 * Those paths usually point into the author's own disk, so match on file name and
 * use the parent folders only to choose between duplicates. If the exact name is
 * absent, accept the same name in another format (FBX files often reference a .psd
 * or .tif that was shipped as .png).
 * @param {string} wanted
 * @param {{path: string}[]} entries
 */
export function findTexture(wanted, entries) {
  const want = segments(wanted);
  const name = want.at(-1);
  if (!name) return null;

  const best = (matchesName) => {
    let result = null;
    let bestScore = 0;
    for (const entry of entries) {
      const have = segments(entry.path);
      if (!have.length || !matchesName(have.at(-1))) continue;
      let score = 1;
      while (score < want.length && score < have.length && want.at(-1 - score) === have.at(-1 - score)) score++;
      if (score > bestScore) [result, bestScore] = [entry, score];
    }
    return result;
  };

  return best((n) => n === name) ?? best((n) => isImage(n) && stem(n) === stem(name));
}

/**
 * URLs to try for a texture of a model that was opened from the web. Only the file's
 * own folders are considered: an FBX must not be able to make us contact other sites.
 */
export function remoteTextureUrls(wanted, modelUrl) {
  if (/^[a-z][a-z0-9+.-]+:/i.test(wanted)) return [];
  const model = new URL(modelUrl);
  const parts = wanted.split(/[\\/]+/).filter(Boolean);
  const name = parts.at(-1);
  if (!name) return [];
  const isAbsolute = /^([\\/]|[a-z]:)/i.test(wanted);
  const paths = [
    ...(isAbsolute ? [] : [parts.map(encodeURIComponent).join('/')]),
    encodeURIComponent(name),
    `textures/${encodeURIComponent(name)}`,
  ];
  return [...new Set(paths.map((p) => {
    const url = new URL(p, model);
    url.search = model.search;
    return url.href;
  }))];
}

/** Turns links to file *pages* into links to the file itself. */
export function toDownloadUrl(href) {
  const url = new URL(href);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https links can be opened.');
  if (url.hostname === 'github.com') {
    const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
    if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
  }
  if (/(^|\.)gitlab\.com$/.test(url.hostname)) url.pathname = url.pathname.replace('/-/blob/', '/-/raw/');
  return url.href;
}

/** Where GitHub serves the real content of a file stored with Git LFS, if that applies. */
export function lfsUrl(href) {
  const url = new URL(href);
  if (url.hostname !== 'raw.githubusercontent.com') return null;
  return `https://media.githubusercontent.com/media${url.pathname}`;
}

export function fileNameFromUrl(href) {
  const url = new URL(href);
  const candidates = [url.pathname.split('/').pop(), ...url.searchParams.values()];
  const raw = candidates.find((c) => isFbx(c)) ?? candidates[0];
  let name = raw;
  try { name = decodeURIComponent(raw); } catch { /* keep the raw name */ }
  return name.split(/[\\/]/).pop() || 'model.fbx';
}

/**
 * Identifies a buffer by its first bytes.
 * @param {ArrayBuffer} buffer
 * @returns {{kind: 'binary'|'ascii'|'lfs'|'html'|'unknown', version?: number}}
 */
export function sniff(buffer) {
  const head = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096)));
  if (head.startsWith('Kaydara FBX Binary  \0') && buffer.byteLength >= 27) {
    return { kind: 'binary', version: new DataView(buffer).getUint32(23, true) };
  }
  if (head.startsWith('version https://git-lfs')) return { kind: 'lfs' };
  if (/^\s*<(!doctype|html)/i.test(head)) return { kind: 'html' };
  const ascii = /FBXVersion:\s*(\d+)/.exec(head) ?? /^\s*;\s*FBX (\d+)\.(\d+)/.exec(head);
  if (ascii) return { kind: 'ascii', version: ascii[2] ? ascii[1] * 1000 + ascii[2] * 100 : +ascii[1] };
  return { kind: 'unknown' };
}

/** Throws an error worth showing to a user when the buffer can't be a readable FBX. */
export function assertReadable(buffer) {
  const { kind, version } = sniff(buffer);
  if (buffer.byteLength === 0) throw new Error('This file is empty.');
  if (kind === 'html') throw new Error('The link returned a web page, not an FBX file. You may need to sign in and download the file first.');
  if (kind === 'lfs') throw new Error('This is a Git LFS pointer, not the model itself. Download the real file and open that.');
  if (kind === 'unknown') throw new Error('This does not look like an FBX file.');
  if (version < 7000) {
    throw new Error(`This file uses FBX ${version / 1000}, which is too old to display. Convert it to FBX 7.0 (2011) or newer, for example with Autodesk FBX Converter.`);
  }
  return { kind, version };
}
