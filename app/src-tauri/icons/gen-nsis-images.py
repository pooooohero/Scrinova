# -*- coding: utf-8 -*-
"""生成 Scrinova NSIS 安装器品牌图：headerImage 150x57 + sidebarImage 164x314 (BMP)。

sidebar 自带完整品牌设计（绿带字标 + 标语 + 中央静态 LOGO + 纹样装饰），
独立承担安装器欢迎/完成页的品牌展示（2026-10-20 定稿纯静态，无运行时动画）。
⚠️ PIL ImageDraw 在 RGBA 上直绘半透明色=替换像素，所有半透明元素必须
画在独立图层上再 alpha_composite（踩坑：渐变条变实心绿条）。
用法：python gen-nsis-images.py
"""
import math
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ICON = os.path.join(HERE, "icon.png")
OUT_HEADER = os.path.join(HERE, "nsis-header.bmp")
OUT_SIDEBAR = os.path.join(HERE, "nsis-sidebar.bmp")

BG = (245, 247, 246, 255)        # 浅灰绿底
ACCENT = (21, 122, 77, 255)      # 匣绿 #157A4D
GREY = (110, 122, 116, 255)
F_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"
F_REG = r"C:\Windows\Fonts\msyh.ttc"

src = Image.open(ICON).convert("RGBA")


def blend_hexagon(dr, cx, cy, r, width, color):
    """画正六边形轮廓（点朝上）"""
    pts = []
    for i in range(6):
        a = math.pi / 3 * i + math.pi / 6
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    dr.polygon(pts, outline=color, width=width)


# ---------- header 150x57：logo + 品牌色块条 ----------
h = Image.new("RGBA", (150, 57), BG)
logo = src.resize((41, 41), Image.LANCZOS)
h.paste(logo, (8, 8), logo)
hd = ImageDraw.Draw(h)
hd.rounded_rectangle([57, 22, 142, 35], radius=6, fill=ACCENT)
hd.ellipse([66, 28 - 4, 66 + 8, 28 + 4], fill=(255, 255, 255, 255))
hd.ellipse([78, 28 - 3, 78 + 6, 28 + 3], fill=(255, 255, 255, 255))
hd.ellipse([88, 28 - 2, 88 + 4, 28 + 2], fill=(255, 255, 255, 255))
h.convert("RGB").save(OUT_HEADER, "BMP")

# ---------- sidebar 164x314 ----------
s = Image.new("RGBA", (164, 314), BG)

# 装饰层（独立图层，保证 alpha 混合正确）
deco = Image.new("RGBA", (164, 314), (0, 0, 0, 0))
dd = ImageDraw.Draw(deco)
# 六边形水纹（右上 / 左下）
blend_hexagon(dd, 138, 74, 26, 2, (21, 122, 77, 26))
blend_hexagon(dd, 150, 96, 14, 2, (21, 122, 77, 18))
blend_hexagon(dd, 22, 236, 20, 2, (21, 122, 77, 22))
s = Image.alpha_composite(s, deco)

sd = ImageDraw.Draw(s)
# 顶部品牌绿带 40px + 白色字标
sd.rectangle([0, 0, 163, 39], fill=ACCENT)
f_word = ImageFont.truetype(F_BOLD, 17)
tw = sd.textlength("Scrinova", font=f_word)
sd.text(((164 - tw) / 2, 10), "Scrinova", font=f_word, fill=(255, 255, 255, 255))
# 标语
f_tag = ImageFont.truetype(F_REG, 10)
tag = "本地优先的密码管理器"
tw2 = sd.textlength(tag, font=f_tag)
sd.text(((164 - tw2) / 2, 48), tag, font=f_tag, fill=GREY)

# 中央静态 LOGO（96x96，与动画帧同规格且严格同心——动画控件以位图矩形几何
# 居中覆盖，偏移会让白底帧盖不住静态 LOGO 边缘）
logo96 = src.resize((96, 96), Image.LANCZOS)
s.paste(logo96, ((164 - 96) // 2, (314 - 96) // 2), logo96)

# 底部点缀：绿 pill + 三粒点（画在装饰层再合成，避免 alpha 替换）
deco2 = Image.new("RGBA", (164, 314), (0, 0, 0, 0))
d2 = ImageDraw.Draw(deco2)
d2.rounded_rectangle([40, 268, 124, 282], radius=7, fill=(21, 122, 77, 36))
for i, w_ in enumerate((5, 4, 3)):
    cx = 70 + i * 14
    d2.ellipse([cx - w_, 275 - w_, cx + w_, 275 + w_], fill=(21, 122, 77, 110))
s = Image.alpha_composite(s, deco2)

s.convert("RGB").save(OUT_SIDEBAR, "BMP")
print("OK:", OUT_HEADER, OUT_SIDEBAR, sep="\n  ")
