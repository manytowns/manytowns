#!/usr/bin/env python3
"""Four ruined city buildings, put together from the parts of Ranitaya Studios' "City Essential" pack.

    build_ruined_shops.py <folder of the unpacked pack>

The pack's own buildings are drawn too small for our figures: its doors are 37 pixels high, ours 58.
So nothing is scaled. A part is tiled, or stretched in its flat middle only, and every pixel stays one
pixel. Then the ruin is painted on and the colors are brought to the game's palette.

Writes assets/ranitaya-city-shops/ruined-shops.png, the four side by side on whole tiles, feet on the
bottom row (packs/ruined-shops.ts says where each is). The same input always gives the same file.
"""

import json
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

REPO = Path(__file__).resolve().parents[3]
PACK = Path(sys.argv[1])
OUT = REPO / "assets/ranitaya-city-shops/ruined-shops.png"
SRC = {n: Image.open(PACK / f"Buildings/Pngs/Building{n}.png").convert("RGBA") for n in (1, 2, 3, 5)}
INK, DARK, GLASS = (20, 24, 33, 255), (14, 16, 22, 255), (96, 121, 124, 255)


def cut(n, x0, y0, x1, y1):
    return SRC[n].crop((x0, y0, x1, y1))


def nine(im, W, H, l, t, r, b, tile=False):
    a = np.array(im)
    h, w = a.shape[:2]

    def ix(N, n, p, q):
        mid, m = n - p - q, N - p - q
        return [
            *range(p),
            *(p + (k % mid if tile else min(mid - 1, k * mid // m)) for k in range(m)),
            *range(n - q, n),
        ]

    return Image.fromarray(a[np.ix_(ix(H, h, t, b), ix(W, w, l, r))])


def fill(patch, W, H, shift=0):
    """A wall or roof laid from a clean patch, every other row of patches slid along."""
    a = np.array(patch)
    h, w = a.shape[:2]
    y, x = np.mgrid[0:H, 0:W]
    return Image.fromarray(a[y % h, (x + (y // h) * shift) % w])


class Shop:
    def __init__(s, w, h, seed):
        s.w, s.h, s.rnd, s.im = w, h, random.Random(seed), Image.new("RGBA", (w, h))
        s.soot = []
        s.seed = seed

    @property
    def d(s):
        return ImageDraw.Draw(s.im)

    def put(s, im, x, y):
        s.im.alpha_composite(im, (x, y))

    def sides(s, top):
        s.d.line([(0, top), (0, s.h - 1)], fill=INK)
        s.d.line([(s.w - 1, top), (s.w - 1, s.h - 1)], fill=INK)
        s.d.line([(0, s.h - 1), (s.w - 1, s.h - 1)], fill=INK)

    def roof(s, x, y, w, h, frame, l, t, r, b, patch, shift):
        f = nine(frame, w, h, l, t, r, b, True)
        s.put(f, x, y)
        s.im.paste(fill(patch, w - l - r, h - t - b, shift), (x + l, y + t))
        for i, a in ((0, 90), (1, 60)):  # the parapet's shade on the roof
            o = Image.new("RGBA", (w - l - r, 2), (20, 16, 24, a))
            s.put(o, x + l, y + t + i * 2)

    def smashed(s, x, y, w, h, n=5):
        s.d.rectangle((x, y, x + w - 1, y + h - 1), fill=DARK)
        for _ in range(n):
            a = x + s.rnd.randrange(max(1, w - 6))
            L = s.rnd.randint(4, max(5, min(11, h // 3)))
            tip = a + s.rnd.randint(0, 6)
            s.d.polygon(
                [(a, y + h - 1), (a + 6, y + h - 1), (tip, y + h - 1 - L)]
                if s.rnd.random() < 0.55
                else [(a, y), (a + 6, y), (tip, y + L)],
                fill=GLASS,
            )
        s.soot.append((x + w // 2, y - 3, w // 2))

    def boarded(s, x, y, w, h, gap=9):
        s.d.rectangle((x, y, x + w - 1, y + h - 1), fill=DARK)
        for i in range(1, h - 6, gap):
            t = s.rnd.randint(-2, 2)
            c = s.rnd.choice([(116, 82, 54), (98, 68, 46), (130, 96, 64)])
            s.d.polygon(
                [
                    (x - 3, y + i + t),
                    (x + w + 2, y + i - t),
                    (x + w + 2, y + i - t + 6),
                    (x - 3, y + i + t + 6),
                ],
                fill=(*c, 255),
                outline=(45, 30, 26, 255),
            )
            s.d.line(
                [(x - 1, y + i + t + 1), (x + w, y + i - t + 1)], fill=(*(min(255, v + 22) for v in c), 255)
            )
            for nx, ny in ((x - 1, y + i + t + 3), (x + w, y + i - t + 3)):
                s.d.point((nx, ny), fill=(40, 36, 36, 255))

    def tear(s, x, w, y1, h, behind):
        """A rip up from an awning's hem, showing what `behind` says is there."""
        for i in range(w):
            top = y1 - int(h * (1 - abs(i / (w / 2) - 1) ** 1.4)) - s.rnd.randint(0, 2)
            for y in range(top, y1):
                s.im.putpixel((x + i, y), (26, 20, 24, 255) if y < top + 2 else behind(x + i, y))

    def hole(s, cx, cy, r, beam):
        p = [
            (
                cx + int(r * (0.7 + 0.5 * s.rnd.random()) * np.cos(t)),
                cy + int(0.75 * r * (0.7 + 0.5 * s.rnd.random()) * np.sin(t)),
            )
            for t in np.linspace(0, 6.28, 12)[:-1]
        ]
        m = Image.new("L", s.im.size)
        ImageDraw.Draw(m).polygon(p, fill=255)
        o = Image.new("RGBA", s.im.size, (18, 16, 20, 255))
        e = ImageDraw.Draw(o)
        for x in range(cx - 2 * r, cx + 2 * r, 9):
            e.line([(x + 3, cy - r), (x, cy + r)], fill=beam, width=2)
        s.im.paste(o, (0, 0), m)
        s.d.polygon(p, outline=(34, 24, 28, 255))

    def lost(s, spots, y0, course, brick, tone):
        for cx, cy in spots:
            for _ in range(6):
                x, y = (
                    cx + s.rnd.randint(-8, 6),
                    y0 + (cy - y0) // course * course + s.rnd.randint(-1, 2) * course,
                )
                if 2 < x < s.w - brick - 3:
                    s.d.rectangle((x, y, x + brick - 1, y + course - 2), fill=tone)

    def crack(s, x, y, n, tone=(44, 28, 30, 255)):
        for _ in range(n):
            s.im.putpixel((x, y), tone)
            y += 1
            x = min(s.w - 2, max(1, x + s.rnd.choice((-1, 0, 0, 1))))
            if s.rnd.random() < 0.2 and x + 1 < s.w:
                s.im.putpixel((x + 1, y - 1), tone)

    def finish(s, walls_from, greens=False, tint=(0.86, 0.80, 0.76), grey=0.38):
        a = np.array(s.im).astype(float)
        H, W = s.h, s.w
        y, x = np.mgrid[0:H, 0:W]
        rs = np.random.RandomState(s.seed)
        n = rs.rand(H // 4 + 2, W // 4 + 2).repeat(4, 0).repeat(4, 1)[:H, :W]
        # Damp and dirt in rounded blotches with hard edges.
        blot = (
            np.array(
                Image.fromarray((rs.rand(H // 9 + 2, W // 14 + 2) * 255).astype(np.uint8)).resize(
                    (W, H), Image.BICUBIC
                )
            )
            / 255
        )
        f = np.ones((H, W))
        f[blot > 0.68] = 0.95
        f[blot > 0.8] = 0.89
        f[(y > H - 22) & (blot > 0.5)] = 0.9
        for cx, cy, half in s.soot:  # smoke that came out over a broken window, in whole-pixel clumps
            f[
                (abs(x - cx) < half - (cy - y) * 0.6)
                & (y <= cy)
                & (y > cy - 12)
                & (n > 0.3)
                & (y >= walls_from)
            ] = 0.62
        rgb = a[..., :3]
        g = rgb.mean(-1, keepdims=True)
        rgb = (rgb * (1 - grey) + g * grey) * np.array(tint) * f[..., None]
        P = palette()
        P = P if greens else P[~((P[:, 1] > P[:, 0] + 4) & (P[:, 1] > P[:, 2] + 4))]
        idx = ((lab(rgb.reshape(-1, 3))[:, None] - lab(P)[None]) ** 2).sum(-1).argmin(1)
        return Image.fromarray(
            np.dstack([P[idx].reshape(H, W, 3), np.where(a[..., 3] > 127, 255, 0)]).astype(np.uint8)
        )


def lab(c):
    c = (c / 255) ** 2.2
    return (
        np.cbrt(c @ np.array([[0.4122, 0.5363, 0.0515], [0.2119, 0.6807, 0.1074], [0.0883, 0.2817, 0.63]]).T)
        @ np.array([[0.2105, 0.7936, -0.0041], [1.978, -2.4286, 0.4506], [0.0259, 0.7828, -0.8087]]).T
    )


def palette():
    P = json.loads((REPO / "packages/wa-maps/palette/liberated-lut.json").read_text())["target"]
    return np.array(
        [[int(c.lstrip("#")[i : i + 2], 16) for i in (0, 2, 4)] if isinstance(c, str) else c[:3] for c in P],
        float,
    )


def diner():
    s = Shop(192, 240, 7)
    R, F = 84, 150
    s.im.paste(fill(cut(2, 103, 71, 138, 96), 192, 156, 13), (0, R))
    s.put(nine(cut(2, 1, 158, 114, 175), 192, 22, 3, 3, 3, 3, True), 0, 218)
    s.sides(R)
    s.roof(0, 0, 192, R, cut(2, 80, 0, 161, 69), 6, 11, 6, 11, cut(2, 87, 14, 126, 52), 0)
    s.put(cut(2, 10, 56, 81, 99), 14, 20)
    s.put(cut(2, 129, 34, 153, 55), 150, 46)
    s.hole(116, 48, 17, (70, 48, 38, 255))
    s.put(nine(cut(2, 82, 58, 158, 69), 192, 9, 2, 2, 2, 2, True), 0, F - 4)
    for x, how in ((22, s.smashed), (84, s.boarded), (146, s.smashed)):
        s.put(nine(cut(2, 87, 73, 102, 98), 24, 40, 4, 4, 4, 4), x, R + 12)
        how(x + 4, R + 16, 16, 32)
    for x, how in ((12, s.boarded), (60, s.smashed)):
        s.put(nine(cut(2, 12, 141, 41, 160), 44, 40, 3, 2, 3, 3), x, 174)
        how(x + 3, 177, 38, 33)
    s.soot = s.soot[:2]
    s.put(nine(cut(2, 9, 122, 104, 141), 104, 22, 4, 2, 4, 8), 6, 160)
    inside = lambda x, y: DARK if 63 <= x < 101 and y >= 177 else (58, 40, 38, 255)
    s.tear(30, 13, 182, 14, inside)
    s.tear(74, 20, 182, 17, inside)
    s.put(nine(cut(2, 115, 132, 146, 175), 42, 66, 8, 8, 8, 6), 134, 174)
    s.smashed(145, 188, 19, 30, 3)
    s.soot.pop()
    s.lost(((62, 112), (126, 134), (118, 176), (180, 190), (8, 140)), R, 5, 7, (62, 38, 36, 255))
    s.crack(130, R + 4, 26)
    s.crack(122, F + 8, 30)
    return s.finish(R)


def corner():
    s = Shop(160, 244, 11)
    R, F = 82, 148
    s.im.paste(fill(cut(1, 18, 118, 37, 145).crop((0, 0, 1, 1)), 160, 162), (0, R))
    # tan blocks: the pack's own colours, laid in its own courses
    light, mid, seam = (214, 179, 147, 255), (193, 146, 113, 255), (168, 118, 92, 255)
    for j, y in enumerate(range(R, 244, 12)):
        s.d.rectangle((0, y, 159, y + 11), fill=light if j % 3 else mid)
        s.d.line([(0, y + 11), (159, y + 11)], fill=seam)
        for x in range((j % 2) * 13 + 5, 160, 27):
            s.d.line([(x, y), (x, y + 10)], fill=seam)
        for _ in range(4):
            x = s.rnd.randrange(150)
            s.d.rectangle((x, y + 7, x + s.rnd.randint(3, 9), y + 10), fill=mid if j % 3 else seam)
    s.put(nine(cut(1, 1, 146, 38, 161), 160, 26, 2, 2, 1, 2, True), 0, 218)
    s.sides(R)
    frame = cut(1, 0, 2, 98, 71)
    for x in range(5, 93, 11):
        frame.paste(cut(1, 47, 2, 58, 14), (x, 0))
    frame.paste(cut(1, 93, 2, 98, 71), (93, 0))
    s.roof(0, 0, 160, R, frame, 6, 11, 6, 11, cut(1, 6, 42, 66, 59), 21)
    s.put(cut(1, 6, 5, 48, 35), 12, 18)
    s.put(cut(1, 67, 38, 90, 59), 122, 22)
    s.hole(92, 48, 16, (86, 60, 44, 255))
    s.put(nine(cut(1, 1, 108, 27, 114), 160, 8, 2, 2, 1, 2, True), 0, F - 4)
    for x, how in ((14, s.boarded), (122, s.smashed)):
        s.put(nine(cut(1, 7, 75, 22, 99), 24, 40, 4, 4, 4, 4), x, R + 12)
        how(x + 4, R + 16, 16, 32)
    for x, how in ((8, s.smashed), (108, s.boarded)):
        s.put(nine(cut(1, 6, 121, 34, 148), 44, 46, 3, 3, 3, 3), x, 172)
        how(x + 3, 175, 38, 40)
    s.soot = s.soot[:1]
    sign = nine(cut(1, 26, 91, 72, 116), 72, 24, 4, 5, 4, 4).rotate(-5, Image.NEAREST, expand=True)
    s.put(sign, 46, F - 22)
    s.put(nine(cut(1, 38, 123, 60, 161), 34, 64, 6, 6, 6, 14), 63, 180)
    s.boarded(68, 186, 24, 38, 11)
    s.crack(100, R + 4, 40)
    s.crack(40, F + 6, 20)
    s.crack(150, 170, 44)
    s.lost(((30, 230), (130, 226)), 218, 5, 8, (58, 26, 30, 255))
    return s.finish(R)


def bakery():
    s = Shop(128, 230, 5)
    R, B, F = 78, 78, 130
    s.im.paste(Image.new("RGBA", (128, 152), (58, 71, 79, 255)), (0, R))
    for _ in range(34):
        x, y = s.rnd.randrange(2, 118), 134 + s.rnd.randrange(17) * 5
        s.d.rectangle((x, y, x + s.rnd.randint(3, 6), y + 2), fill=(70, 86, 94, 255))
    s.sides(R)
    s.roof(0, 0, 128, R, cut(3, 1, 1, 101, 70), 7, 11, 7, 12, cut(3, 9, 12, 93, 48), 31)
    s.hole(40, 40, 18, (74, 54, 44, 255))
    s.put(nine(cut(3, 2, 69, 101, 96), 128, 44, 4, 3, 4, 2, True).crop((0, 0, 128, 44)), 0, R)
    s.im.paste(fill(cut(3, 5, 70, 9, 95).crop((0, 4, 4, 22)), 1, 1), (0, R))
    # the green boards again, clean, then the sign and the loaf on them
    for j, y in enumerate(range(R + 1, R + 42, 6)):
        s.d.rectangle((4, y, 123, y + 5), fill=((66, 128, 50, 255), (55, 108, 42, 255))[j % 2])
        s.d.line([(4, y + 5), (123, y + 5)], fill=(38, 82, 44, 255))
        s.d.line([(20 + (j * 37) % 96, y), (20 + (j * 37) % 96, y + 5)], fill=(38, 82, 44, 255))
    s.put(cut(3, 10, 75, 50, 92).rotate(9, Image.NEAREST, expand=True), 12, R + 12)
    s.put(cut(3, 54, 73, 94, 93), 74, R + 12)
    for x, y, w in ((58, R + 25, 14), (4, R + 1, 11), (112, R + 31, 12), (60, R + 1, 9)):
        s.d.rectangle((x, y, x + w, y + 5), fill=(26, 24, 28, 255))
    s.put(nine(cut(3, 1, 95, 101, 105), 128, 14, 3, 4, 3, 2, True), 0, F - 8)
    for x in (0, 50, 118):  # the dark pillars
        s.d.rectangle((x, F + 6, x + 9, 228), fill=(48, 60, 68, 255), outline=INK)
    s.put(nine(cut(3, 13, 121, 38, 159), 36, 64, 5, 16, 5, 6), 12, 164)
    s.d.rectangle((22, 178, 38, 183), fill=DARK)
    s.d.polygon([(12, 222), (24, 227), (12, 227)], fill=DARK)
    s.crack(30, 190, 30, (52, 26, 28, 255))
    s.put(nine(cut(3, 55, 122, 84, 148), 48, 46, 3, 3, 3, 3), 64, 170)
    s.smashed(67, 173, 42, 39, 7)
    s.soot.clear()
    s.d.rectangle((60, 220, 117, 223), fill=(150, 166, 166, 255), outline=INK)
    s.put(nine(cut(3, 48, 105, 89, 124), 57, 26, 3, 2, 3, 9, True), 60, 142)
    behind = lambda x, y: DARK if 67 <= x < 109 and y >= 173 else (44, 54, 62, 255)
    s.tear(66, 16, 168, 18, behind)
    s.tear(98, 12, 168, 11, behind)
    s.crack(56, F + 10, 50, (26, 30, 38, 255))
    s.crack(122, 150, 40, (26, 30, 38, 255))
    return s.finish(R, True)


def hall():
    s = Shop(288, 214, 3)
    R, R2 = 92, 106
    base, light, dark = (186, 137, 107, 255), (201, 157, 124, 255), (168, 116, 90, 255)
    s.d.rectangle((0, R, 287, 213), fill=base)
    for _ in range(150):
        y = R + s.rnd.randrange(24) * 5
        x = s.rnd.randrange(-4, 284)
        s.d.rectangle((x, y, x + s.rnd.randint(5, 9), y + 3), fill=s.rnd.choice((light, dark, light)))
    s.im.paste(Image.new("RGBA", (96, R2), (0, 0, 0, 0)), (192, 0))
    frame = cut(5, 0, 0, 161, 75)
    s.roof(192, 14, 96, R2 - 14, cut(5, 0, 0, 161, 75), 9, 15, 9, 15, cut(5, 12, 20, 100, 56), 17)
    s.roof(0, 0, 196, R, frame, 9, 15, 9, 15, cut(5, 12, 20, 100, 56), 17)
    s.sides(R)
    s.hole(52, 46, 20, (86, 60, 44, 255))
    s.hole(238, 60, 14, (86, 60, 44, 255))
    arch = cut(5, 13, 98, 23, 120)
    for x in (16, 44, 160):
        s.put(nine(arch, 16, 38, 5, 9, 5, 3), x, 124)
    s.d.rectangle((18, 134, 29, 156), fill=DARK)
    s.soot.append((24, 122, 9))
    s.put(nine(cut(5, 193, 94, 215, 119), 36, 40, 3, 3, 3, 3, True), 222, 126)
    s.boarded(225, 129, 30, 34, 12)
    s.put(nine(cut(5, 54, 87, 118, 144), 86, 80, 11, 13, 11, 4), 60, 134)
    # one of the two doors is gone
    s.d.rectangle((104, 160, 131, 212), fill=DARK)
    s.d.polygon([(108, 212), (131, 206), (131, 212)], fill=(40, 62, 46, 255))
    s.boarded(76, 172, 22, 26, 13)
    for spots in (((40, 176), (150, 118), (200, 180), (270, 140), (18, 200), (182, 200)),):
        s.lost(spots, R, 5, 8, (92, 60, 52, 255))
    s.crack(148, R + 4, 60)
    s.crack(206, R2 + 6, 50)
    s.crack(276, R2 + 20, 46)
    return s.finish(R, True, grey=0.42)


def main():
    shops = [diner(), corner(), bakery(), hall()]
    height = -(-max(shop.height for shop in shops) // 32) * 32
    sheet = Image.new("RGBA", (sum(shop.width for shop in shops), height))
    x = 0
    for shop in shops:
        sheet.paste(shop, (x, height - shop.height))
        x += shop.width
    OUT.parent.mkdir(exist_ok=True)
    sheet.save(OUT)


if __name__ == "__main__":
    main()
