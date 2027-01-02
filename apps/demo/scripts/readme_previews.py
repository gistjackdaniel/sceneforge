"""Makes the three moving pictures in the repository README, because GitHub does not play a repository's mp4 there.

python apps/demo/scripts/readme_previews.py [first-shot|edit|crew-room ...]   (needs PyAV and Pillow; writes apps/demo/readme-<name>.webp, all three if none is named)
"""
import sys
from pathlib import Path

import av
from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[3]
WIDTH, FPS = 880, 10
# Seconds of the English film: the sentence, the sheets drawn, a jacket changed, the world, who stands in it, the walk, five cameras, one idea argued over, proxy against cut, the one change, the shot.
FIRST_SHOT = [(11.2, 14.5), (35.4, 39.4), (53.0, 55.4), (61.0, 63.4), (69.0, 71.6), (82.6, 85.4), (94.0, 98.0), (129.4, 131.8), (170.4, 175.6), (211.2, 213.8), (222.2, 226.9)]
# Seconds of the English film: the brief, the shot picked, three lines about one light, a line that became prompt, proxy against cut with what it lacks, the shot.
SCENES = [(8.0, 10.6), (24.0, 26.4), (49.6, 52.4), (57.0, 60.0), (65.0, 68.0), (117.0, 119.4), (129.0, 130.6), (134.2, 140.2), (150.0, 154.25)]


def frames(path, spans):
    with av.open(str(path)) as film:
        stream = film.streams.video[0]
        stream.thread_type = "AUTO"
        for start, end in spans:
            film.seek(int(start / stream.time_base), stream=stream)
            due = start
            for frame in film.decode(stream):
                if frame.time >= end:
                    break
                if frame.time >= due - 1e-3:
                    due += 1 / FPS
                    yield frame.to_image()


def save(name, pictures, quality):
    out = REPO / "apps/demo" / name
    first, *rest = pictures
    first.save(out, save_all=True, append_images=rest, duration=1000 // FPS, loop=0, quality=quality, method=4)
    print(name, first.size, 1 + len(rest), "frames", round(out.stat().st_size / 1e6, 2), "MB")


def before_after(sheet):
    """The demo's media stacks the approved clip, the edit and a full regeneration; the README shows the first two."""
    gap, wide = 8, (WIDTH - 8) // 2
    high = round(wide * 640 / 1120)
    picture = Image.new("RGB", (WIDTH, high), "white")
    draw = ImageDraw.Draw(picture)
    font = ImageFont.load_default(15)
    for k, label in enumerate(("Before", "After")):
        x = k * (wide + gap)
        picture.paste(sheet.crop((0, 640 * k, 1120, 640 * (k + 1))).resize((wide, high), Image.LANCZOS), (x, 0))
        draw.rounded_rectangle((x + 8, 8, x + 20 + draw.textlength(label, font), 32), 4, fill="#12343b")
        draw.text((x + 14, 11), label, fill="white", font=font)
    return picture


def highlights(film, spans):
    return [f.resize((WIDTH, WIDTH * 9 // 16), Image.LANCZOS) for f in frames(REPO / "artifacts/crew-room" / film, spans)]


if __name__ == "__main__":
    wanted = sys.argv[1:] or ["first-shot", "edit", "crew-room"]
    if "first-shot" in wanted:
        save("readme-first-shot.webp", highlights("first-shot-en.mp4", FIRST_SHOT), 78)
    if "edit" in wanted:
        save("readme-edit.webp", [before_after(f) for f in frames(REPO / "apps/demo/public/media/motion.mp4", [(0, 8)])], 75)
    if "crew-room" in wanted:
        save("readme-crew-room.webp", highlights("crew-room-demo-en.mp4", SCENES), 80)
