"""Lê apenas XML dos originais OOXML locais. Não abre o Office ou links externos."""
import hashlib
import io
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile

WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def xml(package, name):
    if package.getinfo(name).file_size > 32 * 1024 * 1024:
        raise ValueError("OOXML_XML_TOO_LARGE")
    return ET.fromstring(package.read(name))


def word_table(table):
    rows = table.findall("./{*}tr")
    cells, above = [], {}
    for row, tr in enumerate(rows):
        col, current = 0, {}
        for tc in tr.findall("./{*}tc"):
            span = tc.find("./{*}tcPr/{*}gridSpan")
            width = int(span.get(WORD + "val")) if span is not None else 1
            merge = tc.find("./{*}tcPr/{*}vMerge")
            if merge is not None and merge.get(WORD + "val", "continue") == "continue":
                cell = above[col]
                if width != cell["colspan"]:
                    raise ValueError("OOXML_MERGE_UNCERTAIN")
                cell["rowspan"] += 1
            else:
                cell = dict(row=row, col=col, rowspan=1, colspan=width)
                cells.append(cell)
            if merge is not None:
                current[col] = cell
            col += width
        above = current
    return dict(rows=len(rows), columns=len(table.findall("./{*}tblGrid/{*}gridCol")),
                cellCount=len(cells), merged=[c for c in cells if c["rowspan"] > 1 or c["colspan"] > 1])


def image_hashes(package, name, root):
    rels = "word/_rels/" + posixpath.basename(name) + ".rels"
    if rels not in package.namelist():
        return []
    targets = {r.get("Id"): r.get("Target") for r in xml(package, rels)
               if r.get("Type", "").endswith("/image") and r.get("TargetMode") != "External"}
    images = []
    for image in root.iter():
        if image.tag.split("}")[-1] not in ("blip", "imagedata"):
            continue
        target = targets.get(image.get(REL + "embed") or image.get(REL + "id"))
        if target:
            file = posixpath.normpath(posixpath.join("word", target)).lstrip("/")
            if not file.startswith(("word/media/", "media/")) or package.getinfo(file).file_size > 32 * 1024 * 1024:
                raise ValueError("OOXML_IMAGE_UNSUPPORTED")
            images.append(hashlib.sha256(package.read(file)).hexdigest())
    return images


def document(package):
    body = xml(package, "word/document.xml")
    tables = [word_table(t) for t in body.findall(".//{*}tbl")]
    headers = []
    related = {h.get(REL + "id") for h in body.findall(".//{*}headerReference")}
    for rel in xml(package, "word/_rels/document.xml.rels"):
        if rel.get("Id") in related and rel.get("TargetMode") != "External":
            name = posixpath.normpath(posixpath.join("word", rel.get("Target"))).lstrip("/")
            headers.extend(image_hashes(package, name, xml(package, name)))
    paragraphs = ["".join(n.text or "" for n in p.findall(".//{*}t")).strip()
                  for p in body.findall(".//{*}p")]
    return dict(tables=tables, bodyImages=image_hashes(package, "word/document.xml", body),
                headerImages=list(dict.fromkeys(headers)), paragraphs=[p for p in paragraphs if p])


def position(address):
    letters, number = re.fullmatch(r"([A-Z]+)(\d+)", address).groups()
    col = 0
    for letter in letters:
        col = 26 * col + ord(letter) - 64
    return int(number) - 1, col - 1


def worksheet(package):
    sheet = xml(package, "xl/worksheets/sheet1.xml")
    styles = xml(package, "xl/styles.xml")
    fonts = [f.find("./{*}name") for f in styles.find("./{*}fonts")]
    formats = [fonts[int(x.get("fontId", "0"))] for x in styles.find("./{*}cellXfs")]
    rows, cols, covered, merged, styled = 0, 0, 0, [], []
    for cell in sheet.findall(".//{*}row/{*}c"):
        row, col = position(cell.get("r"))
        rows, cols = max(rows, row + 1), max(cols, col + 1)
        font = formats[int(cell.get("s", "0"))]
        if len(cell) and font is not None and font.get("val"):
            styled.append(dict(row=row, col=col, font=font.get("val")))
    for merge in sheet.findall(".//{*}mergeCell"):
        start, end = merge.get("ref").split(":")
        row, col = position(start)
        last_row, last_col = position(end)
        height, width = last_row - row + 1, last_col - col + 1
        merged.append(dict(row=row, col=col, rowspan=height, colspan=width))
        covered += height * width - 1
        rows, cols = max(rows, last_row + 1), max(cols, last_col + 1)
    table = dict(rows=rows, columns=cols, cellCount=rows * cols - covered, merged=merged)
    return dict(tables=[table], cellFonts=styled, sheet="sheet1")


if __name__ == "__main__":
    with ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
        profile = document(archive) if "word/document.xml" in archive.namelist() else worksheet(archive)
        print(json.dumps(profile, ensure_ascii=True))
