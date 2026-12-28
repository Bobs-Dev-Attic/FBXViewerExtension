import { BufferAttribute, Color, SkinnedMesh } from 'three';

const UNWEIGHTED = new Color('#ff00ff');
const NO_INFLUENCE = new Color('#3a4150');

const unweighted = new WeakMap(); // geometry -> Uint8Array, 1 where a corner has no weights

/**
 * Runs the (synchronous) FBX parser while noting rig problems that it repairs silently:
 * it ties vertices without weights to the first bone, and keeps only four bones per vertex.
 */
export function recordRigProblems(parse) {
  const { normalizeSkinWeights } = SkinnedMesh.prototype;
  const { warn } = console;
  let tooManyWeights = false;
  SkinnedMesh.prototype.normalizeSkinWeights = function normalize() {
    const { skinWeight } = this.geometry.attributes;
    // Instances share a geometry; only the first visit sees the weights as stored.
    if (skinWeight && !unweighted.has(this.geometry)) {
      const mask = new Uint8Array(skinWeight.count);
      const { array } = skinWeight;
      for (let i = 0; i < mask.length; i++) {
        mask[i] = array[i * 4] + array[i * 4 + 1] + array[i * 4 + 2] + array[i * 4 + 3] > 0 ? 0 : 1;
      }
      unweighted.set(this.geometry, mask);
    }
    normalizeSkinWeights.call(this);
  };
  console.warn = (...args) => {
    if (String(args[0]).includes('more than 4 skinning weights')) tooManyWeights = true;
    warn.apply(console, args);
  };
  try {
    return { model: parse(), tooManyWeights };
  } finally {
    SkinnedMesh.prototype.normalizeSkinWeights = normalizeSkinWeights;
    console.warn = warn;
  }
}

/** FBXLoader makes one Bone per mesh for a shared bone; the copies have the same ID. */
export const sameBone = (a, b) => !!a && !!b && (a === b || (a.ID !== undefined && a.ID === b.ID));

export function inspectRig(model) {
  const bones = new Map();
  const shapes = new Map();
  const used = new Set();
  const seen = new Set();
  const result = { meshes: 0, skinned: 0, attached: 0, unweighted: 0, maxInfluences: 0 };

  model.traverse((object) => {
    if (object.isBone) {
      const key = object.ID ?? object.uuid;
      if (!bones.has(key)) bones.set(key, object);
    }
    if (!object.isMesh) return;
    result.meshes++;
    for (const [name, index] of Object.entries(object.morphTargetDictionary ?? {})) {
      if (!shapes.has(name)) shapes.set(name, []);
      shapes.get(name).push({ mesh: object, index });
    }
    if (!object.isSkinnedMesh) {
      for (let p = object.parent; p; p = p.parent) {
        if (p.isBone) {
          result.attached++;
          break;
        }
      }
      return;
    }
    result.skinned++;
    if (seen.has(object.geometry)) return;
    seen.add(object.geometry);

    const { skinIndex, skinWeight, position } = object.geometry.attributes;
    const mask = unweighted.get(object.geometry);
    const loose = new Set(); // corners are not shared, so count distinct positions
    for (let i = 0; i < skinWeight.count; i++) {
      if (mask?.[i]) {
        loose.add(`${position.getX(i)},${position.getY(i)},${position.getZ(i)}`);
        continue;
      }
      let influences = 0;
      for (let k = i * 4; k < i * 4 + 4; k++) {
        if (skinWeight.array[k] <= 0) continue;
        influences++;
        const bone = object.skeleton.bones[skinIndex.array[k]];
        if (bone) used.add(bone.ID ?? bone.uuid);
      }
      result.maxInfluences = Math.max(result.maxInfluences, influences);
    }
    result.unweighted += loose.size;
  });

  return {
    ...result,
    bones: [...bones.values()],
    shapes: [...shapes].map(([name, targets]) => ({ name, targets })),
    unusedBones: [...bones].filter(([key]) => !used.has(key)).map(([, bone]) => bone.name),
  };
}

/** Well separated hues, stable for a bone within a skeleton. */
const boneColour = (index) => new Color().setHSL((index * 0.618034) % 1, 0.75, index % 2 ? 0.42 : 0.6);

/**
 * Colours each corner by its weights: a heat scale for one bone, or a blend of
 * bone colours when no bone is chosen.
 */
export function weightColours(mesh, selectedBone) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const mask = unweighted.get(mesh.geometry);
  const { bones } = mesh.skeleton;
  const palette = bones.map((_, i) => boneColour(i));
  const selected = bones.map((bone) => sameBone(bone, selectedBone));
  const colours = new Float32Array(skinWeight.count * 3);
  const c = new Color();
  for (let i = 0; i < skinWeight.count; i++) {
    if (mask?.[i]) {
      c.copy(UNWEIGHTED);
    } else if (selectedBone) {
      let weight = 0;
      for (let k = i * 4; k < i * 4 + 4; k++) if (selected[skinIndex.array[k]]) weight += skinWeight.array[k];
      if (weight > 0.001) c.setHSL((1 - Math.min(weight, 1)) * 0.667, 1, 0.5);
      else c.copy(NO_INFLUENCE);
    } else {
      c.setRGB(0, 0, 0);
      for (let k = i * 4; k < i * 4 + 4; k++) {
        const colour = palette[skinIndex.array[k]];
        const weight = skinWeight.array[k];
        if (!colour || !weight) continue;
        c.r += colour.r * weight;
        c.g += colour.g * weight;
        c.b += colour.b * weight;
      }
    }
    c.toArray(colours, i * 3);
  }
  return new BufferAttribute(colours, 3);
}
