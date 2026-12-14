"""Turns the framed PNGs in docs/readme into WebP (about a fifth of the size, same look) and removes the PNGs."""
import glob, os, sys
from PIL import Image

folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "readme")
for png in sorted(glob.glob(os.path.join(folder, "[0-9]-*.png"))):
    Image.open(png).convert("RGBA").save(png[:-4] + ".webp", "WEBP", quality=92, method=6)
    os.remove(png)
    print("wrote", os.path.basename(png)[:-4] + ".webp")
