#!/usr/bin/env python3
"""Validate Sketrix exports with independent third-party libraries.

Usage: python scripts/validate_outputs.py <fixtures-dir>
The Rust core example `make_fixtures` writes sample exports to the given directory.
"""
import glob
import os
import sys

from pypdf import PdfReader
from pptx import Presentation
from PIL import Image


def check_pdf(path: str) -> None:
    reader = PdfReader(path)
    assert len(reader.pages) >= 1, f"{path}: PDF has no pages"
    sizes = [(round(float(p.mediabox.width)), round(float(p.mediabox.height))) for p in reader.pages]
    text = "".join((p.extract_text() or "") for p in reader.pages)
    assert "Sketrix" in text or "Quarterly" in text or len(text) > 0, f"{path}: no extractable text"
    print(f"PDF OK: {os.path.basename(path)} pages={len(reader.pages)} sizes={sizes}")


def check_pptx(path: str) -> None:
    prs = Presentation(path)
    assert len(prs.slides) >= 1, f"{path}: PPTX has no slides"
    text_count = 0
    shape_count = 0
    pic_count = 0
    for slide in prs.slides:
        for shape in slide.shapes:
            shape_count += 1
            if shape.shape_type == 13:  # picture
                pic_count += 1
            if shape.has_text_frame and shape.text_frame.text.strip():
                text_count += 1
    assert text_count >= 1, f"{path}: PPTX has no text shapes"
    print(
        f"PPTX OK: {os.path.basename(path)} slides={len(prs.slides)} "
        f"shapes={shape_count} text_shapes={text_count} pictures={pic_count} "
        f"size={prs.slide_width}x{prs.slide_height} emu"
    )


def check_image(path: str) -> None:
    with Image.open(path) as img:
        img.verify()
    with Image.open(path) as img:
        assert img.width > 10 and img.height > 10
        print(f"IMAGE OK: {os.path.basename(path)} {img.width}x{img.height} {img.format}")


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: validate_outputs.py <dir>")
        return 2
    folder = sys.argv[1]
    pdfs = sorted(glob.glob(os.path.join(folder, "*.pdf")))
    pptxs = sorted(glob.glob(os.path.join(folder, "*.pptx")))
    images = sorted(glob.glob(os.path.join(folder, "*.png")))
    assert pdfs, "no PDF fixtures were produced"
    assert pptxs, "no PPTX fixtures were produced"
    for path in pdfs:
        check_pdf(path)
    for path in pptxs:
        check_pptx(path)
    for path in images:
        check_image(path)
    print("All exported files passed independent validation.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
