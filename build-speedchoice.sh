#!/bin/sh
set -eu

work=$(mktemp -d /build/speedchoice.XXXXXX)
trap 'rm -rf "$work"' EXIT
unzip -q /input.zip -d "$work"
cd /build/agbcc
sh install.sh "$work/pokefirered-speedchoice-master"
cd "$work/pokefirered-speedchoice-master"
sed -i '1i#include <stdexcept>' tools/preproc/asm_file.cpp tools/preproc/c_file.cpp
if [ "${COOP_NATIVE:-0}" = 1 ]; then
    python3 /usr/local/share/speedchoice/story-patch.py
    python3 /usr/local/share/speedchoice/journey-patch.py
    cp /usr/local/share/speedchoice/coop.h include/coop.h
    cp /usr/local/share/speedchoice/coop.c src/coop.inc
    printf '\n#include "coop.inc"\n' >> src/overworld.c
    sed -i '1i#include "coop.h"' src/overworld.c
    sed -i '/^    UpdateCameraPanning();$/a\    if (gMain.callback2 == CB2_Overworld) { if (gPaletteFade.active) CoopSuspend(); else CoopUpdate(); }' src/overworld.c
    sed -i '1i#include "coop.h"' src/main.c
    sed -i '/^    gMain.callback2 = callback;$/i\    if (gMain.callback2 != callback) CoopSuspend();' src/main.c
    grep -q 'callback2 != callback) CoopSuspend' src/main.c
fi
make -j4 NODEP=1 tools
make -j4
sha256sum pokefirered.gba
test ! -e /output/pokefirered-speedchoice.gba
cp pokefirered.gba /output/pokefirered-speedchoice.gba
cp pokefirered.map /output/pokefirered-speedchoice.map
"$DEVKITARM/bin/arm-none-eabi-nm" pokefirered.elf > /output/pokefirered-speedchoice.sym
