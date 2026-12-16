"""
Writes a block blueprint of a small Earth on a stand, for scripts/build-art.ts: a voxel globe shell (blue oceans, green
land, white ice caps) with a tilted axis, the Americas facing front (north), resting on a grey column and base.
Land comes from Natural Earth's 110m land polygons (public domain, ne_110m_land.geojson).
  python3 scripts/art/earth.py --land ne_110m_land.geojson --out scripts/art/out/earth.json [--radius 9]
"""
import argparse
import json
import math

OCEAN, LAND, TUNDRA, ICE, STAND, BASE = 12, 10, 9, 0, 2, 3  # PALETTE indices
FRONT_LONGITUDE = -60  # degrees east, the longitude that faces the blueprint's front
TILT_DEGREES = 23.4
STAND_HEIGHT = 3


def inside(longitude, latitude, ring):
    """Says whether a point lies inside one polygon ring of [longitude, latitude] pairs (even-odd ray casting)."""
    result = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > latitude) != (y2 > latitude) and longitude < x1 + (latitude - y1) * (x2 - x1) / (y2 - y1):
            result = not result
    return result


def land_polygons(path):
    """Reads the GeoJSON land file into a list of polygons, each a list of rings (outer first, then holes)."""
    polygons = []
    for feature in json.load(open(path))["features"]:
        geometry = feature["geometry"]
        polygons += [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    return polygons


def is_land(longitude, latitude, polygons):
    """Says whether a point is on land: inside some polygon's outer ring and none of its holes."""
    return any(inside(longitude, latitude, rings[0]) and not any(inside(longitude, latitude, hole) for hole in rings[1:]) for rings in polygons)


def globe_color(east, north, up, polygons):
    """Returns the PALETTE index of the globe surface in the direction (east, north, up) from its center."""
    tilt = math.radians(TILT_DEGREES)
    # Lean the axis sideways: rotate about the north (front) axis.
    east, up = east * math.cos(tilt) - up * math.sin(tilt), east * math.sin(tilt) + up * math.cos(tilt)
    length = math.sqrt(east * east + north * north + up * up)
    latitude = math.degrees(math.asin(up / length))
    # Seen from the front, east on the globe is the viewer's right, which is world west.
    longitude = (FRONT_LONGITUDE + math.degrees(math.atan2(-east, north)) + 540) % 360 - 180
    if abs(latitude) > 78:
        return ICE
    if not is_land(longitude, latitude, polygons):
        return OCEAN
    return ICE if abs(latitude) > 68 else TUNDRA if abs(latitude) > 55 else LAND


def blueprint(radius, polygons):
    """Builds the block list [east, north, up, color]: the globe's surface shell on top of the stand."""
    center = radius + STAND_HEIGHT
    solid = lambda x, y, z: x * x + y * y + z * z <= (radius + 0.5) ** 2
    blocks = []
    for x in range(-radius, radius + 1):
        for y in range(-radius, radius + 1):
            for z in range(-radius, radius + 1):
                neighbors = ((x + 1, y, z), (x - 1, y, z), (x, y + 1, z), (x, y - 1, z), (x, y, z + 1), (x, y, z - 1))
                if solid(x, y, z) and not all(solid(*neighbor) for neighbor in neighbors):
                    blocks.append([x, y, z + center, globe_color(x, y, z, polygons)])
    for x in range(-3, 4):
        for y in range(-3, 4):
            if x * x + y * y <= 10:
                blocks.append([x, y, 0, BASE])
    blocks += [[0, 0, level, STAND] for level in range(1, STAND_HEIGHT + 1) if not solid(0, 0, level - center)]
    return blocks


def main():
    """Parses the arguments and writes the blueprint JSON."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--land", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--radius", type=int, default=9)
    options = parser.parse_args()
    blocks = blueprint(options.radius, land_polygons(options.land))
    json.dump({"blocks": blocks}, open(options.out, "w"))
    print(f"earth: {len(blocks)} blocks -> {options.out}")


if __name__ == "__main__":
    main()
