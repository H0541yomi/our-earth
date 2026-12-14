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
