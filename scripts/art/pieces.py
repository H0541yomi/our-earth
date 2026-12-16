"""
Builds one simple 3D art piece from Blender primitives in palette colors, front facing -Y, for scripts/voxelize.py to turn
into blocks. Run both in one Blender process (see scripts/art/make.sh):
  blender -b --factory-startup -P scripts/art/pieces.py -P scripts/voxelize.py -- --piece rocket --out rocket.json --height 26
Pieces: tree, rocket, duck, mushroom, castle, balloon, windmill, snowman, lighthouse.
"""
import argparse
import math
import sys

import bmesh
import bpy

materials = {}


def material(hex_code):
    """Returns a flat material for a PALETTE hex color, made once per color."""
    if hex_code not in materials:
        linear = [((int(hex_code[index:index + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for index in (1, 3, 5)]
        made = bpy.data.materials.new(hex_code)
        made.diffuse_color = (*linear, 1.0)
        if made.node_tree and "Principled BSDF" in made.node_tree.nodes:
            made.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*linear, 1.0)
        materials[hex_code] = made
    return materials[hex_code]


def add(kind, color, location, scale=(1, 1, 1), rotation=(0, 0, 0), **shape):
    """Adds one mesh primitive (cube, cylinder, cone, uv_sphere, ico_sphere, torus) in a color and returns it."""
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(location=location, rotation=rotation, **shape)
    added = bpy.context.active_object
    added.scale = scale
    added.data.materials.append(material(color))
    return added


def cut_below(added, height):
    """Deletes the vertices of an object below a local height, e.g. to turn a sphere into a dome."""
    mesh = bmesh.new()
    mesh.from_mesh(added.data)
    bmesh.ops.delete(mesh, geom=[vertex for vertex in mesh.verts if vertex.co.z < height], context="VERTS")
    mesh.to_mesh(added.data)
    mesh.free()


def tree():
    """A low-poly round tree: brown trunk, three faceted green canopy blobs."""
    add("cylinder", "#A06A42", (0, 0, 3), radius=0.9, depth=6)
    add("ico_sphere", "#02BE01", (0, 0, 9.5), subdivisions=1, radius=4.5)
    add("ico_sphere", "#94E044", (1.6, 0.6, 12.5), subdivisions=1, radius=3.2)
    add("ico_sphere", "#02BE01", (-2.2, -0.8, 11.5), subdivisions=1, radius=2.8)


def rocket():
    """A white rocket standing on four red fins, red nose and band, blue porthole, orange and yellow exhaust flame."""
    add("cylinder", "#FFFFFF", (0, 0, 9), radius=2, depth=12)
    add("cone", "#E50000", (0, 0, 17.5), radius1=2, radius2=0, depth=5)
    add("cylinder", "#E50000", (0, 0, 12.8), radius=2.05, depth=0.8)
    add("cylinder", "#0083C7", (0, -1.95, 10), rotation=(math.pi / 2, 0, 0), radius=0.9, depth=0.5)
    for quarter in range(4):
        angle = quarter * math.pi / 2 + math.pi / 4
        add("cube", "#E50000", (2.6 * math.sin(angle), 2.6 * math.cos(angle), 3), scale=(0.3, 1.0, 2.6), rotation=(0, 0, -angle))
    add("cone", "#E59500", (0, 0, 1.6), rotation=(math.pi, 0, 0), radius1=1.6, radius2=0.3, depth=3.2)
    add("cone", "#E5D900", (0, 0, 1.2), rotation=(math.pi, 0, 0), radius1=1.0, radius2=0.2, depth=2.4)


def duck():
    """A yellow rubber duck: oval body with a raised tail, round head, orange beak, black eyes."""
    add("uv_sphere", "#E5D900", (0, 0.3, 2.3), scale=(1, 1.3, 0.75), radius=3)
    add("cone", "#E5D900", (0, 3.6, 3.4), rotation=(-math.radians(55), 0, 0), radius1=1.4, radius2=0.2, depth=2.2)
    add("uv_sphere", "#E5D900", (0, -2.0, 5.7), radius=1.9)
    add("uv_sphere", "#E59500", (0, -4.0, 5.3), scale=(1, 1.1, 0.45), radius=0.95)
    for side in (-1, 1):
        add("uv_sphere", "#222222", (side * 0.85, -3.55, 6.3), radius=0.4)


def mushroom():
    """A mushroom house: red dome cap with white spots, white stem with a brown door and blue round windows, grass ring."""
    cap = add("uv_sphere", "#E50000", (0, 0, 6), scale=(1, 1, 0.75), radius=4.6)
    cut_below(cap, -0.05)
    add("cylinder", "#E4E4E4", (0, 0, 6), radius=4.6, depth=0.3)
    for azimuth, elevation in ((200, 35), (250, 20), (300, 45), (160, 15), (90, 40), (20, 25), (0, 70)):
        theta, phi = math.radians(azimuth), math.radians(elevation)
        add("uv_sphere", "#FFFFFF", (4.6 * math.cos(phi) * math.cos(theta), 4.6 * math.cos(phi) * math.sin(theta), 6 + 3.45 * math.sin(phi)), radius=0.9)
    add("cylinder", "#FFFFFF", (0, 0, 3), radius=2.6, depth=6)
    add("cube", "#A06A42", (0, -2.5, 1.4), scale=(0.8, 0.3, 1.4))
    for side in (-1, 1):
        add("cylinder", "#0083C7", (side * 1.6, -2.15, 3.8), rotation=(math.pi / 2, 0, side * math.radians(35)), radius=0.55, depth=0.4)
    add("cylinder", "#02BE01", (0, 0, 0.2), radius=3.8, depth=0.4)


def castle():
    """A small castle: grey curtain walls with battlements around a paved yard, four round towers with red roofs, a dark gate, a flag on the keep."""
    half = 8
    for x, y, sx, sy in ((0, -half, half, 0.6), (0, half, half, 0.6), (-half, 0, 0.6, half), (half, 0, 0.6, half)):
        add("cube", "#888888", (x, y, 3), scale=(sx, sy, 3))
    add("cube", "#888888", (0, 0, 0.3), scale=(half, half, 0.3))
    for step in (-4.8, -1.6, 1.6, 4.8):
        for x, y in ((step, -half), (step, half), (-half, step), (half, step)):
            add("cube", "#888888", (x, y, 6.6), scale=(0.65, 0.65, 0.6))
    for x in (-half, half):
        for y in (-half, half):
            add("cylinder", "#888888", (x, y, 4.5), radius=2, depth=9)
            add("cone", "#E50000", (x, y, 11), radius1=2.6, radius2=0, depth=4)
    add("cube", "#E4E4E4", (0, 0, 5.5), scale=(3, 3, 5.5))
    add("cone", "#0083C7", (0, 0, 13), rotation=(0, 0, math.pi / 4), vertices=4, radius1=4.4, radius2=0, depth=3)
    add("cylinder", "#222222", (0, 0, 16), radius=0.15, depth=3)
    add("cube", "#E50000", (0.9, 0, 17), scale=(0.9, 0.15, 0.5))
    add("cube", "#222222", (0, -half, 1.8), scale=(1.4, 0.8, 1.8))


def balloon():
    """A red heart balloon tied by a long string to a small grey weight on the ground."""
    for side in (-1, 1):
        add("uv_sphere", "#E50000", (side * 1.45, 0, 17), scale=(1, 0.6, 1), radius=2.2)
    add("cone", "#E50000", (0, 0, 14.6), rotation=(math.pi, 0, 0), scale=(1, 0.6, 1), radius1=3.5, radius2=0, depth=4.6)
    add("cone", "#E50000", (0, 0, 12.1), radius1=0.5, radius2=0, depth=0.8)
    add("cylinder", "#888888", (0, 0, 6.2), radius=0.12, depth=11.6)
    add("cube", "#888888", (0, 0, 0.5), scale=(0.6, 0.6, 0.5))


def windmill():
    """A Dutch windmill: tapered brown tower on a grey base, dark cap, four white sails on a hub facing front."""
    add("cube", "#888888", (0, 0, 1), scale=(4, 4, 1))
    add("cone", "#A06A42", (0, 0, 8), vertices=8, radius1=3.4, radius2=2.2, depth=14)
    add("cone", "#222222", (0, 0, 16.5), vertices=8, radius1=2.8, radius2=0.4, depth=3)
    add("cube", "#222222", (0, -2.2, 6), scale=(0.8, 0.4, 1.4))
    add("cylinder", "#E4E4E4", (0, -3, 14), rotation=(math.pi / 2, 0, 0), radius=0.8, depth=1.4)
    for quarter in range(4):
        angle = quarter * math.pi / 2 + math.radians(20)
        add("cube", "#FFFFFF", (5 * math.sin(angle), -3.4, 14 + 5 * math.cos(angle)), scale=(0.9, 0.2, 4.2), rotation=(0, angle, 0))


def snowman():
    """A snowman: three white snowballs, black coal eyes and buttons, an orange carrot nose, a black top hat and a red scarf."""
    add("uv_sphere", "#FFFFFF", (0, 0, 3.4), radius=3.6)
    add("uv_sphere", "#FFFFFF", (0, 0, 8.6), radius=2.7)
    add("uv_sphere", "#FFFFFF", (0, 0, 12.6), radius=2)
    add("cylinder", "#E50000", (0, 0, 10.9), radius=2.1, depth=0.9)
    add("cube", "#E50000", (1.3, -1.9, 9.4), scale=(0.6, 0.3, 1.4))
    add("cone", "#E59500", (0, -2.6, 12.6), rotation=(math.pi / 2, 0, 0), radius1=0.45, radius2=0, depth=2)
    for side in (-1, 1):
        add("uv_sphere", "#222222", (side * 0.8, -2.0, 13.4), radius=0.55)
    for height, depth in ((9.2, -2.75), (7.4, -2.6), (4.6, -3.65)):
        add("uv_sphere", "#222222", (0, depth, height), radius=0.55)
    add("cylinder", "#222222", (0, 0, 14.4), radius=2.4, depth=0.4)
    add("cylinder", "#222222", (0, 0, 16), radius=1.5, depth=3)


def lighthouse():
    """A lighthouse on a rock: red and white striped tapered tower, black gallery, yellow lantern, red dome roof."""
    add("cylinder", "#888888", (0, 0, 1), vertices=10, radius=4.5, depth=2)
    for band in range(5):
        add("cone", "#E50000" if band % 2 == 0 else "#FFFFFF", (0, 0, 3.6 + band * 3.2), radius1=2.8 - band * 0.25, radius2=2.55 - band * 0.25, depth=3.2)
    add("cylinder", "#222222", (0, 0, 19.6), radius=2.6, depth=0.8)
    add("cylinder", "#E5D900", (0, 0, 21.2), radius=1.4, depth=2.4)
    dome = add("uv_sphere", "#E50000", (0, 0, 22.4), radius=1.7)
    cut_below(dome, -0.05)


PIECES = {builder.__name__: builder for builder in (tree, rocket, duck, mushroom, castle, balloon, windmill, snowman, lighthouse)}


def main():
    """Empties the scene and builds the piece named by --piece."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--piece", required=True, choices=sorted(PIECES))
    options = parser.parse_known_args(sys.argv[sys.argv.index("--") + 1:])[0]
    for scene_object in list(bpy.data.objects):
        bpy.data.objects.remove(scene_object)
    PIECES[options.piece]()


main()
