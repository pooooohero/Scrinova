# -*- coding: utf-8 -*-
"""Generate icon.icns for macOS from icon.png (512x512 RGBA source).

ICNS container format:
  file header: b'ICNS' + u32 big-endian total length
  each entry:  4-byte type + u32 big-endian entry length (incl. 8-byte header) + PNG bytes

PNG types (size, @2x meaning):
  ic07 128px, ic08 256px, ic09 512px, ic10 1024px (512@2x),
  ic11 32px (16@2x), ic12 64px (32@2x), ic13 256px (128@2x), ic14 512px (256@2x)

Usage: python gen-icns.py  (run in this directory; writes icon.icns)
"""
import io
import struct
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SRC = HERE / "icon.png"  # 512x512 RGBA

# (type, pixel size)
ENTRIES = [
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),  # 512@2x
    (b"ic11", 32),    # 16@2x
    (b"ic12", 64),    # 32@2x
    (b"ic13", 256),   # 128@2x
    (b"ic14", 512),   # 256@2x
]


def png_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def main() -> int:
    src = Image.open(SRC).convert("RGBA")
    if src.size != (512, 512):
        print(f"unexpected source size {src.size}, expected 512x512")
        return 1

    chunks = []
    for typ, size in ENTRIES:
        if size <= src.width:
            im = src.resize((size, size), Image.LANCZOS)
        else:
            # 1024 由 512 上采样（Lanczos），仅 @2x 大图标场景使用
            im = src.resize((size, size), Image.LANCZOS)
        data = png_bytes(im)
        chunks.append(typ + struct.pack(">I", len(data) + 8) + data)
        print(f"{typ.decode()} {size}x{size}: {len(data)} bytes")

    body = b"".join(chunks)
    out = b"ICNS" + struct.pack(">I", len(body) + 8) + body
    (HERE / "icon.icns").write_bytes(out)
    print(f"icon.icns written: {len(out)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
