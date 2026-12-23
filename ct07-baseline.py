"""Leitura independente da minuta fixada por SHA-256. Não executa conteúdo Office."""
import json
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def prop(node, name, attr='val'):
    item = node.find(W + name)
    return item.get(W + attr) if item is not None else None


def section(properties):
    def points(group, key):
        value = prop(properties, group, key)
        return int(value) / 20 if value and value.lstrip('-').isdigit() else None
    return dict(widthPt=points('pgSz', 'w'), heightPt=points('pgSz', 'h'),
                marginsPt={key: points('pgMar', key) for key in ('top', 'right', 'bottom', 'left')})


def paragraph(p):
    runs = []
    for r in p.iter(W + 'r'):
        text = ''.join(t.text or '' for t in r.findall(W + 't'))
        if not text:
            continue
        style = r.find(W + 'rPr')
        size = prop(style, 'sz')
        runs.append(dict(text=text, font=prop(style, 'rFonts', 'ascii'),
                         size=float(size) / 2 if size else None))
    return dict(text=''.join(r['text'] for r in runs), runs=runs,
                numbered=p.find(W + 'pPr/' + W + 'numPr') is not None,
                breaks=len(list(p.iter(W + 'br'))))


with ZipFile(sys.argv[1]) as doc:
    body = ET.fromstring(doc.read('word/document.xml')).find(W + 'body')
    data = dict(paragraphs=[paragraph(p) for p in body.findall(W + 'p')],
                sections=[section(s) for s in body.findall(W + 'p/' + W + 'pPr/' + W + 'sectPr')
                          + body.findall(W + 'sectPr')],
                tables=len(body.findall(W + 'tbl')),
                media=[f for f in doc.namelist() if f.startswith('word/media/')])
    print(json.dumps(data))
