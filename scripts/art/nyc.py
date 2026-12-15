"""
Builds a Blender model of real Manhattan blocks from OpenStreetMap building outlines and heights (an Overpass JSON export,
data (c) OpenStreetMap contributors, ODbL), north along +Y, for scripts/voxelize.py to turn into blocks. Run both in one
Blender process (see scripts/art/make.sh):
  blender -b --factory-startup -P scripts/art/nyc.py -P scripts/voxelize.py -- --osm fidi.json \
    --box 40.7070,-74.0150,40.7135,-74.0075 --out nyc.json --height 98 --front +y --keep-all
Export the Overpass JSON with `way["building"](box);relation["building"](box);out body;>;out skel qt;`.
"""
import argparse
import hashlib
import json
import math
import sys

import bmesh
import bpy

METERS_PER_DEGREE = 111_320
METERS_PER_LEVEL = 3.5
# Facade colors by height class, PALETTE hex codes; each building picks one from its OSM id so reruns match.
TOWER_COLORS = ["#0083C7", "#888888", "#E4E4E4", "#222222", "#888888"]
LOWER_COLORS = ["#E4E4E4", "#A06A42", "#888888", "#FFFFFF", "#E4E4E4", "#A06A42"]
NAMED_COLORS = {"black": "#222222", "white": "#FFFFFF", "silver": "#E4E4E4", "grey": "#888888", "gray": "#888888", "brown": "#A06A42"}
materials = {}


def material(hex_code):
    """Returns a flat material for a hex color, made once per color (voxelize.py snaps it to the nearest PALETTE color)."""
    if hex_code not in materials:
        linear = [((int(hex_code[index:index + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for index in (1, 3, 5)]
        made = bpy.data.materials.new(hex_code)
        made.diffuse_color = (*linear, 1.0)
        if made.node_tree and "Principled BSDF" in made.node_tree.nodes:
            made.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*linear, 1.0)
        materials[hex_code] = made
    return materials[hex_code]


def meters(text):
    """Reads an OSM length like "417", "417 m" or "12.5m" as meters; None when missing or unreadable."""
    try:
        return float(str(text).replace("m", " ").split()[0])
    except (ValueError, IndexError):
        return None


def facade_color(element_id, tags, height):
    """Picks a building's color: its building:colour tag when readable, otherwise a height-class color chosen by its id."""
    tagged = str(tags.get("building:colour", "")).lower()
    if tagged.startswith("#") and len(tagged) == 7:
        return tagged.upper()
    if tagged in NAMED_COLORS:
        return NAMED_COLORS[tagged]
    choices = TOWER_COLORS if height >= 120 else LOWER_COLORS
    return choices[int(hashlib.md5(str(element_id).encode()).hexdigest(), 16) % len(choices)]


def extrude(ring, bottom, top, color):
    """Adds a closed prism: the ring (list of (x, y) meters) as floor and roof, walls between bottom and top."""
    mesh = bmesh.new()
    floor = mesh.faces.new([mesh.verts.new((x, y, bottom)) for x, y in ring])
    roof = bmesh.ops.extrude_face_region(mesh, geom=[floor])
    bmesh.ops.translate(mesh, vec=(0, 0, top - bottom), verts=[item for item in roof["geom"] if isinstance(item, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(mesh, faces=mesh.faces)
    data = bpy.data.meshes.new("building")
    mesh.to_mesh(data)
    mesh.free()
    data.materials.append(material(color))
    bpy.context.scene.collection.objects.link(bpy.data.objects.new("building", data))


def main():
    """Empties the scene and extrudes every finished building (and building part) whose outline center lies in --box."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--osm", required=True)
    parser.add_argument("--box", required=True, help="south,west,north,east")
    options = parser.parse_known_args(sys.argv[sys.argv.index("--") + 1:])[0]
    south, west, north, east = map(float, options.box.split(","))
    for scene_object in list(bpy.data.objects):
        bpy.data.objects.remove(scene_object)

    elements = json.load(open(options.osm))["elements"]
    nodes = {element["id"]: (element["lat"], element["lon"]) for element in elements if element["type"] == "node"}
    ways = {element["id"]: element for element in elements if element["type"] == "way"}
    middle_latitude, middle_longitude = (south + north) / 2, (west + east) / 2
    longitude_scale = math.cos(math.radians(middle_latitude))
    to_meters = lambda point: ((point[1] - middle_longitude) * METERS_PER_DEGREE * longitude_scale, (point[0] - middle_latitude) * METERS_PER_DEGREE)

    # Ways carry their own tags; a multipolygon relation lends its tags to its outer rings.
    outlines = [(way["id"], way["tags"], way["nodes"]) for way in ways.values() if "tags" in way]
    for relation in (element for element in elements if element["type"] == "relation"):
        for member in relation["members"]:
            if member["type"] == "way" and member["role"] == "outer" and member["ref"] in ways:
                outlines.append((relation["id"], relation["tags"], ways[member["ref"]]["nodes"]))

    built = 0
    for element_id, tags, node_ids in outlines:
        if tags.get("building") == "construction" or not ("building" in tags or "building:part" in tags):
            continue
        points = [nodes[node_id] for node_id in node_ids if node_id in nodes]
        if len(points) < 4 or node_ids[0] != node_ids[-1]:
            continue
        center = (sum(point[0] for point in points) / len(points), sum(point[1] for point in points) / len(points))
        if not (south <= center[0] <= north and west <= center[1] <= east):
            continue
        levels = meters(tags.get("building:levels"))
        height = meters(tags.get("height")) or meters(tags.get("building:height")) or (levels * METERS_PER_LEVEL if levels else 12)
        bottom = meters(tags.get("min_height")) or 0
        if height <= bottom:
            continue
        extrude([to_meters(point) for point in points[:-1]], bottom, height, facade_color(element_id, tags, height))
        built += 1
    print(f"nyc: extruded {built} buildings and parts")


main()
