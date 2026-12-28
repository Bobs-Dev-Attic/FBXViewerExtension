import { unzipSync } from 'fflate';
import { Vector3 } from 'three';
import { fileNameFromUrl, isFbx, isImage, isZip, toDownloadUrl } from './files.js';
import { AccessError, downloadModel, parseModel, requestAccess } from './load.js';
import { inspectRig, sameBone } from './rig.js';
import { Stage } from './stage.js';

const $ = (id) => document.getElementById(id);
const MAX_FILES = 5000;

let stage;
/** What is on screen: { name, buffer, files, baseUrl } */
let current = null;
/** FBX entries from the last drop, when there were several to choose from. */
let choices = [];
let job = null;

// ---------- Messages ----------

function busy(text) {
  $('busy').hidden = !text;
  $('busy-text').textContent = text ?? '';
}

function showMessage(title, text, action) {
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  $('message-action').hidden = !action;
  $('message-action').textContent = action?.label ?? '';
  $('message-action').onclick = action?.run ?? null;
  $('message').hidden = false;
}

const hideMessage = () => { $('message').hidden = true; };

/** Runs one load at a time; starting another cancels the previous one. */
async function run(task) {
  job?.abort();
  const controller = job = new AbortController();
  hideMessage();
  try {
    await task(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof AccessError) {
      const url = error.url;
      showMessage('Allow this download?', error.message, {
        label: `Allow ${new URL(url).hostname}`,
        // Must be called directly from the click for the browser to show its prompt.
        run: async () => { if (await requestAccess(url)) openUrl(url); },
      });
    } else {
      showMessage('Could not open this model', error.message);
    }
  } finally {
    if (job === controller) busy(null);
  }
}

// ---------- Opening ----------

/** Lets the browser paint before a long synchronous step. */
const paint = () => new Promise((resolve) => { setTimeout(resolve, 50); });

async function show(source, signal, { keepView = false } = {}) {
  busy(`Reading ${source.name}…`);
  await paint();
  signal.throwIfAborted();
  const result = await parseModel(source, signal);
  signal.throwIfAborted();
  current = source;
  const camera = keepView && { position: stage.camera.position.clone(), target: stage.controls.target.clone() };
  const rotation = stage.pivot.rotation.x;
  const features = stage.setModel(result.model);
  if (camera) {
    stage.pivot.rotation.x = rotation;
    stage.frame();
    stage.camera.position.copy(camera.position);
    stage.controls.target.copy(camera.target);
  }
  updateUi(source, result, features);
}

function openUrl(href) {
  return run(async (signal) => {
    const url = toDownloadUrl(href);
    const name = fileNameFromUrl(url);
    busy(`Downloading ${name}…`);
    let buffer;
    try {
      buffer = await downloadModel(url, {
        signal,
        onProgress: (loaded, total) => busy(`Downloading ${name}… ${total
          ? `${Math.min(100, Math.round((loaded / total) * 100))}%` : formatBytes(loaded)}`),
      });
    } catch (error) {
      if (error instanceof AccessError) error.url = url;
      throw error;
    }
    signal.throwIfAborted();
    choices = [];
    await show({ name, buffer, files: [], baseUrl: url }, signal);
  });
}

async function expandZips(entries) {
  const result = [];
  for (const entry of entries) {
    if (!isZip(entry.path)) {
      result.push(entry);
      continue;
    }
    let contents;
    try {
      contents = unzipSync(new Uint8Array(await entry.file.arrayBuffer()), {
        filter: ({ name }) => (isFbx(name) || isImage(name)) && !name.startsWith('__MACOSX/'),
      });
    } catch (error) {
      throw new Error(`${entry.path} could not be unzipped.`, { cause: error });
    }
    for (const [path, bytes] of Object.entries(contents)) result.push({ path, file: new Blob([bytes]) });
  }
  return result;
}

/** @param {{path: string, file: Blob}[] | Promise<{path: string, file: Blob}[]>} pending */
function openFiles(pending) {
  return run(async (signal) => {
    busy('Opening…');
    const entries = await expandZips(await pending);
    signal.throwIfAborted();
    const models = entries.filter((e) => isFbx(e.path)).sort((a, b) => a.path.localeCompare(b.path));
    const images = entries.filter((e) => isImage(e.path));

    if (!models.length) {
      if (!images.length) throw new Error('No FBX file was found in what you opened.');
      if (!current) throw new Error('These are texture images. Open the FBX file together with them.');
      // New images win over older ones of the same name.
      const source = { ...current, files: [...images, ...current.files] };
      await show(source, signal, { keepView: true });
      for (const choice of choices) choice.files = source.files;
      return;
    }
    const sources = models.map(({ path, file }) => ({ name: path, file, files: images }));
    await openChoice(sources[0], signal);
    choices = sources;
    updateChoices();
  });
}

async function openChoice(choice, signal) {
  const buffer = await choice.file.arrayBuffer();
  await show({ name: choice.name.split('/').pop(), path: choice.name, buffer, files: choice.files }, signal);
}

function updateChoices() {
  const select = $('model-select');
  select.hidden = choices.length < 2;
  select.replaceChildren(...choices.map((c, i) => new Option(c.name, i)));
  syncChoice();
}

/** Keeps the picker on the model that is on screen, also after a failed load. */
function syncChoice() {
  $('model-select').value = String(Math.max(0, choices.findIndex((c) => c.name === current?.path)));
}

const fromInput = (input) => [...input.files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));

async function fromDrop(transfer) {
  // Entries must be collected before the first await; the transfer is emptied after the event.
  const roots = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!roots.length) return [...transfer.files].map((file) => ({ path: file.name, file }));
  const result = [];
  const visit = async (entry) => {
    if (result.length >= MAX_FILES) return;
    if (entry.isFile) {
      if (!isFbx(entry.name) && !isImage(entry.name) && !isZip(entry.name)) return;
      const file = await new Promise((resolve, reject) => { entry.file(resolve, reject); });
      result.push({ path: entry.fullPath.replace(/^\//, ''), file });
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      // readEntries returns at most 100 entries per call.
      const batch = await new Promise((resolve, reject) => { reader.readEntries(resolve, reject); });
      if (!batch.length) break;
      for (const child of batch) await visit(child);
    }
  };
  for (const root of roots) await visit(root);
  return result;
}

// ---------- Panel ----------

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function formatLength(cm) {
  if (cm >= 100) return `${(cm / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })} m`;
  return cm >= 1
    ? `${cm.toLocaleString(undefined, { maximumFractionDigits: 1 })} cm`
    : `${(cm * 10).toLocaleString(undefined, { maximumFractionDigits: 2 })} mm`;
}

function updateUi(source, { model, format, missingTextures, tooManyWeights }, features) {
  document.body.classList.add('has-model');
  $('name').textContent = source.name;
  $('name').title = source.baseUrl ?? source.path ?? source.name;
  document.title = `${source.name} – FBX Viewer`;
  $('skeleton-row').hidden = !features.hasBones;
  $('lights-row').hidden = !features.hasLights;

  // Without geometry the skeleton is the only thing to look at.
  if (features.hasBones && !features.hasMeshes) skeletonBox().checked = true;
  stage.setView({ skeleton: skeletonBox().checked });

  let triangles = 0;
  let vertices = 0;
  let meshes = 0;
  const materials = new Set();
  model.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const { position } = o.geometry.attributes;
    // FBXLoader writes unshared corners, so this is what the GPU draws.
    vertices += position?.count ?? 0;
    triangles += (o.geometry.index?.count ?? position?.count ?? 0) / 3;
    for (const m of [o.material].flat()) materials.add(m);
  });
  const rig = inspectRig(model);
  const bones = rig.bones.length;
  const unit = model.userData.unitScaleFactor ?? 1;
  const size = stage.bounds.getSize(new Vector3()).multiplyScalar(unit);
  const stats = {
    Triangles: Math.round(triangles).toLocaleString(),
    'Drawn vertices': vertices.toLocaleString(),
    Meshes: meshes.toLocaleString(),
    Materials: materials.size.toLocaleString(),
    ...(bones && { Bones: bones.toLocaleString() }),
    ...(model.animations.length && { Animations: model.animations.length.toLocaleString() }),
    Width: formatLength(size.x),
    Height: formatLength(size.y),
    Depth: formatLength(size.z),
    'File size': formatBytes(source.buffer.byteLength),
    Format: `FBX ${format.version / 1000} ${format.kind === 'ascii' ? 'text' : 'binary'}`,
  };
  $('stats').replaceChildren(...Object.entries(stats).flatMap(([key, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = key;
    dd.textContent = value;
    return [dt, dd];
  }));

  $('missing').hidden = !missingTextures.length;
  $('missing-list').replaceChildren(...missingTextures.map((name) => {
    const li = document.createElement('li');
    li.textContent = name;
    return li;
  }));

  $('tree').replaceChildren(treeNode(model, true));
  setupRig(rig, tooManyWeights);
  updateChoices();
  setupPlayer(model.animations);
}

function kindOf(object) {
  if (object.isBone) return 'bone';
  if (object.isMesh) return 'mesh';
  if (object.isLight) return 'light';
  if (object.isCamera) return 'camera';
  if (object.isLine) return 'curve';
  return 'group';
}

/** Children are created when a node is first opened, so huge rigs stay fast. */
function treeNode(object, open = false) {
  const item = document.createElement('li');
  const row = document.createElement('div');
  row.className = 'node';

  const twist = document.createElement('button');
  twist.className = 'twist';
  const label = document.createElement('button');
  label.className = 'label';
  const name = object.name || (object === stage.model ? 'Scene' : 'Unnamed');
  const kind = document.createElement('small');
  kind.textContent = ` ${kindOf(object)}`;
  label.append(name, kind);
  label.title = 'Click to highlight, double-click to zoom to it';

  const visible = document.createElement('input');
  visible.type = 'checkbox';
  visible.checked = object.visible;
  visible.title = visible.ariaLabel = `Show ${name}`;
  visible.hidden = object.isBone || object.isLight || object.isCamera;
  visible.onchange = () => { object.visible = visible.checked; };

  row.append(twist, label, visible);
  item.append(row);

  let list = null;
  const setOpen = (value) => {
    if (value && !list) {
      list = document.createElement('ul');
      list.append(...object.children.map((child) => treeNode(child)));
      item.append(list);
    }
    if (list) list.hidden = !value;
    twist.textContent = value ? '▾' : '▸';
    twist.ariaExpanded = String(value);
  };
  twist.ariaLabel = `Expand ${name}`;
  if (object.children.length) {
    twist.onclick = () => setOpen(!list || list.hidden);
    setOpen(open);
  } else {
    twist.style.visibility = 'hidden';
  }

  label.onclick = () => {
    const wasSelected = row.classList.contains('selected');
    document.querySelector('.node.selected')?.classList.remove('selected');
    row.classList.toggle('selected', !wasSelected);
    stage.select(wasSelected ? null : object);
    if (object.isBone) {
      const index = wasSelected ? -1 : rigBones.findIndex((bone) => sameBone(bone, object));
      $('bone').value = String(index);
      stage.setWeightBone(rigBones[index] ?? null);
      updateRigView();
    }
  };
  label.ondblclick = () => stage.frame(object);
  return item;
}

// ---------- Rig ----------

let rigBones = [];
let rigShapes = [];

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** @returns {[string, 'ok' | 'warn' | 'note'][]} */
function rigFindings(rig, tooManyWeights) {
  const { bones, skinned, attached, meshes, shapes } = rig;
  if (!bones.length && !skinned) {
    return [[shapes.length ? 'No skeleton, only blend shapes.' : 'This file has no rig.', 'note']];
  }
  const found = [[`${plural(bones.length, 'bone')} in the skeleton`, bones.length ? 'ok' : 'warn']];
  if (skinned) {
    found.push([`${skinned} of ${plural(meshes, 'mesh', 'meshes')} skinned to it`, 'ok']);
    found.push(rig.unweighted
      ? [`${plural(rig.unweighted, 'vertex follows', 'vertices follow')} no bone (magenta in the skin weights view)`, 'warn']
      : ['Every skinned vertex follows a bone', 'ok']);
    found.push(tooManyWeights
      ? ['Some vertices follow more than 4 bones. Only the 4 strongest are used here, so bending may look slightly different.', 'warn']
      : [`At most ${plural(rig.maxInfluences, 'bone')} per vertex`, 'ok']);
    if (rig.unusedBones.length) {
      const names = rig.unusedBones.slice(0, 5).join(', ');
      const more = rig.unusedBones.length > 5 ? '…' : '';
      found.push([`${plural(rig.unusedBones.length, 'bone moves', 'bones move')} no vertices: ${names}${more}. ${tooManyWeights ? 'Their weights may be among those left out.' : 'Normal for roots and end markers.'}`, 'note']);
    }
  } else if (meshes && !attached) {
    found.push(['No mesh is attached to the skeleton', 'warn']);
  }
  if (attached) found.push([`${plural(attached, 'mesh', 'meshes')} attached directly to a bone`, 'note']);
  return found;
}

function setupRig(rig, tooManyWeights) {
  rigBones = rig.bones;
  rigShapes = rig.shapes;
  $('rig-tools').hidden = !rigBones.length;
  document.querySelector('[data-rig=weights]').disabled = !rig.skinned;
  $('bone').replaceChildren(new Option('All bones', -1), ...rigBones.map((bone, i) => new Option(bone.name || `Bone ${i + 1}`, i)));
  $('rig-report').replaceChildren(...rigFindings(rig, tooManyWeights).map(([text, kind]) => {
    const li = document.createElement('li');
    li.className = kind;
    li.textContent = text;
    return li;
  }));

  $('shapes').hidden = !rigShapes.length;
  $('shape-list').replaceChildren(...rigShapes.map((shape) => {
    const row = document.createElement('label');
    row.className = 'shape';
    const name = document.createElement('span');
    name.textContent = name.title = shape.name;
    shape.input = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 1, step: 0.01 });
    shape.input.oninput = () => setShape(shape, Number(shape.input.value));
    row.append(name, shape.input);
    return row;
  }));
  syncShapes();
  updateRigView();
}

function setShape({ targets }, value) {
  for (const { mesh, index } of targets) mesh.morphTargetInfluences[index] = value;
}

/** Animations drive blend shapes too, so the sliders follow what is on screen. */
function syncShapes() {
  for (const { input, targets: [{ mesh, index }] } of rigShapes) input.value = mesh.morphTargetInfluences[index];
}

const skeletonBox = () => document.querySelector('[data-view=skeleton]');

function currentRigView() {
  if ($('mode').value === 'weights') return 'weights';
  return skeletonBox().checked ? 'skeleton' : 'model';
}

function setRigView(view) {
  $('mode').value = { model: 'textured', skeleton: 'xray', weights: 'weights' }[view];
  skeletonBox().checked = view === 'skeleton';
  stage.setView({ mode: $('mode').value, skeleton: skeletonBox().checked });
  updateRigView();
}

function nextRigView() {
  const buttons = [...document.querySelectorAll('[data-rig]')].filter((button) => !button.disabled);
  const at = buttons.findIndex((button) => button.dataset.rig === currentRigView());
  setRigView(buttons[(at + 1) % buttons.length].dataset.rig);
}

function updateRigView() {
  const view = currentRigView();
  for (const button of document.querySelectorAll('[data-rig]')) button.ariaPressed = String(button.dataset.rig === view);
  $('legend').hidden = view !== 'weights' || $('bone').value === '-1';
}

// ---------- Animation ----------

let clips = [];

function setupPlayer(animations) {
  clips = animations.filter((clip) => clip.duration > 0);
  $('player').hidden = !clips.length;
  $('clip').replaceChildren(
    ...clips.map((clip, i) => new Option(clip.name || `Animation ${i + 1}`, i)),
    new Option('Rest pose', 'rest'),
  );
  if (clips.length) selectClip('0');
}

function selectClip(value) {
  const clip = clips[value] ?? null;
  stage.setClip(clip);
  $('scrub').max = clip?.duration ?? 0;
  $('scrub').disabled = $('play').disabled = !clip;
  updatePlayer();
}

function updatePlayer() {
  const { action, playing } = stage;
  syncShapes();
  $('play').textContent = playing ? 'Pause' : 'Play';
  $('scrub').value = action?.time ?? 0;
  $('time').textContent = action ? `${action.time.toFixed(2)} / ${action.getClip().duration.toFixed(2)} s` : '';
}

function togglePlay() {
  stage.togglePlay();
  updatePlayer();
}

// ---------- Wiring ----------

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'dark' ? 'Light' : 'Dark';
  stage?.setTheme(theme);
}

async function saveImage() {
  const blob = await stage.screenshot();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${current.name.replace(/\.fbx$/i, '')}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

function wire() {
  $('open').onclick = () => $('file-input').click();
  $('open-folder').onclick = () => $('folder-input').click();
  for (const id of ['file-input', 'folder-input']) {
    $(id).onchange = ({ target }) => {
      const entries = fromInput(target);
      target.value = ''; // so that picking the same file again fires a change
      if (entries.length) openFiles(entries);
    };
  }
  $('model-select').onchange = async ({ target }) => {
    await run((signal) => openChoice(choices[target.value], signal));
    syncChoice();
  };
  $('message-close').onclick = hideMessage;
  $('frame').onclick = () => stage.frame();
  $('tip').onclick = () => stage.tip();
  $('screenshot').onclick = saveImage;
  $('theme').onclick = () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', theme);
    setTheme(theme);
  };
  $('toggle-panel').onclick = () => {
    const closed = document.body.classList.toggle('panel-closed');
    $('toggle-panel').ariaExpanded = String(!closed);
  };
  $('mode').onchange = ({ target }) => {
    stage.setView({ mode: target.value });
    updateRigView();
  };
  for (const box of document.querySelectorAll('[data-view]')) {
    box.onchange = () => {
      stage.setView({ [box.dataset.view]: box.checked });
      updateRigView();
    };
  }
  for (const button of document.querySelectorAll('[data-rig]')) button.onclick = () => setRigView(button.dataset.rig);
  $('bone').onchange = ({ target }) => {
    const bone = rigBones[target.value] ?? null;
    document.querySelector('.node.selected')?.classList.remove('selected');
    stage.select(bone);
    stage.setWeightBone(bone);
    updateRigView();
  };
  $('shapes-reset').onclick = () => {
    for (const shape of rigShapes) setShape(shape, 0);
    syncShapes();
  };

  $('play').onclick = togglePlay;
  $('clip').onchange = ({ target }) => selectClip(target.value);
  $('speed').onchange = ({ target }) => { stage.speed = Number(target.value); };
  $('loop').onchange = ({ target }) => stage.setLoop(target.checked);
  $('scrub').oninput = ({ target }) => {
    stage.seek(Number(target.value));
    updatePlayer();
  };
  stage.onTick = updatePlayer;

  addEventListener('keydown', (event) => {
    if (!stage.model || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest('button, select, input')) return;
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlay();
    } else if (event.key.toLowerCase() === 'f') {
      stage.frame();
    } else if (event.key.toLowerCase() === 'r' && rigBones.length) {
      nextRigView();
    }
  });

  let depth = 0; // dragenter/leave also fire for child elements
  const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
  addEventListener('dragenter', (event) => {
    if (hasFiles(event)) $('drop-hint').hidden = ++depth === 0;
  });
  addEventListener('dragleave', (event) => {
    if (hasFiles(event)) $('drop-hint').hidden = --depth <= 0;
  });
  addEventListener('dragover', (event) => event.preventDefault());
  addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    $('drop-hint').hidden = true;
    if (hasFiles(event)) openFiles(fromDrop(event.dataTransfer));
  });
}

const theme = localStorage.getItem('theme') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
setTheme(theme);
try {
  stage = new Stage($('canvas'));
} catch (error) {
  console.error(error);
  showMessage('3D graphics are not available', 'Turn on hardware acceleration in your browser settings, then reload this page.');
}
if (stage) {
  setTheme(theme);
  wire();
  const src = new URLSearchParams(location.search).get('src');
  if (src) openUrl(src);
}
