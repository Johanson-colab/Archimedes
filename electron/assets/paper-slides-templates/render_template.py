"""Fill duplicated native Archimedes slides; retain masters, artwork and typography."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as E
from zipfile import ZipFile, ZIP_DEFLATED
import io

A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
NS = {'a': A, 'p': P, 'r': R}
for prefix, uri in NS.items():
    E.register_namespace(prefix, uri)
def xml(root):
    # Some Office converters require default namespaces on OPC package roots.
    if root.tag in ('{%s}Relationships' % REL, '{%s}Types' % CT):
        E.register_namespace('', root.tag.split('}')[0][1:])
    return E.tostring(root, encoding='utf-8', xml_declaration=True)
def shape_id(shape):
    n = shape.find('p:nvSpPr/p:cNvPr', NS)
    return n.get('id') if n is not None else None
def fill_text(shape, value):
    body = shape.find('p:txBody', NS)
    if body is None:
        raise ValueError('Template text shape has no text body.')
    first = body.find('a:p', NS)
    properties = first.find('a:pPr', NS) if first is not None else None
    run = first.find('a:r/a:rPr', NS) if first is not None else None
    if run is None:
        run = E.Element('{%s}rPr' % A, {'lang': 'en-US', 'sz': '1600'})
    for paragraph in list(body.findall('a:p', NS)):
        body.remove(paragraph)
    for line in str(value).split('\n'):
        paragraph = E.SubElement(body, '{%s}p' % A)
        if properties is not None:
            paragraph.append(deepcopy(properties))
        r = E.SubElement(paragraph, '{%s}r' % A); r.append(deepcopy(run))
        E.SubElement(r, '{%s}t' % A).text = line
        E.SubElement(paragraph, '{%s}endParaRPr' % A)

def render_template(spec_path, out_path, template_path, catalog_path, validate_only=False):
    from PIL import Image, ImageOps
    spec_path, out_path, template_path = map(Path, (spec_path, out_path, template_path))
    spec = json.loads(spec_path.read_text(encoding='utf-8'))
    catalog = json.loads(Path(catalog_path).read_text(encoding='utf-8'))
    template_hash = hashlib.sha256(template_path.read_bytes()).hexdigest()
    if template_hash not in [value['sha256'] for value in catalog['templates'].values()]:
        raise ValueError('Selected PowerPoint template failed its checksum check.')
    slides = spec.get('slides', [])
    if not slides or len(slides) > 120 or len({s.get('id') for s in slides}) != len(slides) or any(not s.get('id') for s in slides):
        raise ValueError('Provide 1–120 template slides with unique ids.')
    with ZipFile(template_path) as source:
        parts = {name: source.read(name) for name in source.namelist()}
    presentation = E.fromstring(parts['ppt/presentation.xml'])
    ids = presentation.find('p:sldIdLst', NS); ids.clear()
    rels = E.fromstring(parts['ppt/_rels/presentation.xml.rels'])
    for rel in list(rels):
        if rel.get('Type', '').endswith('/slide'):
            rels.remove(rel)
    content_types = E.fromstring(parts['[Content_Types].xml'])
    for item in list(content_types):
        if re.match(r'/ppt/(slides/slide|notesSlides/notesSlide)\d+\.xml$', item.get('PartName', '')):
            content_types.remove(item)
    new_parts = {}
    for index, slide in enumerate(slides, 1):
        name = slide.get('template_layout')
        if name not in catalog['layouts']:
            raise ValueError('Each slide needs a template_layout from the Archimedes catalog.')
        layout = catalog['layouts'][name]
        tree = E.fromstring(parts['ppt/slides/slide%d.xml' % layout['slide']])
        sp_tree = tree.find('p:cSld/p:spTree', NS)
        shapes = {shape_id(s): s for s in sp_tree.findall('p:sp', NS)}
        replacements = slide.get('template_text', {})
        if not isinstance(replacements, dict) or set(replacements) - set(layout['text']):
            raise ValueError('Unknown template text slot on slide %s.' % slide['id'])
        for key, slot in layout['text'].items():
            text = replacements.get(key, '')
            if not isinstance(text, str) or len(text) > slot['max_chars']:
                raise ValueError('%s/%s exceeds its native text capacity (%s characters); split the slide.' % (slide['id'], key, slot['max_chars']))
            fill_text(shapes[slot['shape']], text)
        for sid in layout['page_shapes']:
            fill_text(shapes[sid], '%02d / %02d' % (index, len(slides)))
        slide_rels = E.fromstring(parts['ppt/slides/_rels/slide%d.xml.rels' % layout['slide']])
        for rel in list(slide_rels):
            if rel.get('Type', '').endswith('/notesSlide'):
                slide_rels.remove(rel)
        images = [e for e in slide.get('elements', []) if e.get('kind') == 'image']
        if any(e.get('kind') != 'image' for e in slide.get('elements', [])):
            raise ValueError('Native templates use template_text and image elements; custom text/shape elements would bypass the template.')
        slots = [e.get('template_slot') for e in images]
        if len(set(slots)) != len(slots) or set(slots) - set(layout['images']):
            raise ValueError('Unknown or duplicate native image slot.')
        for slot, frame in layout['images'].items():
            element = next((e for e in images if e.get('template_slot') == slot), None)
            panel = shapes[frame['shape']]
            if element is None:
                if frame['required']:
                    raise ValueError('Slide %s requires an image in %s.' % (slide['id'], slot))
                sp_tree.remove(panel); continue
            image_path = (spec_path.parent / element.get('path', '')).resolve()
            if not image_path.is_relative_to(spec_path.parent.resolve()):
                raise ValueError('Copy source figures into the slide work directory before rendering.')
            if not image_path.is_file():
                raise ValueError('Source figure file is missing.')
            with Image.open(image_path) as original:
                image = ImageOps.exif_transpose(original).convert('RGBA')
                if image.width * image.height > 100000000:
                    raise ValueError('Source image is too large.')
                encoded = io.BytesIO(); image.save(encoded, format='PNG')
                data = encoded.getvalue(); iw, ih = image.size
            media_name = 'archimedes-%s.png' % hashlib.sha256(data).hexdigest()[:24]
            new_parts['ppt/media/' + media_name] = data
            rid = 'rIdArchimedesImage' + str(len(slide_rels) + 1)
            E.SubElement(slide_rels, '{%s}Relationship' % REL, {'Id': rid, 'Type': R + '/image', 'Target': '../media/' + media_name})
            x, y, w, h = frame['bounds']; ratio = min(w / iw, h / ih); pw, ph = round(iw * ratio), round(ih * ratio)
            picture = E.Element('{%s}pic' % P)
            nv = E.SubElement(picture, '{%s}nvPicPr' % P)
            E.SubElement(nv, '{%s}cNvPr' % P, {'id': frame['shape'], 'name': '%s: %s' % (slot, image_path.name), 'descr': str(element.get('alt', 'Original paper figure'))})
            E.SubElement(nv, '{%s}cNvPicPr' % P); E.SubElement(nv, '{%s}nvPr' % P)
            fill = E.SubElement(picture, '{%s}blipFill' % P)
            E.SubElement(fill, '{%s}blip' % A, {'{%s}embed' % R: rid})
            E.SubElement(E.SubElement(fill, '{%s}stretch' % A), '{%s}fillRect' % A)
            props = E.SubElement(picture, '{%s}spPr' % P); transform = E.SubElement(props, '{%s}xfrm' % A)
            E.SubElement(transform, '{%s}off' % A, {'x': str(round(x + (w - pw) / 2)), 'y': str(round(y + (h - ph) / 2))})
            E.SubElement(transform, '{%s}ext' % A, {'cx': str(pw), 'cy': str(ph)})
            E.SubElement(E.SubElement(props, '{%s}prstGeom' % A, {'prst': 'rect'}), '{%s}avLst' % A)
            position = list(sp_tree).index(panel); sp_tree.remove(panel); sp_tree.insert(position, picture)
        for sid in layout['remove_shapes']:
            if sid in shapes and shapes[sid] in list(sp_tree):
                sp_tree.remove(shapes[sid])
        note_rid = 'rIdArchimedesNotes'
        E.SubElement(slide_rels, '{%s}Relationship' % REL, {'Id': note_rid, 'Type': R + '/notesSlide', 'Target': '../notesSlides/notesSlide%d.xml' % index})
        note = E.fromstring('<p:notes xmlns:p="%s" xmlns:a="%s"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr/><a:t/></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>' % (P, A))
        note.find('.//a:t', NS).text = str(slide.get('speaker_notes', ''))
        note_rels = E.Element('{%s}Relationships' % REL)
        E.SubElement(note_rels, '{%s}Relationship' % REL, {'Id': 'rId1', 'Type': R + '/slide', 'Target': '../slides/slide%d.xml' % index})
        if 'ppt/notesMasters/notesMaster1.xml' in parts:
            E.SubElement(note_rels, '{%s}Relationship' % REL, {'Id': 'rId2', 'Type': R + '/notesMaster', 'Target': '../notesMasters/notesMaster1.xml'})
        new_parts.update({'ppt/slides/slide%d.xml' % index: xml(tree), 'ppt/slides/_rels/slide%d.xml.rels' % index: xml(slide_rels), 'ppt/notesSlides/notesSlide%d.xml' % index: xml(note), 'ppt/notesSlides/_rels/notesSlide%d.xml.rels' % index: xml(note_rels)})
        rid = 'rIdArchimedesSlide%d' % index
        E.SubElement(ids, '{%s}sldId' % P, {'id': str(255 + index), '{%s}id' % R: rid})
        E.SubElement(rels, '{%s}Relationship' % REL, {'Id': rid, 'Type': R + '/slide', 'Target': 'slides/slide%d.xml' % index})
        for folder, kind in [('slides/slide', 'slide'), ('notesSlides/notesSlide', 'notesSlide')]:
            E.SubElement(content_types, '{%s}Override' % CT, {'PartName': '/ppt/%s%d.xml' % (folder, index), 'ContentType': 'application/vnd.openxmlformats-officedocument.presentationml.%s+xml' % kind})
    if not any(x.get('Extension') == 'png' for x in content_types):
        E.SubElement(content_types, '{%s}Default' % CT, {'Extension': 'png', 'ContentType': 'image/png'})
    new_parts.update({'ppt/presentation.xml': xml(presentation), 'ppt/_rels/presentation.xml.rels': xml(rels), '[Content_Types].xml': xml(content_types)})
    if 'docProps/app.xml' in parts:
        properties = E.fromstring(parts['docProps/app.xml'])
        for item in properties:
            if item.tag.endswith('}Slides'):
                item.text = str(len(slides))
        new_parts['docProps/app.xml'] = xml(properties)
    if 'docProps/core.xml' in parts:
        properties = E.fromstring(parts['docProps/core.xml'])
        title = properties.find('{http://purl.org/dc/elements/1.1/}title')
        if title is not None:
            title.text = str(spec.get('deck_title', 'Research presentation'))
        new_parts['docProps/core.xml'] = xml(properties)
    # Do not ship the unfilled template's Explorer/Finder preview thumbnail.
    root_rels = E.fromstring(parts['_rels/.rels'])
    thumbnails = {item.get('Target', '').lstrip('/') for item in root_rels if item.get('Type', '').endswith('/thumbnail')}
    for item in list(root_rels):
        if item.get('Type', '').endswith('/thumbnail'):
            root_rels.remove(item)
    new_parts['_rels/.rels'] = xml(root_rels)
    if validate_only:
        return out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(out_path, 'w', ZIP_DEFLATED) as output:
        for name, data in parts.items():
            if name not in new_parts and name not in thumbnails and not re.match(r'ppt/(slides/|notesSlides/)', name):
                output.writestr(name, data)
        for name, data in new_parts.items():
            output.writestr(name, data)
    return out_path

if __name__ == '__main__':
    import argparse, os
    parser = argparse.ArgumentParser()
    parser.add_argument('spec'); parser.add_argument('output')
    parser.add_argument('--template', default=os.environ.get('ARCHIMEDES_SLIDES_TEMPLATE'))
    parser.add_argument('--catalog', default=os.environ.get('ARCHIMEDES_SLIDES_CATALOG'))
    args = parser.parse_args()
    print(render_template(args.spec, args.output, args.template, args.catalog))
