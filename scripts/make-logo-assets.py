# -*- coding: utf-8 -*-
"""
CloudDeck logo 资源生成
1. 把 AI 出图的白底圆角方块处理成透明底（只清理从画布四角连通的白底）
2. 裁到图形包围盒，让图标在小尺寸下更饱满
3. 输出 16/32/48/64/128/256/512/1024 PNG 与多尺寸 icon.ico

用法: python scripts/make-logo-assets.py
"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOGO_DIR = os.path.join(ROOT, "build", "logo")
SRC = os.path.join(LOGO_DIR, "raw", "clouddeck-mark-1024.png")
SIZES = [16, 32, 48, 64, 128, 256, 512, 1024]


def white_to_alpha(img: Image.Image, thresh: int = 24) -> Image.Image:
    """从四角泛洪，把连通的白底变透明，保留图形内部的浅色区域。"""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    for corner in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        ImageDraw.floodfill(rgba, corner, (255, 255, 255, 0), thresh=thresh)
    return rgba


def trim_transparent(img: Image.Image, pad_ratio: float = 0.015) -> Image.Image:
    bbox = img.split()[-1].getbbox()
    if not bbox:
        return img
    pad = int(max(img.size) * pad_ratio)
    left = max(0, bbox[0] - pad)
    top = max(0, bbox[1] - pad)
    right = min(img.size[0], bbox[2] + pad)
    bottom = min(img.size[1], bbox[3] + pad)
    cropped = img.crop((left, top, right, bottom))
    side = max(cropped.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(cropped, ((side - cropped.size[0]) // 2, (side - cropped.size[1]) // 2))
    return canvas


def main() -> None:
    if not os.path.exists(SRC):
        raise SystemExit(f"缺少源图: {SRC}")

    src = Image.open(SRC).convert("RGBA")
    mark = white_to_alpha(src)
    mark = trim_transparent(mark)

    # 轻微收缩 1px 去掉泛洪后残留的白边，再平滑
    alpha = mark.split()[-1].filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.6))
    mark.putalpha(alpha)

    for size in SIZES:
        out = mark.resize((size, size), Image.LANCZOS)
        out.save(os.path.join(LOGO_DIR, f"icon-{size}.png"), optimize=True)

    master = mark.resize((1024, 1024), Image.LANCZOS)
    master.save(os.path.join(LOGO_DIR, "clouddeck-logo-1024.png"), optimize=True)

    master.save(
        os.path.join(LOGO_DIR, "clouddeck.ico"),
        sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("done:", LOGO_DIR)


if __name__ == "__main__":
    main()
