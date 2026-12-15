#!/bin/sh
# Rebuilds every art blueprint in scripts/art/out/ and its preview in /tmp/our-earth-art/. Run from the repo root.
# The VTuber statue reads the model from VTUBER (default: the pink-chignon-vtuber VRM export).
set -e
BLENDER="${BLENDER:-blender}"
VTUBER="${VTUBER:-$HOME/Documents/random/pink-chignon-vtuber/v3/out/pink_vtuber.vrm}"
mkdir -p scripts/art/out /tmp/our-earth-art
for piece in tree:20 rocket:26 duck:14 mushroom:18 castle:18 balloon:24; do
  name="${piece%%:*}"
  "$BLENDER" -b --factory-startup -P scripts/art/pieces.py -P scripts/voxelize.py -- --piece "$name" \
    --out "scripts/art/out/$name.json" --height "${piece##*:}" --preview "/tmp/our-earth-art/$name.png"
done
"$BLENDER" -b -P scripts/voxelize.py -- --input "$VTUBER" --out scripts/art/out/vtuber.json --height 47 \
  --arms-down 80 --head-scale 1.4 --material-color face_00_skin=0 --material-color face_patch=0 \
  --material-color eyewhite=12 --material-color eyeiris=12 --preview /tmp/our-earth-art/vtuber.png
# Lower Manhattan (Financial District) from OpenStreetMap: buildings with heights, data (c) OpenStreetMap contributors (ODbL).
OSM=/tmp/our-earth-art/fidi-osm.json
[ -f "$OSM" ] || curl -s --data-urlencode 'data=[out:json][timeout:90];(way["building"](40.7000,-74.0190,40.7180,-74.0000);relation["building"](40.7000,-74.0190,40.7180,-74.0000););out body;>;out skel qt;' \
  https://maps.mail.ru/osm/tools/overpass/api/interpreter -o "$OSM"
"$BLENDER" -b --factory-startup -P scripts/art/nyc.py -P scripts/voxelize.py -- --osm "$OSM" --box 40.7070,-74.0150,40.7135,-74.0075 \
  --out scripts/art/out/nyc.json --height 98 --front +y --keep-all --preview /tmp/our-earth-art/nyc.png
python3 scripts/art/windows.py scripts/art/out/nyc.json
