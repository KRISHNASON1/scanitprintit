from io import BytesIO
from pathlib import Path
from urllib.parse import quote

from PIL import Image, ImageDraw, ImageFont
import qrcode


def render_poster(slug, trial_print=False):
    if not isinstance(slug, str) or not 1 <= len(slug) <= 180:
        raise ValueError('Invalid shop slug')

    canvas = Image.new('RGB', (1240, 1754), '#fff8f0')
    draw = ImageDraw.Draw(canvas)
    orange = '#b83b1c'
    ink = '#241b16'
    muted = '#624335'

    def font(size, bold=False):
        variant = 'Bold' if bold else 'Regular'
        return ImageFont.truetype(f'/usr/share/fonts/truetype/liberation/LiberationSans-{variant}.ttf', size)

    draw.rectangle((0, 0, 1240, 24), fill='#fb5d38')
    with Image.open(Path(__file__).with_name('logo-full.png')) as original:
        logo = original.convert('RGBA')
        logo.thumbnail((490, 163), Image.Resampling.LANCZOS)
        canvas.paste(logo, ((1240 - logo.width) // 2, 74), logo)

    title = font(109, bold=True)
    first = 'Scan to '
    title_left = (1240 - draw.textlength(first + 'print', font=title)) / 2
    draw.text((title_left, 260), first, fill=ink, font=title)
    draw.text((title_left + draw.textlength(first, font=title), 260), 'print', fill=orange, font=title)
    draw.text((620, 402), 'Open your phone camera and scan below.', font=font(38), fill=muted, anchor='ma')

    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=4)
    qr.add_data('https://www.scanitprintit.in/s/' + quote(slug, safe=''))
    qr.make(fit=True)
    modules = len(qr.get_matrix())
    qr.box_size = 796 // modules
    image = qr.make_image(fill_color='#151515', back_color='white').convert('RGB')
    draw.rounded_rectangle((201, 478, 1039, 1316), radius=42, fill='white', outline='#f4b39e', width=4)
    canvas.paste(image, ((1240 - image.width) // 2, 897 - image.height // 2))

    if trial_print:
        steps = [('Upload', 'Choose your files'), ('Print', 'No payment required'), ('Collect', 'Get your test prints')]
    else:
        steps = [('Upload', 'Choose your files'), ('Pay online', 'Confirm your order'), ('Collect', 'Get your prints')]
    for number, (label, detail) in enumerate(steps, 1):
        x = 72 + (number - 1) * 371
        draw.rounded_rectangle((x, 1380, x + 353, 1604), radius=25, fill='#fbe8dc')
        draw.text((x + 26, 1408), f'{number:02}', font=font(27, True), fill=orange)
        draw.text((x + 26, 1451), label, font=font(43, True), fill=ink)
        draw.text((x + 26, 1518), detail, font=font(25), fill=muted)

    draw.text((620, 1668), 'scanitprintit.in', font=font(27), fill=muted, anchor='ma')
    output = BytesIO()
    canvas.save(output, format='PNG')
    return output.getvalue()
