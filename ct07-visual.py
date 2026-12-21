"""CT-07: comparação local das páginas já rasterizadas, sem abrir o aplicativo."""

import argparse
import json
import re
from itertools import combinations
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont


SOURCES = {
    "word": ("word", "pdf-page", "Word"),
    "editor": (".", "editor-page", "Editor"),
    "pdf": ("pdf", "pdf-page", "PDF da prévia"),
}
DPI = 96
MARGIN_MM = 12.7
MARGIN = round(MARGIN_MM * DPI / 25.4)
TOLERANCE = 2
INK_LIMIT = 235
BACKGROUND = "#e4ebf1"
CONTACT = "comparacao-visual.png"
PAGE_SIZE = (794, 1123)
THUMB_SIZE = (360, 509)
GAP = 12
HEADER = 52
DIFF_LIMIT = 25


def index_pages(folder, prefix):
    pages = {}
    if not folder.exists():
        return pages
    pattern = re.compile(rf"{prefix}-([0-9]+)\.png", re.IGNORECASE)
    for path in folder.iterdir():
        match = pattern.fullmatch(path.name)
        if not match or not path.is_file():
            continue
        number = int(match[1])
        if number < 1:
            raise ValueError(f"Numeração de páginas deve começar em 1: {path}")
        if number in pages:
            raise ValueError(f"Página duplicada: {pages[number]} e {path}")
        pages[number] = path
    return pages


def read_page(path):
    with Image.open(path, formats=["PNG"]) as source:
        rgba = source.convert("RGBA")
        page = Image.new("RGB", source.size, "white")
        page.paste(rgba, mask=rgba.getchannel("A"))
        return page


def ink_count(mask):
    return mask.histogram()[255]


def edge_metrics(mask):
    """Mede a borda superior. As demais são orientadas para cima sem interpolar."""
    width = mask.width
    start, end = MARGIN - TOLERANCE, MARGIN + TOLERANCE
    outside = ink_count(mask.crop((0, 0, width, start)))
    # Exclui os cantos do perfil para não contar a margem perpendicular.
    # Uma linha extra de cada lado permite identificar traços que começam
    # abruptamente dentro da tolerância, mesmo se o exterior foi apagado.
    band = mask.crop((MARGIN, start - 1, width - MARGIN, end + 2))
    lines = [band.crop((0, y, band.width, y + 1)) for y in range(band.height)]
    profile = [ink_count(line) for line in lines[1:-1]]
    starts = []
    for before, current, after in zip(lines, lines[1:], lines[2:]):
        inward = ImageChops.darker(current, after)
        starts.append(ink_count(ImageChops.subtract(inward, before)))
    # Mesma coluna com tinta imediatamente antes e depois do limite nominal.
    crossing = ink_count(ImageChops.darker(lines[TOLERANCE], lines[TOLERANCE + 1]))
    # Distingue traços contínuos de um simples contato dentro da tolerância.
    continuous = lines[1]
    for line in lines[2:-1]:
        continuous = ImageChops.darker(continuous, line)
    return {
        "outsideToleranceInkPx": outside,
        "inkByOffsetPx": profile,
        "startsByOffsetPx": starts,
        "crossingPx": crossing,
        "throughBandPx": ink_count(continuous),
        "nearBoundary": any(profile),
    }


def preview_metrics(mask):
    if min(mask.size) <= 2 * (MARGIN + TOLERANCE):
        raise ValueError(f"Prévia pequena demais para medir margens: {mask.size}")
    edges = {
        "top": edge_metrics(mask),
        "right": edge_metrics(mask.transpose(Image.Transpose.ROTATE_90)),
        "bottom": edge_metrics(mask.transpose(Image.Transpose.ROTATE_180)),
        "left": edge_metrics(mask.transpose(Image.Transpose.ROTATE_270)),
    }
    return {
        "edges": edges,
        "contactEdges": [side for side, info in edges.items() if info["nearBoundary"]],
        "possibleCutEdges": [
            side for side, info in edges.items()
            if info["crossingPx"] or any(info["startsByOffsetPx"])
        ],
        "overflowEdges": [side for side, info in edges.items() if info["outsideToleranceInkPx"]],
    }


def measure(page, path, preview):
    mask = page.convert("L").point(lambda value: 255 if value < INK_LIMIT else 0)
    ink = ink_count(mask)
    metrics = {
        "file": path.as_posix(),
        "sizePx": page.size,
        "inkPx": ink,
        "inkPercent": round(100 * ink / (page.width * page.height), 4),
        "inkBoxPx": mask.getbbox(),
        "blank": ink == 0,
    }
    if preview:
        metrics["margins"] = preview_metrics(mask)
    return metrics


def compare(first, second):
    same_size = first.size == second.size
    if not same_size:
        box = (0, 0, min(first.width, second.width), min(first.height, second.height))
        first, second = first.crop(box), second.crop(box)
    delta = ImageChops.difference(first, second).convert("L")
    changed = sum(delta.histogram()[DIFF_LIMIT:])
    return {
        "sameSize": same_size,
        "comparedSizePx": delta.size,
        "changedPx": changed,
        "changedPercent": round(100 * changed / (delta.width * delta.height), 4),
    }


def font(size):
    for name in ("arialbd.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def row_size(cell):
    return (3 * cell[0] + 4 * GAP, cell[1] + HEADER + 2 * GAP)


def render_row(number, pages, cell, thumbnail=False):
    """Mantém a escala original na comparação e redesenha os rótulos na folha."""
    width, height = cell
    row = Image.new("RGB", row_size(cell), BACKGROUND)
    draw = ImageDraw.Draw(row)
    title = font(18 if thumbnail else 26)
    for column, (key, (_, _, label)) in enumerate(SOURCES.items()):
        x = GAP + column * (width + GAP)
        y = GAP + HEADER
        center = x + width // 2
        page = pages.get(key)
        color = "#18334b" if page else "#942d24"
        draw.rectangle((x, GAP, x + width - 1, y - 1), fill=color)
        draw.text((center, GAP + HEADER // 2), f"{label} · Página {number}",
                  fill="white", font=title, anchor="mm")
        if page is None:
            draw.rectangle((x, y, x + width - 1, y + height - 1), fill="#fff4ef")
            draw.text((center, y + height // 2), "PÁGINA FALTANTE",
                      fill=color, font=title, anchor="mm")
            continue
        if thumbnail:
            page = page.copy()
            page.thumbnail(cell, Image.Resampling.LANCZOS)
        row.paste(page, (x + (width - page.width) // 2, y))
    return row


def save_png(image, path):
    with path.open("xb") as stream:
        image.save(stream, format="PNG")


def process_page(directory, indexes, number, contact):
    pages = {key: read_page(index[number]) for key, index in indexes.items() if number in index}
    metrics = {
        key: measure(page, indexes[key][number].relative_to(directory), key == "pdf")
        for key, page in pages.items()
    }
    differences = {
        f"{a}Vs{b.capitalize()}": compare(pages[a], pages[b])
        for a, b in combinations(pages, 2)
    }
    cell = (
        max([PAGE_SIZE[0]] + [page.width for page in pages.values()]),
        max([PAGE_SIZE[1]] + [page.height for page in pages.values()]),
    )
    filename = f"comparacao-visual-{number}.png"
    save_png(render_row(number, pages, cell), directory / filename)
    row = render_row(number, pages, THUMB_SIZE, thumbnail=True)
    contact.paste(row, (0, (number - 1) * row.height))
    return {
        "number": number,
        "comparison": filename,
        "missing": [key for key in SOURCES if key not in pages],
        "sources": metrics,
        "differences": differences,
    }


def generate(directory):
    indexes = {
        key: index_pages(directory / folder, prefix)
        for key, (folder, prefix, _) in SOURCES.items()
    }
    total = max((number for index in indexes.values() for number in index), default=0)
    if not total:
        raise ValueError("Nenhuma página PNG do Word, Editor ou PDF encontrada.")
    for path in directory.iterdir():
        if re.fullmatch(r"visual\.json|comparacao-visual(?:-[0-9]+)?\.png", path.name, re.I):
            raise FileExistsError(f"Saída já existente, preservada: {path}")

    width, height = row_size(THUMB_SIZE)
    contact = Image.new("RGB", (width, height * total), BACKGROUND)
    pages = [process_page(directory, indexes, n, contact) for n in range(1, total + 1)]
    save_png(contact, directory / CONTACT)
    report = {
        "scenario": "CT-07",
        "contactSheet": CONTACT,
        "pageCounts": {key: len(index) for key, index in indexes.items()},
        "criteria": {
            "inkLumaBelow": INK_LIMIT,
            "inkBoxPx": "[esquerda, topo, direita exclusiva, base exclusiva] ou null se em branco",
            "difference": f"Luminância da diferença absoluta RGB >= {DIFF_LIMIT} na área comum "
                          "a partir do canto superior esquerdo, sem redimensionar",
            "previewDpi": DPI,
            "marginMm": MARGIN_MM,
            "marginPx": MARGIN,
            "tolerancePx": TOLERANCE,
            "offsetsPx": list(range(-TOLERANCE, TOLERANCE + 1)),
            "profile": "Do exterior para o interior; zero é o primeiro pixel da área útil.",
            "startsByOffsetPx": "Posições sem tinta no pixel anterior e com tinta no atual "
                                "e no seguinte, em direção ao interior.",
            "crossingPx": "Posições com tinta nos dois pixels adjacentes ao limite nominal.",
            "throughBandPx": "Posições com tinta contínua em toda a faixa de tolerância.",
            "contactEdges": "Tinta na faixa de tolerância, inclusive junto a um possível recorte.",
            "possibleCutEdges": "Traços que cruzam o limite nominal ou começam na faixa. "
                                "Bordas e caracteres íntegros também podem produzir este sinal.",
            "overflowEdges": "Tinta além da tolerância, do lado externo da área útil.",
        },
        "pages": pages,
    }
    with (directory / "visual.json").open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, metavar="diretorio-absoluto")
    directory = parser.parse_args().directory
    if not directory.is_absolute() or not directory.is_dir():
        parser.error(f"Informe o caminho absoluto de um diretório existente: {directory}")
    try:
        generate(directory)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
