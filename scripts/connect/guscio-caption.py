"""Draw the fixture's wire and capture labels below its own window PNG."""
import sys

from PIL import Image, ImageDraw, ImageFont

path, caption = sys.argv[1:]
with Image.open(path) as source:
    frame = source.convert("RGBA")

height = 80 if frame.width > 2000 else 44
result = Image.new("RGBA", (frame.width, frame.height + height), "#202024")
result.paste(frame, (0, 0))
font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", round(height * 0.44))
ImageDraw.Draw(result).text((round(height * 0.46), frame.height + height / 2), caption, font=font, fill="#ffffff", anchor="lm")
result.save(path)
