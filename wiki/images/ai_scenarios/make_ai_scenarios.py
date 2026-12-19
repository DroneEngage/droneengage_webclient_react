#!/usr/bin/env python3
"""Make the fake camera scenario images for wiki/AI_Eye_Chip_Scenarios.md.

Each image is a FAKE camera frame (drawn shapes, not a photo) under the
webclient video tool bar (TRACK, CHIP, EYE, class list - the bar is ABOVE
the video, as in the real video window) and the unit-bar thermometer, coloured as the real components colour them:

  EYE   jsc_ctrl_tracker_ai_list.jsx    grey = no AI module or heat hold,
                                        white = detection off,
                                        yellow = detecting, nothing found,
                                        red = a listed class is found
  CHIP  jsc_ctrl_tracker_button.jsx     grey = no AI module / no tracker /
                                        EYE off, white = AI driver off,
                                        yellow = waiting for the unit,
                                        green = AI driver on
  TRACK jsc_ctrl_tracker_button.jsx     white = idle, yellow = tracking,
                                        red = target locked, grey = none
  heat  jsc_ctrl_unit_main_bar.jsx      green = level 0-1, yellow = 2-3,
                                        red = level 4+ or AI paused

Run:  python3 make_ai_scenarios.py      (writes the .svg files beside it)
"""
import os

OUT = os.path.dirname(os.path.abspath(__file__))

C = {
    'white': '#f8f9fa', 'grey': '#6c757d', 'yellow': '#ffc107',
    'red': '#dc3545', 'green': '#198754', 'box': '#00ff00',
}

W, H = 760, 470
FX, FY, FW, FH = 30, 60, 470, 300      # camera frame
BAR = 80                               # title + tool bar height above the video


def scene(objects):
    """objects: list of 'cat', 'car', 'person' drawn in the frame."""
    s = [f'<rect x="{FX}" y="{FY}" width="{FW}" height="{FH}" fill="url(#sky)"/>',
         f'<rect x="{FX}" y="{FY + 190}" width="{FW}" height="{FH - 190}" fill="#5b7a3a"/>',
         f'<rect x="{FX}" y="{FY + 230}" width="{FW}" height="34" fill="#4a4a4a"/>']
    if 'car' in objects:
        s.append('<g transform="translate(300,262)">'
                 '<rect x="0" y="10" width="150" height="40" rx="8" fill="#1f5fa8"/>'
                 '<path d="M25 10 L50 -15 L110 -15 L130 10 Z" fill="#2b74c7"/>'
                 '<rect x="55" y="-10" width="22" height="18" fill="#cfe3f7"/>'
                 '<rect x="82" y="-10" width="28" height="18" fill="#cfe3f7"/>'
                 '<circle cx="35" cy="52" r="13" fill="#222"/>'
                 '<circle cx="118" cy="52" r="13" fill="#222"/></g>')
    if 'person' in objects:
        s.append('<g transform="translate(250,180)">'
                 '<circle cx="15" cy="12" r="12" fill="#e0b48a"/>'
                 '<rect x="2" y="26" width="26" height="45" rx="6" fill="#b03a2e"/>'
                 '<rect x="4" y="70" width="9" height="40" fill="#2c3e50"/>'
                 '<rect x="17" y="70" width="9" height="40" fill="#2c3e50"/></g>')
    if 'cat' in objects:
        s.append('<g transform="translate(90,250)">'
                 '<ellipse cx="50" cy="40" rx="45" ry="24" fill="#e08a2c"/>'
                 '<circle cx="98" cy="18" r="20" fill="#e08a2c"/>'
                 '<path d="M84 4 L88 -16 L98 0 Z M102 0 L112 -16 L114 6 Z" fill="#e08a2c"/>'
                 '<circle cx="92" cy="15" r="3" fill="#111"/><circle cx="106" cy="15" r="3" fill="#111"/>'
                 '<path d="M6 36 Q-18 10 2 0" stroke="#e08a2c" stroke-width="7" fill="none"/>'
                 '<rect x="15" y="56" width="8" height="16" fill="#e08a2c"/>'
                 '<rect x="70" y="56" width="8" height="16" fill="#e08a2c"/></g>')
    return ['<g transform="translate(0,%d)">' % BAR] + s + ['</g>']


BOXES = {  # x, y, w, h of each object in the frame
    'cat': (78, 228, 150, 98), 'car': (295, 238, 162, 92), 'person': (244, 174, 44, 122),
}


def ai_box(name, score):
    x, y, w, h = BOXES[name]
    y += BAR
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="rgba(0,255,0,0.18)" '
            f'stroke="{C["box"]}" stroke-width="2" stroke-dasharray="6 3"/>'
            f'<rect x="{x}" y="{y - 30}" width="{14 + 8 * len(name + score)}" height="18" rx="3" '
            f'fill="rgba(0,0,0,0.7)"/>'
            f'<text x="{x + 5}" y="{y - 16}" fill="{C["yellow"]}" font-size="13" '
            f'font-weight="bold">{name} {score}</text>')


def track_box(name):
    x, y, w, h = BOXES[name]
    y += BAR
    return (f'<rect x="{x - 6}" y="{y - 6}" width="{w + 12}" height="{h + 12}" fill="none" '
            f'stroke="{C["red"]}" stroke-width="3"/>'
            f'<rect x="{x - 6}" y="{y + h + 8}" width="86" height="18" rx="3" fill="rgba(0,0,0,0.7)"/>'
            f'<text x="{x}" y="{y + h + 22}" fill="#ff6b6b" font-size="13" '
            f'font-weight="bold">TRACK lock</text>')


def icon_eye(x, y, col):
    return (f'<g transform="translate({x},{y})"><path d="M0 0 Q18 -16 36 0 Q18 16 0 0 Z" fill="{col}"/>'
            f'<circle cx="18" cy="0" r="6" fill="#212529"/><circle cx="18" cy="0" r="3" fill="{col}"/></g>')


def icon_caret(x, y):
    return f'<path transform="translate({x},{y})" d="M0 -5 L14 -5 L7 5 Z" fill="{C["white"]}"/>'


def icon_track(x, y, col):
    return (f'<g transform="translate({x},{y})" stroke="{col}" stroke-width="3" fill="none">'
            f'<path d="M6 -14 L18 -5 L30 -14"/><path d="M6 14 L18 5 L30 14"/>'
            f'<path d="M2 0 L34 0"/></g>')


def icon_chip(x, y, col):
    pins = ''.join(f'<rect x="{6 + i * 9}" y="-17" width="3" height="6" fill="{col}"/>'
                   f'<rect x="{6 + i * 9}" y="11" width="3" height="6" fill="{col}"/>'
                   for i in range(3))
    return (f'<g transform="translate({x},{y})">{pins}<rect x="0" y="-11" width="32" height="22" rx="3" '
            f'fill="none" stroke="{col}" stroke-width="3"/>'
            f'<rect x="10" y="-4" width="12" height="8" fill="{col}"/></g>')


def icon_thermo(x, y, col):
    return (f'<g transform="translate({x},{y})"><rect x="6" y="-17" width="10" height="24" rx="5" '
            f'fill="none" stroke="{col}" stroke-width="3"/><circle cx="11" cy="11" r="8" fill="{col}"/>'
            f'<rect x="9" y="-6" width="4" height="14" fill="{col}"/></g>')


def bar(eye, track, chip, heat):
    """the video window header as the webclient draws it: a title strip,
    then the tool bar ABOVE the video; the tracker group is
    TRACK, CHIP, EYE, list (jsc_ctrl_tracker_button + _ai_list)."""
    s = [f'<rect x="{FX}" y="{FY}" width="{FW}" height="26" fill="#3c6382"/>',
         f'<text x="{FX + FW / 2}" y="{FY + 18}" fill="#fff" font-size="14" '
         f'text-anchor="middle">phone track: camera 0</text>',
         f'<rect x="{FX}" y="{FY + 26}" width="{FW}" height="{BAR - 26}" fill="#212529"/>',
         f'<text x="{FX + 10}" y="{FY + 56}" fill="#adb5bd" font-size="17" '
         f'font-style="italic">15 fps</text>',
         f'<rect x="{FX + 78}" y="{FY + 40}" width="90" height="16" rx="3" fill="#343a40"/>',
         f'<text x="{FX + 123}" y="{FY + 52}" fill="#6c757d" font-size="10" '
         f'text-anchor="middle">other video tools</text>']
    y = FY + 48
    items = [(icon_track(FX + 185, y, C[track]), 'TRACK', FX + 203),
             (icon_chip(FX + 235, y, C[chip]), 'CHIP', FX + 251),
             (icon_eye(FX + 282, y, C[eye]), 'EYE', FX + 300),
             (icon_caret(FX + 326, y), 'list', FX + 333)]
    for g, label, lx in items:
        s.append(g)
        s.append(f'<text x="{lx}" y="{y + 27}" fill="#adb5bd" font-size="11" '
                 f'text-anchor="middle">{label}</text>')
    if heat is not None:
        s.append(f'<line x1="{FX + 365}" y1="{FY + 32}" x2="{FX + 365}" y2="{FY + 74}" stroke="#495057"/>')
        s.append(icon_thermo(FX + 395, y, C[heat]))
        s.append(f'<text x="{FX + 406}" y="{y + 27}" fill="#adb5bd" font-size="11" '
                 f'text-anchor="middle">heat (unit bar)</text>')
    return s


def dropdown(lines, x=None, y=None):
    """lines: (text, kind) kind = 'search' | 'item' | 'tick' | 'box' | 'div' | 'hint'."""
    x = FX + 236 if x is None else x       # drops down from the list arrow
    y = FY + BAR + 2 if y is None else y
    h = 24 * len(lines) + 12
    s = [f'<rect x="{x}" y="{y}" width="230" height="{h}" rx="6" fill="#ffffff" stroke="#ced4da"/>']
    cy = y + 22
    for text, kind in lines:
        if kind == 'search':
            s.append(f'<rect x="{x + 8}" y="{cy - 15}" width="214" height="22" rx="3" fill="#fff" stroke="#ced4da"/>'
                     f'<text x="{x + 14}" y="{cy}" fill="#868e96" font-size="12">{text}</text>')
        elif kind == 'div':
            s.append(f'<line x1="{x}" y1="{cy - 6}" x2="{x + 230}" y2="{cy - 6}" stroke="#dee2e6"/>')
        elif kind in ('tick', 'box'):
            s.append(f'<rect x="{x + 14}" y="{cy - 12}" width="14" height="14" rx="3" '
                     f'fill="{"#0d6efd" if kind == "tick" else "#fff"}" stroke="#adb5bd"/>')
            if kind == 'tick':
                s.append(f'<path d="M{x + 17} {cy - 5} L{x + 20} {cy - 1} L{x + 26} {cy - 9}" '
                         f'stroke="#fff" stroke-width="2" fill="none"/>')
            s.append(f'<text x="{x + 36}" y="{cy}" fill="#212529" font-size="13">{text}</text>')
        elif kind == 'hint':
            s.append(f'<text x="{x + 14}" y="{cy}" fill="{C["red"]}" font-size="12">{text}</text>')
        else:
            s.append(f'<text x="{x + 14}" y="{cy}" fill="#212529" font-size="13">{text}</text>')
        cy += 24
    return s


def notes(title, lines):
    x = FX + FW + 20
    s = [f'<text x="{x}" y="{FY + 14}" fill="#212529" font-size="15" font-weight="bold">{title}</text>']
    cy = FY + 42
    for ln in lines:
        s.append(f'<text x="{x}" y="{cy}" fill="#343a40" font-size="13">{ln}</text>')
        cy += 20
    return s


def write(name, heading, body):
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
           f'font-family="Arial, Helvetica, sans-serif">',
           '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">'
           '<stop offset="0" stop-color="#8ec5ff"/><stop offset="1" stop-color="#dff0ff"/>'
           '</linearGradient></defs>',
           f'<rect width="{W}" height="{H}" fill="#f1f3f5"/>',
           f'<text x="{FX}" y="36" fill="#212529" font-size="19" font-weight="bold">{heading}</text>']
    svg += body
    svg.append(f'<text x="{FX + FW - 8}" y="{FY + BAR + FH - 8}" fill="rgba(255,255,255,0.8)" font-size="12" '
               f'text-anchor="end" font-weight="bold">FAKE CAMERA IMAGE</text>')
    svg.append(f'<rect x="{FX}" y="{FY}" width="{FW}" height="{BAR + FH}" fill="none" stroke="#495057"/>')
    svg.append('</svg>')
    with open(os.path.join(OUT, name + '.svg'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(svg) + '\n')


LIST_CLASSES = ['person', 'car', 'cat']

# 1 — EYE on, the list is "cat", the camera sees only a car
write('ai_01_watch', '1. EYE on - nothing from the list is in view',
      scene(['car']) + bar('yellow', 'white', 'white', 'green') + notes('What you see', [
          'EYE yellow: detection is on.',
          'The list is "cat". The car is not', 'in the list, so it gets no box.',
          'CHIP white: AI driver is off.',
          'heat green: level none or light.',
          '', 'EYE tooltip:', '  object tracker disable tracking',
          '(a press stops detection)']))

# 2 — a listed class is found
write('ai_02_detect', '2. EYE red - a class from the list is found',
      scene(['cat', 'car']) + [ai_box('cat', '0.87')] + bar('red', 'white', 'white', 'green')
      + notes('What you see', [
          'EYE red: a "cat" is found.',
          'Green dashed box: the AI result.',
          'The car has no box: not in the list.',
          'CHIP white: the AI does not drive', 'the tracker yet.',
          '', 'Press the CHIP to let the AI', 'select the tracker target.']))

# 3 — CHIP on: the tracker follows the AI target
write('ai_03_chip_drive', '3. CHIP green - the AI drives the tracker',
      scene(['cat', 'car']) + [ai_box('cat', '0.87'), track_box('cat')]
      + bar('red', 'red', 'green', 'green') + notes('What you see', [
          'CHIP green: AI driver on', '(de_tracker ai_priority = true).',
          'TRACK red: the tracker locks', 'on the AI target.',
          'Red box: the tracker box.',
          '', 'de_tracker saves ai_priority, so', 'it stays on after a restart.',
          'CHIP yellow for a short time =', 'waiting for the unit reply.']))

# 4 — unselect all: empty draft list, EYE off, CHIP grey
write('ai_04_unselect_all', '4. "unselect all" - build a short list',
      scene(['cat']) + bar('white', 'white', 'grey', 'green')
      + dropdown([('search classes', 'search'), ('', 'div'), ('unselect all', 'item'),
                  ('select all', 'item'), ('reset to default', 'item')]
                 + [(c, 'box') for c in LIST_CLASSES]
                 + [('thermal governor: on', 'item')])
      + notes('What you see', [
          'No ticks: "unselect all" stopped', 'detection (EYE white).',
          'An empty list on the unit means', '"every class", so the web never', 'sends an empty list.',
          'Tick one class: the web sends', 'only that class and the EYE', 'goes on again.',
          'CHIP grey: EYE is off; press', 'to start detection.']))

# 5 — heat hold
write('ai_05_heat_hold', '5. Heat hold - the governor paused the AI',
      scene(['cat']) + bar('grey', 'white', 'white', 'red')
      + dropdown([('thermal governor: on', 'item'),
                  ('  - thermal hold (critical)', 'hint')])
      + notes('What you see', [
          'heat red: level critical (4)', 'or the AI is paused.',
          'EYE grey: tooltip "object tracker', 'thermal hold (critical)".',
          'The cat has no box: no frames', 'are processed in the pause.',
          '', 'Fix: cool the phone, or set', 'HEAT PAUSE (phone) or "pause AI',
          'at" (heat menu) to Emergency', 'or Never.']))

# 6 — no AI module runs
write('ai_06_no_module', '6. No AI module runs',
      scene(['cat', 'car']) + bar('grey', 'white', 'grey', None) + notes('What you see', [
          'EYE grey and CHIP grey:', '"unavailable - no AI module runs".',
          'The last AI state is old, so', 'the web does not use it.',
          'TRACK white: de_tracker runs,', 'manual tracking still works.',
          'No heat icon: the heat level', 'comes from de_perceive.',
          '', 'Fix: on the phone Demo tab,', 'set Perception ENABLE to On', 'and start it.']))

print('wrote 6 images to', OUT)
