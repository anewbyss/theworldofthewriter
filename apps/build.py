#!/usr/bin/env python3
"""Builds the standalone copies of Agenda Desk and Ink to Text from their Claude artifact sources.

    python3 apps/build.py <ink-to-text/index.html> <agenda-desk/index.html>

The standalone copies load standalone.js, which keeps data on the device, saves downloads with the
browser, works offline and (optionally) reads handwriting with the person's own Anthropic API key.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SHIM = '<meta charset="utf-8">\n<script src="../standalone.js"></script>'


def sub(s, a, b, name):
    if a not in s:
        sys.exit(f"build: {name}: text not found: {a[:70]!r}")
    return s.replace(a, b)


def ink(s):
    s = sub(s, '<meta charset="utf-8">', SHIM, 'ink')
    s = sub(s, "const bgUrl=b=>b.id?'/_blob/'+b.id:b.src;", "const bgUrl=b=>b.id?(window.__blobUrl?__blobUrl(b.id):'_blob/'+b.id):b.src;", 'ink')
    s = sub(s, "IMG.set('/_blob/'+r.id,e)", "IMG.set(bgUrl({id:r.id}),e)", 'ink')
    s = sub(s, 'https://claude.ai/artifact/A5GE3nUH9yGUXbMAz9zEqh', '../agenda-desk/', 'ink')
    s = s.replace('Saved to your Claude account, so they follow you to your other devices.', 'Saved on this device, in this browser. Download them (Word, PDF or Markdown) to keep a copy elsewhere.')
    s = s.replace('Saved to your Claude account', 'Saved on this device')
    s = sub(s, "'Typing up needs Claude, which this view cannot reach. Your notebooks still work.'",
            "'To type up pages, add your API key in Reader settings. Or write with Apple Pencil in the text box.'", 'ink')
    return s


def agenda(s):
    s = sub(s, '<meta charset="utf-8">', SHIM, 'agenda')
    s = sub(s, "'Reading handwriting needs Claude, which this view cannot reach. You can still type your notes.'",
            "'To read handwriting, add your API key in Reader settings (bottom right), or write with Apple Pencil straight into the notes box. Typing works either way.'", 'agenda')
    return s


def write(rel, text):
    p = os.path.join(HERE, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        f.write(text)
    print('wrote', rel, len(text))


if __name__ == '__main__':
    ink_src, ag_src = sys.argv[1], sys.argv[2]
    i = ink(open(ink_src, encoding='utf-8').read())
    write('ink-to-text/index.html', i)
    write('agenda-desk/ink.html', i)
    write('agenda-desk/index.html', agenda(open(ag_src, encoding='utf-8').read()))
