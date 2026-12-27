#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Stitch Tianyige image tiles into one page JPEG.

Usage:
    python stitch_grid.py <out.jpg> <columns> <tile1> <tile2> ...

Tiles are row-major. Column widths come from the first row, row heights from
the first tile of each row. Requires Pillow (already part of the DSH runtime).
"""
import sys
from PIL import Image


def main():
    if len(sys.argv) < 4:
        print("Usage: stitch_grid.py <out.jpg> <columns> <tile...>", file=sys.stderr)
        sys.exit(2)
    out = sys.argv[1]
    columns = int(sys.argv[2])
    paths = sys.argv[3:]
    if columns < 1 or len(paths) % columns != 0:
        print("tile count not divisible by columns", file=sys.stderr)
        sys.exit(2)
    images = [Image.open(p).convert("RGB") for p in paths]
    rows = len(images) // columns
    widths = [images[i].width for i in range(columns)]
    heights = [images[r * columns].height for r in range(rows)]
    canvas = Image.new("RGB", (sum(widths), sum(heights)), "white")
    y = 0
    for r in range(rows):
        x = 0
        for c in range(columns):
            canvas.paste(images[r * columns + c], (x, y))
            x += widths[c]
        y += heights[r]
    canvas.save(out, "JPEG", quality=88)
    print(out)


if __name__ == "__main__":
    main()
