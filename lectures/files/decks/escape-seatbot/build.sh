#!/bin/bash
# Build a lab guide in a temporary mirror: <2026>/.guide-build/decks/{oslib, labkit, ..., <deck>}
set -e
R=/e/Development/2026; DECK="$1"
SRC=$R/ITC-I4GIC-OS/lectures/files/decks
M=$R/.guide-build/decks
rm -rf $R/.guide-build; mkdir -p $M
cp "$R/Operating Systems/decks/"{oslib.py,oscoverart.py,osglyphs.py} $M/
cp $SRC/{labkit.py,labcoverart.py} $M/
cp -r $SRC/$DECK $M/
cd $M/$DECK
python -X utf8 gen.py
python -X utf8 render_wide.py
rm -rf $SRC/$DECK/project; cp -r $M/$DECK/project $SRC/$DECK/
ls "$R/.guide-build/Converted Slides/Labs/"
