import {
  AnimationMixer, Box3, Box3Helper, Color, DirectionalLight, DoubleSide, GridHelper, Group,
  HemisphereLight, LoopOnce, LoopRepeat, MeshNormalMaterial, MeshStandardMaterial,
  PerspectiveCamera, Scene, SkeletonHelper, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const THEMES = {
  dark: { background: '#1b1e24', gridMain: '#5a6270', grid: '#343a45' },
  light: { background: '#eef0f3', gridMain: '#98a1b0', grid: '#cfd4dc' },
};

function disposeMaterial(material) {
  for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
  material.dispose();
}

/** Owns the WebGL scene: one model at a time, plus camera, lights, helpers and playback. */
export class Stage {
  scene = new Scene();
  camera = new PerspectiveCamera(45, 1, 0.1, 1000);
  pivot = new Group();
  bounds = new Box3();
  radius = 1;
  model = null;
  mixer = null;
  action = null;
  playing = false;
  speed = 1;
  loop = true;
  onTick = null;
  #view = { mode: 'textured', grid: true, skeleton: false, doubleSided: true, fileLights: false, autoRotate: false };
  #theme = 'dark';
  #clay = new MeshStandardMaterial({ color: '#b9bec7', roughness: 0.75, side: DoubleSide });
  #normals = new MeshNormalMaterial({ side: DoubleSide });
  #wire = new MeshStandardMaterial({ color: '#5b9dff', wireframe: true });
  #meshes = [];
  #lights = [];
  #skeleton = null;
  #grid = null;
  #highlight = new Box3Helper(new Box3(), '#ffb347');
  #selected = null;
  #lastTime = 0;

  constructor(canvas) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;

    // The key light travels with the camera so whatever faces the viewer is lit.
    const key = new DirectionalLight('#ffffff', 2.4);
    key.position.set(1, 1.5, 1);
    this.camera.add(key, key.target);
    key.target.position.set(0, 0, -1);
    this.#highlight.visible = false;
    this.scene.add(this.camera, this.pivot, new HemisphereLight('#ffffff', '#8a8f99', 2.4), this.#highlight);

    new ResizeObserver(() => this.#resize()).observe(canvas.parentElement);
    this.#resize();
    this.renderer.setAnimationLoop((time) => this.#frame(time));
  }

  #resize() {
    const { clientWidth: w, clientHeight: h } = this.renderer.domElement.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  #frame(time) {
    const delta = Math.min((time - this.#lastTime) / 1000, 0.1);
    this.#lastTime = time;
    if (this.mixer && this.playing) {
      this.mixer.update(delta * this.speed);
      this.onTick?.();
    }
    this.controls.update(delta);
    this.#render();
  }

  #render() {
    if (this.#selected) {
      this.#highlight.box.copy(this.#boundsOf(this.#selected));
    }
    // Fit the depth range to the view: models range from millimetres to kilometres.
    const distance = this.camera.position.distanceTo(this.controls.target);
    this.camera.near = Math.max(distance - this.radius * 4, distance / 500, 1e-6);
    this.camera.far = distance + this.radius * 60;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }

  clear() {
    if (!this.model) return;
    this.mixer?.stopAllAction();
    this.mixer?.uncacheRoot(this.model);
    this.mixer = this.action = null;
    this.playing = false;
    this.select(null);
    this.#skeleton?.dispose();
    this.#skeleton?.removeFromParent();
    this.#skeleton = null;
    for (const { mesh, original } of this.#meshes) {
      mesh.geometry.dispose();
      mesh.skeleton?.dispose();
      [original].flat().forEach(disposeMaterial);
    }
    this.pivot.remove(this.model);
    this.pivot.rotation.set(0, 0, 0);
    this.model = null;
    this.#meshes = [];
    this.#lights = [];
  }

  setModel(model) {
    this.clear();
    this.model = model;
    this.pivot.add(model);
    let hasBones = false;
    model.traverse((object) => {
      if (object.isMesh || object.isLine) this.#meshes.push({ mesh: object, original: object.material });
      if (object.isLight) this.#lights.push(object);
      if (object.isBone) hasBones = true;
      // Culling uses the rest pose, which makes animated characters vanish.
      if (object.isSkinnedMesh) object.frustumCulled = false;
    });
    if (hasBones) {
      this.#skeleton = new SkeletonHelper(model);
      this.scene.add(this.#skeleton);
    }
    this.mixer = new AnimationMixer(model);
    this.mixer.addEventListener('finished', () => {
      this.playing = false;
      this.onTick?.();
    });
    this.setView({});
    this.frame();
    return { hasBones, hasLights: this.#lights.length > 0, hasMeshes: this.#meshes.length > 0 };
  }

  #boundsOf(object) {
    object.updateWorldMatrix(true, true);
    const box = new Box3().setFromObject(object);
    if (box.isEmpty()) {
      // Bones, empties and animation-only files have no geometry; use their positions.
      const point = new Vector3();
      object.traverse((o) => box.expandByPoint(o.getWorldPosition(point)));
    }
    return box;
  }

  /** Points the camera at an object, or at the whole model. */
  frame(object = this.model) {
    if (!object) return;
    const box = this.#boundsOf(object);
    if (object === this.model) {
      this.bounds.copy(box);
      this.radius = box.getSize(new Vector3()).length() / 2 || 1;
      this.#buildGrid();
    }
    const radius = box.getSize(new Vector3()).length() / 2 || this.radius / 10;
    const vertical = (this.camera.fov * Math.PI) / 360;
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect);
    const distance = (radius / Math.sin(Math.min(vertical, horizontal))) * 1.05;
    box.getCenter(this.controls.target);
    this.camera.position.set(0.6, 0.4, 1).normalize().multiplyScalar(distance).add(this.controls.target);
    this.controls.minDistance = radius / 100;
    this.controls.maxDistance = Math.max(distance, this.radius) * 20;
    this.controls.update();
  }

  #buildGrid() {
    this.#grid?.dispose();
    this.#grid?.removeFromParent();
    const { gridMain, grid } = THEMES[this.#theme];
    const cell = 10 ** Math.floor(Math.log10(this.radius));
    this.#grid = new GridHelper(cell * 40, 40, new Color(gridMain), new Color(grid));
    const center = this.bounds.getCenter(new Vector3());
    // Sit just under the model so flat undersides do not flicker against the grid.
    this.#grid.position.set(center.x, this.bounds.min.y - this.radius * 0.001, center.z);
    this.#grid.visible = this.#view.grid;
    this.scene.add(this.#grid);
  }

  setView(changes) {
    Object.assign(this.#view, changes);
    const { mode, grid, skeleton, doubleSided, fileLights, autoRotate } = this.#view;
    const override = { solid: this.#clay, normals: this.#normals, wireframe: this.#wire }[mode];
    for (const { mesh, original } of this.#meshes) {
      const many = Array.isArray(original);
      // Keep the array shape: geometry groups are only drawn with a material array.
      mesh.material = !override || mesh.isLine ? original : many ? original.map(() => override) : override;
      for (const material of [original].flat()) {
        material.side = doubleSided ? DoubleSide : 0;
        material.needsUpdate = true;
      }
    }
    for (const light of this.#lights) light.visible = fileLights;
    if (this.#grid) this.#grid.visible = grid;
    if (this.#skeleton) this.#skeleton.visible = skeleton;
    this.controls.autoRotate = autoRotate;
  }

  setTheme(theme) {
    this.#theme = theme;
    this.scene.background = new Color(THEMES[theme].background);
    if (this.#grid) this.#buildGrid();
  }

  /** Turns the model a quarter turn, for files whose up axis is recorded wrongly. */
  tip() {
    this.pivot.rotation.x -= Math.PI / 2;
    this.frame();
  }

  select(object) {
    this.#selected = object;
    this.#highlight.visible = !!object;
  }

  /** @param {import('three').AnimationClip | null} clip null shows the rest pose */
  setClip(clip) {
    this.mixer.stopAllAction();
    this.action = clip && this.mixer.clipAction(clip);
    this.playing = !!clip;
    if (!clip) return;
    this.setLoop(this.loop);
    this.action.reset().play();
    this.mixer.update(0);
  }

  setLoop(loop) {
    this.loop = loop;
    if (!this.action) return;
    this.action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
    this.action.clampWhenFinished = true;
  }

  togglePlay() {
    if (!this.action) return;
    this.playing = !this.playing;
    const { duration } = this.action.getClip();
    if (this.playing && !this.loop && this.action.time >= duration) this.action.reset().play();
  }

  seek(time) {
    if (!this.action) return;
    this.playing = false;
    // A finished one-shot action is paused and disabled until it is reset.
    this.action.reset().play();
    this.action.time = time;
    this.mixer.update(0);
  }

  screenshot() {
    this.#render();
    return new Promise((resolve) => this.renderer.domElement.toBlob(resolve, 'image/png'));
  }
}
