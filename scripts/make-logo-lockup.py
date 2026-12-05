# -*- coding: utf-8 -*-
"""
CloudDeck 横向品牌组合（图标 + 字标）
用主标 PNG 与系统字体排版，保证与图标完全一致的配色与比例。

输出:
  build/logo/clouddeck-lockup-paper.png   米纸底
  build/logo/clouddeck-lockup-dark.png    墨绿底
  build/logo/clouddeck-lockup-alpha.png   透明底
用法: python scripts/make-logo-lockup.py
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOGO_DIR = os.path.join(ROOT, "build", "logo")
MARK = os.path.join(LOGO_DIR, "clouddeck-logo-1024.png")

PAPER = (244, 240, 228, 255)
GREEN = (51, 84, 74, 255)
INK = (43, 58, 51, 255)
RUST = (169, 85, 47, 255)
ON_GREEN = (246, 242, 230, 255)

W, H = 2400, 800
ICON = 440
GAP = 76
FONT_PATH = r"C:\Windows\Fonts\segoeuib.ttf"
TEXT_SIZE = 208
TRACKING = 4
WORD = "CloudDeck"


def draw_tracked(draw, xy, text, font, fill, spacing):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + spacing


def tracked_width(draw, text, font, spacing):
    return sum(draw.textlength(c, font=font) for c in text) + spacing * (len(text) - 1)


def build(bg, fg, dot, out_name, mark_file="clouddeck-logo-1024.png"):
    canvas = Image.new("RGBA", (W, H), bg)
    mark = Image.open(os.path.join(LOGO_DIR, mark_file)).convert("RGBA").resize((ICON, ICON), Image.LANCZOS)

    font = ImageFont.truetype(FONT_PATH, TEXT_SIZE)
    probe = ImageDraw.Draw(canvas)
    tw = tracked_width(probe, WORD, font, TRACKING)
    dot_gap = 26
    dot_size = 24
    total = ICON + GAP + tw + dot_gap + dot_size
    start_x = int((W - total) // 2)
    tw = int(tw)

    canvas.alpha_composite(mark, (start_x, (H - ICON) // 2))

    draw = ImageDraw.Draw(canvas)
    text_x = start_x + ICON + GAP
    # 用文字实际包围盒做视觉居中
    bbox = font.getbbox(WORD)
    text_y = (H - (bbox[3] + bbox[1])) // 2
    draw_tracked(draw, (text_x, text_y), WORD, font, fg, TRACKING)

    dy = text_y + bbox[3] - dot_size
    draw.rectangle(
        [text_x + tw + dot_gap, dy, text_x + tw + dot_gap + dot_size, dy + dot_size],
        fill=dot,
    )

    canvas.save(os.path.join(LOGO_DIR, out_name))
    print("saved", out_name)


def make_light_mark():
    """把主标里的墨绿方块底去掉，只留米色云手柄 + 金线 + 赭石点，用于深色背景。"""
    import numpy as np

    src = np.array(Image.open(MARK).convert("RGBA")).astype(np.float32)
    r, g, b = src[:, :, 0], src[:, :, 1], src[:, :, 2]
    dist = np.sqrt((r - GREEN[0]) ** 2 + (g - GREEN[1]) ** 2 + (b - GREEN[2]) ** 2)

    # 把墨绿底平滑替换成米色，避免边缘残留暗线；金线/赭石点距离远，基本不受影响
    # 深灰绿的描边也一并拉成米色；赭石点偏红，单独保护
    reddish = np.clip((r - g - 20.0) / 30.0, 0.0, 1.0)
    w = np.clip((145.0 - dist) / 45.0, 0.0, 1.0) * (1.0 - reddish)
    w = w[:, :, None]
    target = np.array([PAPER[0], PAPER[1], PAPER[2]], dtype=np.float32)
    rgb = src[:, :, :3] + (target - src[:, :, :3]) * w

    # 距离越接近墨绿越透明，边缘自然渐变
    alpha = np.clip((dist - 30.0) / 45.0, 0.0, 1.0) * (src[:, :, 3] / 255.0) * 255.0

    out = np.dstack([np.clip(rgb, 0, 255), np.clip(alpha, 0, 255)])
    img = Image.fromarray(out.astype(np.uint8), "RGBA")
    img = img.crop(img.split()[-1].getbbox())
    side = max(img.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.size[0]) // 2, (side - img.size[1]) // 2))
    canvas.resize((1024, 1024), Image.LANCZOS).save(os.path.join(LOGO_DIR, "clouddeck-mark-light.png"))
    print("saved clouddeck-mark-light.png")


def main():
    make_light_mark()
    build(PAPER, INK, RUST, "clouddeck-lockup-paper.png")
    build(GREEN, ON_GREEN, (201, 169, 97, 255), "clouddeck-lockup-dark.png", "clouddeck-mark-light.png")
    build((0, 0, 0, 0), INK, RUST, "clouddeck-lockup-alpha.png")


if __name__ == "__main__":
    main()
