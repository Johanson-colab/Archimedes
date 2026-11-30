"""Run with the managed Python. Synthetic fixtures only; never uploads a paper."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import posixpath
import subprocess
import sys
from zipfile import ZipFile
import xml.etree.ElementTree as E
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'electron/assets/paper-slides-templates'
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module

def check(output):
    output.mkdir(parents=True, exist_ok=True)
    renderer = load('native_template', BASE / 'render_template.py')
    catalog = json.loads((BASE / 'catalog.json').read_text())
    image = Image.new('RGB', (1200, 650), 'white'); draw = ImageDraw.Draw(image)
    draw.text((60, 30), 'Synthetic fixture: not a scientific result', fill='black')
    draw.line((80, 100, 80, 570, 1120, 570), fill='black', width=3)
    draw.line([(80 + i * 10, 540 - i * i // 30) for i in range(100)], fill='#8c6125', width=5)
    image.save(output / 'source.png')
    slides = []
    for index, (layout, config) in enumerate(catalog['layouts'].items(), 1):
        text = {key: ('中文排版验证' if key == 'title' else '01' if key == 'section_number' else '42' if key.startswith('value') else 'Research evidence' if key == 'section_label' else 'Synthetic verification' if key == 'subtitle' else 'Sample text')[:slot['max_chars']] for key, slot in config['text'].items()}
        slides.append({'id': str(index), 'template_layout': layout, 'template_text': text, 'elements': [{'kind': 'image', 'template_slot': key, 'path': 'source.png', 'alt': 'Synthetic chart'} for key in config['images']], 'speaker_notes': 'Synthetic template verification; no paper was uploaded.'})
    specification = output / 'slide_spec.json'; specification.write_text(json.dumps({'deck_title': 'Archimedes template verification', 'slides': slides}, ensure_ascii=False))
    preview = load('preview', ROOT / 'electron/assets/paper-slides-runtime/preview.py')
    import os
    results = []
    for theme in ['light', 'dark']:
        deck = output / (theme + '.pptx')
        renderer.render_template(specification, deck, BASE / (theme + '.pptx'), BASE / 'catalog.json')
        with ZipFile(deck) as rendered, ZipFile(BASE / (theme + '.pptx')) as original:
            ns = renderer.NS
            presentation = E.fromstring(rendered.read('ppt/presentation.xml'))
            assert len(presentation.find('p:sldIdLst', ns)) == 16
            assert presentation.find('p:sldSz', ns).attrib == E.fromstring(original.read('ppt/presentation.xml')).find('p:sldSz', ns).attrib
            for name in original.namelist():
                if name.startswith(('ppt/slideMasters/', 'ppt/slideLayouts/', 'ppt/theme/')):
                    assert rendered.read(name) == original.read(name), name
            for index, slide in enumerate(slides, 1):
                xml = E.fromstring(rendered.read('ppt/slides/slide%d.xml' % index))
                assert len(xml.findall('.//p:pic', ns)) >= len(slide['elements'])
                assert not any('单击输入' in (text.text or '') or '在此输入' in (text.text or '') for text in xml.findall('.//a:t', ns))
                notes = E.fromstring(rendered.read('ppt/notesSlides/notesSlide%d.xml' % index))
                assert 'Synthetic template verification' in ''.join(t.text or '' for t in notes.findall('.//a:t', ns))
            for name in rendered.namelist():
                if name.endswith('.rels'):
                    for rel in E.fromstring(rendered.read(name)):
                        if rel.get('TargetMode') != 'External':
                            target = posixpath.normpath(posixpath.join(posixpath.dirname(posixpath.dirname(name)), rel.get('Target', ''))).lstrip('/')
                            assert target in rendered.namelist(), (name, target)
        result = preview.preview(deck, output / theme, os.environ['ARCHIMEDES_SLIDES_SOFFICE'], dpi=90)
        assert len(result['images']) == 16
        sheet = Image.new('RGB', (1920, 1160), '#dddddd')
        for i, file in enumerate(result['images']):
            with Image.open(file) as im:
                im.thumbnail((470, 264)); sheet.paste(im, ((i % 4) * 480, (i // 4) * 290))
        sheet.save(output / (theme + '-contact.jpg'), quality=88)
        results.append({'template': theme, 'slides': 16, 'nativeMastersPreserved': True, 'internalRelationshipsValid': True, 'speakerNotesPresent': True, 'convertedAndRasterized': True})
    broken = json.loads(specification.read_text()); broken['slides'][0]['template_layout'] = 'nonexistent'
    invalid = output / 'invalid.json'; invalid.write_text(json.dumps(broken))
    try:
        renderer.render_template(invalid, output / 'invalid.pptx', BASE / 'light.pptx', BASE / 'catalog.json')
        raise AssertionError('Unknown native layout was accepted.')
    except ValueError:
        pass
    invalid.unlink()
    print(json.dumps(results)); (output / 'verification.json').write_text(json.dumps(results, indent=2) + '\n')

if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('output', type=Path); check(parser.parse_args().output)
