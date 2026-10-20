# -*- coding: utf-8 -*-
"""生成 Scrinova 应用图标：「密层」标识（设计规范 = 本文件，一套主几何）。

语义：信封加密的同心包裹——半透框（KEK 层）→ 实心方（DEK 层）→
芯点（数据），秘密在最里面。视觉基因：白瓷底板 + 匣绿几何三层。

【设计规范 v2（2026-10-20 定稿）】一套主几何，全尺寸（16→512）同构，
不再分 full/medium/tiny 三套变体（此前三套参数导致同一名标在三处长得不一样）。
唯一补偿项：16px 档环加粗（22/300）加深（51%），仅为小栅格存活。
  底板   白瓷渐变 + hairline，圆角 22.5%
  环     边长 230/300（边距 11.7%）、描边 18/300、透明度 41%、圆角 56/300
  实心方 140/300、圆角 40/300（环内白缝 9%）
  芯点   r 20/300（占方 14%，保实心感）
用法：python generate.py（需 Pillow），在 icons/ 目录下执行。
"""

import os

from PIL import Image, ImageDraw

S = 1024  # 超采样画布
OUT = os.path.dirname(os.path.abspath(__file__))

GREEN = (21, 122, 77, 255)   # 匣绿 #157A4D（色阶 600，品牌主色）
WHITE = (255, 255, 255, 255)
# 白瓷底板（用户定稿：浅底 + 绿标，与关于页 Logo 同构）
TILE_TOP = (255, 255, 255, 255)
TILE_BOTTOM = (245, 245, 247, 255)
EDGE_ALPHA = 26              # 底板 hairline 描边

# 主几何（比例均相对 300 栅格，图标 = 300×300）
R_TILE = 0.225           # L1 底板圆角率
FRAME_W = 230 / 300      # L2 环边长
FRAME_RX = 56 / 300      # L2 环圆角
FRAME_STROKE = 18 / 300
FRAME_ALPHA = 105        # 41%
BOX_W = 140 / 300        # L3 实心方边长
BOX_RX = 40 / 300
DOT_R = 20 / 300         # L4 芯点半径
# 16px 唯一补偿：环加粗加深
T_FRAME_STROKE = 22 / 300
T_FRAME_ALPHA = 130


def _rounded(img, w, rx, fill=None, outline=None, width=0):
    half = w / 2
    box = [S / 2 - half, S / 2 - half, S / 2 + half, S / 2 + half]
    ImageDraw.Draw(img).rounded_rectangle(box, radius=rx, fill=fill, outline=outline, width=width)


def _dot(img, r, fill):
    d = ImageDraw.Draw(img)
    d.ellipse([S / 2 - r, S / 2 - r, S / 2 + r, S / 2 + r], fill=fill)


def _tile():
    """白瓷底板：垂直微渐变 + hairline 描边（圆角 22.5%）。

    ⚠️ 半透明元素必须经 alpha_composite 烘焙成不透明像素——ImageDraw 在 RGBA
    图上是原样写入（RGB 保持纯色、alpha 单独存），直接画会让 ICO 帧在深色
    背景上把背景色混进环里，环从淡绿变成深绿（2026-10-20 实锤的根因）。"""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)],
                fill=tuple(round(TILE_TOP[i] + (TILE_BOTTOM[i] - TILE_TOP[i]) * t) for i in range(3)) + (255,))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=round(S * R_TILE), fill=255)
    img.paste(grad, (0, 0), mask)
    edge = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    _rounded(edge, 1.0, S * R_TILE, outline=(0, 0, 0, EDGE_ALPHA), width=max(2, round(S * 0.0035)))
    img = Image.alpha_composite(img, edge)
    return img


def mark(variant="master"):
    """白瓷底板 + 匣绿几何三层——一套主几何全尺寸同构。

    master：全部 ≥24px 尺寸（环 18/300、41%）
    tiny  ：仅 16px（环加粗 22/300、加深 51%，唯一补偿项）
    环先画在独立图层再 alpha_composite 烘焙，成品除四角外全不透明，
    在任意背景（白瓷页/深色任务栏）观感一致。
    """
    img = _tile()
    ring = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    if variant == "tiny":
        _rounded(ring, S * FRAME_W, S * FRAME_RX,
                 outline=(GREEN[0], GREEN[1], GREEN[2], T_FRAME_ALPHA),
                 width=round(S * T_FRAME_STROKE))
    else:
        _rounded(ring, S * FRAME_W, S * FRAME_RX,
                 outline=(GREEN[0], GREEN[1], GREEN[2], FRAME_ALPHA),
                 width=round(S * FRAME_STROKE))
    img = Image.alpha_composite(img, ring)
    _rounded(img, S * BOX_W, S * BOX_RX, fill=GREEN)
    _dot(img, S * DOT_R, WHITE)
    return img


def main():
    img = mark("master")
    img_tiny = mark("tiny")

    def save(name, size, out_dir=None, variant="master"):
        src = img_tiny if variant == "tiny" else img
        src.resize((size, size), Image.LANCZOS).save(os.path.join(out_dir or OUT, name))

    # 应用图标全套（Tauri 约定文件名）
    save("32x32.png", 32)
    save("128x128.png", 128)
    save("128x128@2x.png", 256)
    save("256x256.png", 256)
    save("icon.png", 512)
    # Windows 多尺寸 ICO：16 用 tiny 补偿版，其余全部主几何
    appends = [
        img_tiny.resize((16, 16), Image.LANCZOS),
        img.resize((24, 24), Image.LANCZOS),
        img.resize((32, 32), Image.LANCZOS),
        img.resize((48, 48), Image.LANCZOS),
    ]
    img.resize((256, 256), Image.LANCZOS).save(
        os.path.join(OUT, "icon.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
        append_images=appends,
    )
    # 源图（历史遗留命名，保持占位一致）
    img.convert("RGB").save(os.path.join(OUT, "..", "app-icon.jpg"), quality=92)

    # 浏览器扩展图标：同构，仅 16 用补偿版
    ext_dir = os.path.abspath(os.path.join(OUT, "..", "..", "..", "extension", "icons"))
    os.makedirs(ext_dir, exist_ok=True)
    save("16.png", 16, ext_dir, variant="tiny")
    save("32.png", 32, ext_dir)
    save("48.png", 48, ext_dir)
    save("128.png", 128, ext_dir)
    print("图标已生成：app-icon.jpg + 应用全套 + icon.ico + extension/icons（主几何同构，16 环补偿版）")


if __name__ == "__main__":
    main()
