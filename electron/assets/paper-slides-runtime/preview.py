"""Convert a PPTX with the selected LibreOffice; rasterize with managed PDFium."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import shutil

def preview(source, output, converter, dpi=120, first=None, last=None):
    import pypdfium2
    source, output = Path(source).resolve(), Path(output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="archimedes-soffice-") as profile:
        result = subprocess.run([converter, "-env:UserInstallation=" + Path(profile).as_uri(), "--headless", "--convert-to", "pdf", "--outdir", profile, str(source)], capture_output=True, timeout=180)
        if result.returncode:
            raise RuntimeError("LibreOffice could not convert the presentation (exit %s)." % result.returncode)
        produced = Path(profile) / (source.stem + ".pdf")
        if not produced.is_file():
            raise RuntimeError("LibreOffice returned without a new PDF preview.")
        shutil.copyfile(produced, output / produced.name)
    pdf = output / (source.stem + ".pdf")
    if not pdf.is_file():
        raise RuntimeError("LibreOffice returned without a PDF preview.")
    images = []
    with pypdfium2.PdfDocument(pdf) as doc:
        for index in range(max(0, (first or 1) - 1), min(len(doc), last or len(doc))):
            target = output / ("slide-%03d.png" % (index + 1))
            page = doc[index]
            bitmap = page.render(scale=dpi / 72)
            bitmap.to_pil().save(target)
            bitmap.close(); page.close()
            images.append(str(target))
    return {"pdf": str(pdf), "images": images}

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("pptx"); parser.add_argument("output")
    parser.add_argument("--converter", default=os.environ.get("ARCHIMEDES_SLIDES_SOFFICE"))
    parser.add_argument("--dpi", type=int, default=120)
    parser.add_argument("--first", type=int); parser.add_argument("--last", type=int)
    args = parser.parse_args()
    if not args.converter:
        parser.error("Prepare the Archimedes Paper to Slides environment first.")
    print(json.dumps(preview(args.pptx, args.output, args.converter, args.dpi, args.first, args.last)))
