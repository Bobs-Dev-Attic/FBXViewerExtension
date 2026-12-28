"""Regenerates the .fbx fixtures with Blender's own exporter:  pip install bpy && python make-fixtures.py"""
import math
import os

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def checker(path):
    image = bpy.data.images.new("checker", 64, 64)
    px = []
    for y in range(64):
        for x in range(64):
            px += (0.9, 0.3, 0.1, 1) if (x // 8 + y // 8) % 2 else (0.1, 0.4, 0.8, 1)
    image.pixels = px
    image.filepath_raw = path
    image.file_format = "PNG"
    image.save()
    return image


def textured(obj, image):
    mat = bpy.data.materials.new("Checker")
    mat.use_nodes = True
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    mat.node_tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    obj.data.materials.append(mat)


def export(name, **options):
    bpy.ops.export_scene.fbx(filepath=os.path.join(HERE, name), **options)


# A cube whose texture is a separate file, and the same cube with the texture embedded.
reset()
texture = checker(os.path.join(HERE, "checker.png"))
bpy.ops.mesh.primitive_cube_add(size=2)
bpy.context.object.name = "Crate"
textured(bpy.context.object, texture)
export("cube.fbx", path_mode="STRIP")
export("cube-embedded.fbx", path_mode="COPY", embed_textures=True)

# A two-bone arm that bends, plus a light.
reset()
bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.3, depth=4, location=(0, 0, 2))
arm = bpy.context.object
arm.name = "Arm"
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.bisect(plane_co=(0, 0, 2), plane_no=(0, 0, 1))
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.object.light_add(type="POINT", location=(3, 3, 5))
bpy.ops.object.armature_add(location=(0, 0, 0))
rig = bpy.context.object
rig.name = "Rig"
bpy.ops.object.mode_set(mode="EDIT")
lower = rig.data.edit_bones[0]
lower.name, lower.head, lower.tail = "Lower", (0, 0, 0), (0, 0, 2)
upper = rig.data.edit_bones.new("Upper")
upper.head, upper.tail, upper.parent = (0, 0, 2), (0, 0, 4), lower
bpy.ops.object.mode_set(mode="OBJECT")
for bone, inside in (("Lower", lambda z: z < 0.01), ("Upper", lambda z: z > 0.01)):
    group = arm.vertex_groups.new(name=bone)
    group.add([v.index for v in arm.data.vertices if inside(v.co.z)], 1, "REPLACE")
arm.modifiers.new("Armature", "ARMATURE").object = rig
arm.parent = rig
pose = rig.pose.bones["Upper"]
pose.rotation_mode = "XYZ"
for frame, angle in ((1, 0), (25, math.pi / 2), (49, 0)):
    pose.rotation_euler.x = angle
    pose.keyframe_insert("rotation_euler", frame=frame)
bpy.context.scene.frame_end = 49
export("arm.fbx")

# A strip with rig problems: one corner has no weights, another follows five bones, one bone is unused.
# It also has a blend shape and its own vertex colours.
reset()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, size=4, location=(0, 0, 0))
strip = bpy.context.object
strip.name = "Strip"
colours = strip.data.color_attributes.new("Colour", "BYTE_COLOR", "CORNER")
for item in colours.data:
    item.color = (0.1, 0.8, 0.1, 1)
strip.shape_key_add(name="Basis")
bulge = strip.shape_key_add(name="Bulge")
for point in bulge.data:
    point.co.z += 1.5
bpy.ops.object.armature_add(location=(0, 0, 0))
rig = bpy.context.object
rig.name = "Rig"
bpy.ops.object.mode_set(mode="EDIT")
rig.data.edit_bones[0].name = "B0"
for i in range(1, 6):
    bone = rig.data.edit_bones.new(f"B{i}")
    bone.head, bone.tail, bone.parent = (i * 0.5, 0, 0), (i * 0.5, 0, 1), rig.data.edit_bones["B0"]
bpy.ops.object.mode_set(mode="OBJECT")
everything = list(range(1, len(strip.data.vertices)))
strip.vertex_groups.new(name="B0").add(everything, 1, "REPLACE")
for i in range(1, 5):
    strip.vertex_groups.new(name=f"B{i}").add([len(strip.data.vertices) - 1], 0.5, "REPLACE")
strip.modifiers.new("Armature", "ARMATURE").object = rig
strip.parent = rig
export("rig-problems.fbx", bake_anim=False, add_leaf_bones=False, colors_type="LINEAR")
