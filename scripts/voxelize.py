"""
Turns a 3D model into an Our Earth block blueprint: JSON {"blocks": [[east, north, up, colorIndex], ...]} in whole blocks,
up >= 0, east/north centered on the model, the model's front facing north (+north). Colors come from each surface's
texture or base color (MToon/VRM, Principled BSDF, or viewport color), snapped to the nearest PALETTE color in CIELAB.

Run:  blender -b <model.blend> -P scripts/voxelize.py -- --out blocks.json [options]
  or: blender -b -P scripts/voxelize.py -- --input <model.glb|.gltf|.obj|.fbx|.vrm> --out blocks.json [options]
Options: --height N (blocks tall, default 20), --solid (fill the inside; default is a hollow shell),
  --front +x|-x|+y|-y (the axis the model faces, default -y, Blender's front view), --arms-down DEGREES and --head-scale FACTOR (pose
  a VRM: lower T-pose arms, enlarge the head), --keep-all (keep every separate group of blocks, e.g. a city's buildings;
  default keeps only the largest), --preview out.png (render the block result), --material-color NAME=INDEX (repeatable: materials whose
  name contains NAME, case-insensitive, use PALETTE[INDEX], for when two parts snap to the same color).
"""
import argparse
import json
import math
import sys
from collections import deque

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

# Same order as PALETTE in lib/constants.ts.
PALETTE = [
    "#FFFFFF", "#E4E4E4", "#888888", "#222222",
    "#FFA7D1", "#E50000", "#E59500", "#A06A42",
    "#E5D900", "#94E044", "#02BE01", "#00D3DD",
    "#0083C7", "#0000EA", "#CF6EE4", "#820080",
]
NEIGHBOR_STEPS = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
# Face, edge or corner neighbors: blocks that touch at all.
TOUCH_STEPS = [(x, y, z) for x in (-1, 0, 1) for y in (-1, 0, 1) for z in (-1, 0, 1) if (x, y, z) != (0, 0, 0)]


def parse_arguments():
    """Reads this script's options (everything after Blender's `--`); unknown options are left for other -P scripts."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--input")
    parser.add_argument("--out", required=True)
    parser.add_argument("--height", type=int, default=20)
    parser.add_argument("--solid", action="store_true")
    parser.add_argument("--keep-all", action="store_true")
    parser.add_argument("--front", default="-y", choices=["+x", "-x", "+y", "-y"])
    parser.add_argument("--arms-down", type=float, default=0)
    parser.add_argument("--head-scale", type=float, default=1)
    parser.add_argument("--preview")
    parser.add_argument("--material-color", action="append", default=[])
    return parser.parse_known_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])[0]


def import_model(path):
    """Replaces the scene's objects with the model file at path, using the importer that matches its extension."""
    for scene_object in list(bpy.data.objects):
        bpy.data.objects.remove(scene_object)
    extension = path.lower().rsplit(".", 1)[-1]
    importers = {
        "glb": bpy.ops.import_scene.gltf, "gltf": bpy.ops.import_scene.gltf, "obj": bpy.ops.wm.obj_import,
        "fbx": bpy.ops.import_scene.fbx, "vrm": getattr(bpy.ops.import_scene, "vrm", None),
    }
    importers[extension](filepath=path)


def pose_statue(arms_down_degrees, head_scale):
    """
    Poses every VRM armature as a statue: upper arms rotated down by arms_down_degrees about the forward axis (so a T-pose
    hangs), head scaled by head_scale (a bigger head keeps the face readable in few blocks).
    """
    for armature in [item for item in bpy.data.objects if item.type == "ARMATURE"]:
        bones = armature.data.vrm_addon_extension.vrm1.humanoid.human_bones
        for bone_name in (bones.left_upper_arm.node.bone_name, bones.right_upper_arm.node.bone_name):
            pose_bone = armature.pose.bones.get(bone_name)
            if pose_bone is None:
                continue
            side = 1 if pose_bone.tail.x > pose_bone.head.x else -1
            pivot = Matrix.Translation(pose_bone.head)
            pose_bone.matrix = pivot @ Matrix.Rotation(math.radians(arms_down_degrees * side), 4, "Y") @ pivot.inverted() @ pose_bone.matrix
            bpy.context.view_layer.update()
        head = armature.pose.bones.get(bones.head.node.bone_name)
        if head is not None:
            head.scale = (head_scale, head_scale, head_scale)
    bpy.context.view_layer.update()


def srgb_to_linear(values):
    """Converts sRGB-encoded channel values (0..1) to linear light."""
    values = np.asarray(values, dtype=np.float64)
    return np.where(values <= 0.04045, values / 12.92, ((values + 0.055) / 1.055) ** 2.4)


def linear_to_lab(rgb):
    """Converts a linear sRGB color to CIELAB (D65), where straight-line distance roughly matches perceived difference."""
    xyz = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]]) @ np.clip(rgb, 0, 1)
    scaled = xyz / np.array([0.95047, 1.0, 1.08883])
    curve = np.where(scaled > 0.008856, np.cbrt(scaled), 7.787 * scaled + 16 / 116)
    return np.array([116 * curve[1] - 16, 500 * (curve[0] - curve[1]), 200 * (curve[1] - curve[2])])


PALETTE_LINEAR = [srgb_to_linear([int(code[index:index + 2], 16) / 255 for index in (1, 3, 5)]) for code in PALETTE]
PALETTE_LAB = np.array([linear_to_lab(color) for color in PALETTE_LINEAR])


def nearest_palette_index(rgb):
    """Returns the index of the PALETTE color closest to a linear color in CIELAB."""
    return int(np.argmin(np.linalg.norm(PALETTE_LAB - linear_to_lab(rgb), axis=1)))


image_cache = {}


def texels_of(image):
    """Returns an image's pixels as a linear RGBA array (height, width, 4), cached; None if it has no pixels."""
    if image is None or image.size[0] == 0:
        return None
    if image.name not in image_cache:
        buffer = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32)
        image.pixels.foreach_get(buffer)
        texels = buffer.reshape(image.size[1], image.size[0], 4).astype(np.float64)
        if not image.is_float and image.colorspace_settings.name not in ("Non-Color", "Linear Rec.709"):
            texels[..., :3] = srgb_to_linear(texels[..., :3])
        image_cache[image.name] = texels
    return image_cache[image.name]


def color_source(material):
    """Finds what colors a material's surface: (linear RGBA texels or None, linear RGBA factor). Prefers VRM MToon data."""
    if material is None:
        return None, (0.8, 0.8, 0.8, 1.0)
    extension = getattr(material, "vrm_addon_extension", None)
    if extension is not None and extension.mtoon1.enabled:
        pbr = extension.mtoon1.pbr_metallic_roughness
        return texels_of(pbr.base_color_texture.index.source), tuple(pbr.base_color_factor)
    nodes = material.node_tree.nodes if material.node_tree else []
    principled = next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None)
    if principled is not None and not principled.inputs["Base Color"].is_linked:
        return None, tuple(principled.inputs["Base Color"].default_value)
    # ponytail: a linked base color (mix, vertex color, ...) is read as its first image texture, ignoring any tint.
    image_node = next((node for node in nodes if node.type == "TEX_IMAGE" and node.image), None)
    if image_node is not None:
        return texels_of(image_node.image), (1.0, 1.0, 1.0, 1.0)
    return None, tuple(material.diffuse_color)


def collect_triangles(front, overrides):
    """
    Gathers every visible mesh triangle (modifiers and pose applied), turned so the model's front faces +Y (north), with
    each triangle's color source. overrides maps lowercase material-name parts to a palette index.
    """
    forward = {"+x": (1, 0), "-x": (-1, 0), "+y": (0, 1), "-y": (0, -1)}[front]
    right = (forward[1], -forward[0])
    depsgraph = bpy.context.evaluated_depsgraph_get()
    vertices, triangles, uvs, sources = [], [], [], []
    source_cache = {}
    for scene_object in bpy.context.scene.objects:
        if scene_object.type != "MESH" or not scene_object.visible_get() or scene_object.hide_render:
            continue
        evaluated = scene_object.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        offset = len(vertices)
        for vertex in mesh.vertices:
            world = evaluated.matrix_world @ vertex.co
            vertices.append((world.x * right[0] + world.y * right[1], world.x * forward[0] + world.y * forward[1], world.z))
        uv_layer = mesh.uv_layers.active
        slots = evaluated.material_slots
        for triangle in mesh.loop_triangles:
            triangles.append(tuple(offset + index for index in triangle.vertices))
            uvs.append([tuple(uv_layer.data[loop].uv) for loop in triangle.loops] if uv_layer else [(0, 0)] * 3)
            material = slots[triangle.material_index].material if triangle.material_index < len(slots) else None
            key = material.name if material else ""
            if key not in source_cache:
                forced = next((index for part, index in overrides.items() if part in key.lower()), None)
                source_cache[key] = color_source(material) if forced is None else (None, (*PALETTE_LINEAR[forced], 1.0))
            sources.append(source_cache[key])
        evaluated.to_mesh_clear()
    return np.array(vertices), triangles, np.array(uvs), sources


def surface_color(location, triangle_index, vertices, triangles, uvs, sources):
    """Returns the linear RGBA color of a surface point: UV-interpolated texture sample times the material factor."""
    texels, factor = sources[triangle_index]
    if texels is None:
        return np.array(factor)
    corners = vertices[list(triangles[triangle_index])]
    edge_one, edge_two, offset = corners[1] - corners[0], corners[2] - corners[0], np.array(location) - corners[0]
    dots = [edge_one @ edge_one, edge_one @ edge_two, edge_two @ edge_two, offset @ edge_one, offset @ edge_two]
    denominator = dots[0] * dots[2] - dots[1] * dots[1] or 1e-12
    weight_one = (dots[2] * dots[3] - dots[1] * dots[4]) / denominator
    weight_two = (dots[0] * dots[4] - dots[1] * dots[3]) / denominator
    uv = (1 - weight_one - weight_two) * uvs[triangle_index][0] + weight_one * uvs[triangle_index][1] + weight_two * uvs[triangle_index][2]
    height, width = texels.shape[:2]
    texel = texels[int((uv[1] % 1) * height) % height, int((uv[0] % 1) * width) % width]
    return texel * np.array(factor)


def visible_color(tree, center, outward, size, mesh):
    """
    Returns the color a viewer outside sees at a block: the first opaque surface hit by a ray from the outside air toward the
    block's center (see-through texels are skipped). Blocks with no outside neighbor take the nearest surface's color.
    """
    if outward.any():
        direction = Vector(-outward / np.linalg.norm(outward))
        origin, remaining = center - direction * size * 1.5, size * 3
        while remaining > 0:
            location, _normal, triangle_index, distance = tree.ray_cast(origin, direction, remaining)
            if location is None:
                break
            color = surface_color(location, triangle_index, *mesh)
            if color[3] >= 0.5:
                return color
            origin, remaining = location + direction * 1e-5, remaining - distance - 1e-5
    location, _normal, triangle_index, _distance = tree.find_nearest(center)
    return surface_color(location, triangle_index, *mesh)


def shifted(grid, step):
    """Returns grid moved by one cell along step, with empty (False) cells shifted in at the edge."""
    result = np.zeros_like(grid)
    source = tuple(slice(max(-offset, 0), grid.shape[axis] - max(offset, 0)) for axis, offset in enumerate(step))
    target = tuple(slice(max(offset, 0), grid.shape[axis] - max(-offset, 0)) for axis, offset in enumerate(step))
    result[target] = grid[source]
    return result


def largest_component(cells):
    """Keeps the biggest touching group of cells, which drops floating specks and stray bits."""
    remaining, best = set(cells), set()
    while remaining:
        start = remaining.pop()
        group, queue = {start}, deque([start])
        while queue:
            x, y, z = queue.popleft()
            for step in TOUCH_STEPS:
                neighbor = (x + step[0], y + step[1], z + step[2])
                if neighbor in remaining:
                    remaining.remove(neighbor)
                    group.add(neighbor)
                    queue.append(neighbor)
        best = max(best, group, key=len)
    return best


def voxelize(height_blocks, solid, front, overrides, keep_all=False):
    """Scales the scene to height_blocks tall and returns its blocks as [east, north, up, colorIndex] lists."""
    vertices, triangles, uvs, sources = collect_triangles(front, overrides)
    tree = BVHTree.FromPolygons([Vector(vertex) for vertex in vertices], triangles)
    low, high = vertices.min(axis=0), vertices.max(axis=0)
    size = (high[2] - low[2]) / max(height_blocks - 2, 1)  # the shell reaches about one block past the top and bottom
    origin = low - 2 * size  # two empty cells of padding on every side, so the outside air surrounds everything
    shape = tuple(int(math.ceil((high[axis] - low[axis]) / size)) + 4 for axis in range(3))
    center_of = lambda x, y, z: Vector(origin + (np.array([x, y, z]) + 0.5) * size)
    shell = np.zeros(shape, dtype=bool)
    for x, y, z in np.ndindex(shape):
        shell[x, y, z] = tree.find_nearest(center_of(x, y, z), size * 0.75)[0] is not None
    outside = np.zeros(shape, dtype=bool)
    outside[0, :, :] = outside[-1, :, :] = outside[:, 0, :] = outside[:, -1, :] = outside[:, :, 0] = outside[:, :, -1] = True
    outside &= ~shell
    while True:
        grown = outside.copy()
        for step in NEIGHBOR_STEPS:
            grown |= shifted(outside, step)
        grown &= ~shell
        if (grown == outside).all():
            break
        outside = grown
    exposed = np.zeros(shape, dtype=bool)
    for step in NEIGHBOR_STEPS:
        exposed |= shifted(outside, step)
    filled = ~outside if solid else ~outside & exposed
    cells = list(map(tuple, np.argwhere(filled))) if keep_all else largest_component(map(tuple, np.argwhere(filled)))
    blocks = []
    for x, y, z in cells:
        center = center_of(x, y, z)
        outward = sum((np.array(step) for step in NEIGHBOR_STEPS if outside[x + step[0], y + step[1], z + step[2]]), np.zeros(3))
        color = visible_color(tree, center, outward, size, (vertices, triangles, uvs, sources))
        blocks.append([x, y, z, nearest_palette_index(color[:3])])
    minimum = np.min(blocks, axis=0)
    maximum = np.max(blocks, axis=0)
    middle = (minimum + maximum) // 2
    return [[int(x - middle[0]), int(y - middle[1]), int(z - minimum[2]), color] for x, y, z, color in blocks]


def render_preview(blocks, path):
    """Renders the blocks twice as colored cubes into a PNG at path: front on the left, turned around (back) on the right."""
    for scene_object in list(bpy.data.objects):
        bpy.data.objects.remove(scene_object)
    width = max(block[0] for block in blocks) - min(block[0] for block in blocks) + 1
    tall = max(block[2] for block in blocks) + 1
    spacing = width + 4
    corners = np.array([[x, y, z] for x in (-0.46, 0.46) for y in (-0.46, 0.46) for z in (0.04, 0.96)])
    faces = np.array([[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]])
    points, polygons, colors = [], [], []
    for copy, turn in ((0, 1), (1, -1)):
        for east, north, up, color in blocks:
            base = len(points)
            points.extend(corners + [turn * east + (0.5 - copy) * spacing, turn * north, up])
            polygons.extend((faces + base).tolist())
            colors.extend([list(PALETTE_LINEAR[color]) + [1.0]] * 24)
    mesh = bpy.data.meshes.new("blocks")
    mesh.from_pydata(np.array(points).tolist(), [], polygons)
    attribute = mesh.color_attributes.new("color", "FLOAT_COLOR", "CORNER")
    attribute.data.foreach_set("color", np.array(colors).ravel())
    bpy.context.scene.collection.objects.link(bpy.data.objects.new("blocks", mesh))
    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = max(spacing * 2, tall * 1.4) * 1.1
    camera.location = (spacing * 0.35, 200, tall / 2 + 60)
    camera.rotation_euler = (Vector((0, 0, tall / 2)) - camera.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(camera)
    scene = bpy.context.scene
    scene.camera = camera
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "FLAT"
    scene.display.shading.show_cavity = True
    scene.display.shading.color_type = "VERTEX"
    scene.render.resolution_x, scene.render.resolution_y = 1400, 1000
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    """Runs the import, pose, voxelize, write and preview steps that the options ask for."""
    options = parse_arguments()
    if options.input:
        import_model(options.input)
    if options.arms_down or options.head_scale != 1:
        pose_statue(options.arms_down, options.head_scale)
    overrides = {part.lower(): int(index) for part, index in (item.rsplit("=", 1) for item in options.material_color)}
    blocks = voxelize(options.height, options.solid, options.front, overrides, options.keep_all)
    with open(options.out, "w") as file:
        json.dump({"blocks": blocks}, file, separators=(",", ":"))
    print(f"voxelize: {len(blocks)} blocks, {max(block[2] for block in blocks) + 1} tall -> {options.out}")
    if options.preview:
        render_preview(blocks, options.preview)


main()
