# FBX Viewer

A Microsoft Edge and Google Chrome extension (Manifest V3) for viewing FBX 3D models. Models are read and drawn on your own computer; nothing is uploaded.

## Install

1. Get the `dist` folder: unzip `fbx-viewer-<version>.zip`, or build it (below).
2. Open `edge://extensions` or `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

## Use

- **From your computer:** click the toolbar icon, then drop in an `.fbx` file. Include its texture images, or drop the whole folder or a `.zip`.
- **From the web:** right-click a link to an `.fbx` file and choose **Open in FBX Viewer**. If the site blocks the download, the viewer asks for access to that one site. Links to files on GitHub and GitLab work too.

Drag to rotate, scroll to zoom, right-drag to pan. `F` resets the view and `Space` plays or pauses.

The viewer shows materials, solid, wireframe or normals, plays animations, displays the skeleton, lists the objects and model statistics, and saves the view as a PNG. If textures are missing it names them; drop the images in to apply them.

### Rigs

The **Rig** section says whether the file is rigged and lists problems such as vertices that follow no bone. Its buttons (or the `R` key) switch between the model, the skeleton inside a see-through model, and the skin weights. Choose a bone, there or under **Objects**, to see how strongly it pulls each part of the mesh. Blend shapes get a slider each, and the **UV checker** shading shows how textures are laid out.

## Limits

- FBX 7.0 (2011) or newer, text or binary. Older files need converting first.
- Textures: PNG, JPEG, WebP, BMP, GIF, AVIF and TGA. For a PSD, TIFF or DDS texture, supply an image with the same name in one of those formats.
- Materials are approximated; shaders specific to Maya, 3ds Max and similar are not reproduced.
- Up to four bones per vertex are used; the rig check says when a file has more.
- Browsers do not let extensions open `.fbx` files on double-click, so use the toolbar icon.

## Develop

Needs Node 20.12 or newer.

```bash
npm install
npm run build     # writes dist/
npm run watch     # rebuilds on change; reload the extension to see it
npm run package   # also writes the .zip for the Chrome and Edge stores
npm test          # browser tests are skipped unless Playwright is installed
```

| File | Purpose |
| --- | --- |
| `src/background.js` | Toolbar button and right-click menu |
| `src/viewer.js` | The viewer page: opening files, panel, playback |
| `src/stage.js` | 3D scene, camera and view modes |
| `src/rig.js` | Rig check and skin weight colours |
| `src/load.js` | Downloading, FBX parsing and finding textures |
| `src/files.js` | File and URL helpers |

Permissions: `contextMenus` for the right-click item. Website access is optional and requested per site.

Built with [three.js](https://threejs.org) (MIT).
