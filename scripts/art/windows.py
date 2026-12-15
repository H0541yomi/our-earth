"""
Paints window rows onto a voxelized city blueprint (scripts/art/nyc.py + scripts/voxelize.py), in place: on every other
level, wall blocks between piers turn dark glass, or blue glass on towers; roofs (the top block of a column) stay. Also drops
the hidden ground floor under each roof (a level-0 block with nothing on top of it), which nobody can see.
  python3 scripts/art/windows.py scripts/art/out/nyc.json
"""
import json
import sys

DARK_GLASS, BLUE_GLASS, GRAY, BLACK = 3, 12, 2, 3
TOWER_BLOCKS = 45  # columns at least this tall get blue glass


def main():
    """Reads the blueprint, drops the hidden floor, recolors window blocks, and writes it back."""
    path = sys.argv[1]
    blocks = json.load(open(path))["blocks"]
    filled = {(east, north, up) for east, north, up, _ in blocks}
    blocks = [block for block in blocks if block[2] > 0 or (block[0], block[1], 1) in filled]
    tops = {}
    for east, north, up, _ in blocks:
        tops[(east, north)] = max(tops.get((east, north), 0), up)
    for block in blocks:
        east, north, up, color = block
        top = tops[(east, north)]
        if up == top or up < 2 or up % 2 == 0 or (east + north) % 4 == 0:
            continue
        block[3] = GRAY if color == BLACK else BLUE_GLASS if top >= TOWER_BLOCKS else DARK_GLASS
    json.dump({"blocks": blocks}, open(path, "w"), separators=(",", ":"))
    print(f"windows: {path}")


main()
