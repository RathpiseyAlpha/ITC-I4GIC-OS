"""Drawn pictures for the SeatBot walkthrough: small inline SVGs in the cover style (coverlib), with no text.

Each function returns an <svg> of a given size. Keep each one small: every element and gradient counts toward the
slide's limit of 200 elements.
"""
from coverlib import (Art, NAVY, DEEP, WHITE, S1, S2, S3, SKY, BLUE, AMBER, AMBER2, GREEN, GREEN2, RED, light, dark, mix,
                      padlock, arrow, window)

A_COL, B_COL = "#4f8dff", "#e0812c"   # office A and office B, as on the Mission page


class Pic(Art):
    def __init__(self, w, h):
        super().__init__()
        self.w, self.h = w, h

    def out(self, label, scale=1.0):
        W, H = int(self.w * scale), int(self.h * scale)
        return (f'<svg aria-label="{label}" viewBox="0 0 {self.w} {self.h}" width="{W}" height="{H}" style="width:{W}px;height:{H}px">'
                f'<defs>{"".join(self.defs)}</defs>{"".join(self.body)}</svg>')


def _bars(a, x, y, rows, gap=22, h=9):
    for i, (dx, w, c) in enumerate(rows):
        a.add(f'<rect x="{x + dx}" y="{y + i * gap}" width="{w}" height="{h}" rx="{h / 2}" fill="{c}"/>')


def _screen_lid(a, x, y, w, h):
    """A laptop: lid at x, y of size w x h, the base below it."""
    a.add(f'<rect x="{x + 6}" y="{y + 14}" width="{w}" height="{h}" rx="14" fill="#050d1f" opacity=".25" filter="{a.blur(8)}"/>',
          f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="{a.lg([(0, WHITE), (1, S3)])}"/>',
          f'<path d="M{x - 30},{y + h} H{x + w + 30} L{x + w + 12},{y + h + 20} H{x - 12} Z" fill="{a.lg([(0, S1), (1, S3)])}"/>')


def laptop_split(scale=1.0):
    """The Operator's laptop: a terminal on the left, the Mission panel on the right."""
    a = Pic(520, 360)
    _screen_lid(a, 40, 20, 440, 290)
    a.add(f'<rect x="50" y="30" width="250" height="270" rx="6" fill="#10131a"/>')
    _bars(a, 64, 58, [(0, 120, GREEN), (16, 180, S2), (0, 90, GREEN), (16, 150, SKY), (16, 110, S2), (0, 140, AMBER), (16, 60, RED)], gap=32)
    a.add(f'<rect x="306" y="30" width="164" height="270" rx="6" fill="{WHITE}"/>',
          f'<rect x="318" y="44" width="80" height="10" rx="5" fill="{BLUE}"/>')
    _bars(a, 318, 70, [(0, 138, S2), (0, 110, S2), (0, 128, S2), (0, 90, S2)], gap=22, h=8)
    a.add(f'<rect x="318" y="170" width="138" height="34" rx="8" fill="{S1}" stroke="{S2}" stroke-width="2"/>',
          f'<rect x="318" y="220" width="90" height="34" rx="8" fill="{BLUE}"/>')
    return a.out("A laptop showing a terminal on the left and the mission panel on the right", scale)


def laptop_mission(scale=1.0):
    """The Navigator's laptop: the Mission panel at full width."""
    a = Pic(520, 360)
    _screen_lid(a, 40, 20, 440, 290)
    a.add(f'<rect x="50" y="30" width="420" height="270" rx="6" fill="{WHITE}"/>',
          f'<rect x="72" y="50" width="130" height="12" rx="6" fill="{BLUE}"/>')
    _bars(a, 72, 80, [(0, 360, S2), (0, 300, S2), (0, 330, S2)], gap=24, h=9)
    for i, c in enumerate((GREEN, GREEN, AMBER, S2)):                      # the four locks
        a.add(f'<rect x="{72 + i * 58}" y="160" width="46" height="34" rx="8" fill="{c}"/>')
    a.add(f'<rect x="72" y="214" width="170" height="40" rx="8" fill="{S1}" stroke="{S2}" stroke-width="2"/>',
          f'<rect x="256" y="214" width="120" height="40" rx="8" fill="{BLUE}"/>')
    return a.out("A laptop showing the mission panel at full width", scale)


def phone_join(scale=1.0):
    """A phone with four code tiles: a partner joins from a phone."""
    a = Pic(200, 360)
    a.add(f'<rect x="34" y="20" width="132" height="300" rx="22" fill="{a.lg([(0, S1), (1, S3)])}"/>',
          f'<rect x="42" y="28" width="116" height="284" rx="16" fill="{WHITE}"/>')
    for i in range(4):
        a.add(f'<rect x="{52 + i * 25}" y="120" width="20" height="30" rx="5" fill="{BLUE}"/>')
    a.add(f'<rect x="56" y="180" width="88" height="30" rx="8" fill="{GREEN}"/>')
    return a.out("A phone with a four-letter code entered", scale)


def lock_path(scale=1.0, opened=0):
    """Four padlocks on a path that ends at a door: the room's four locks, in order."""
    a = Pic(1500, 240)
    a.add(f'<rect x="40" y="150" width="1180" height="14" rx="7" fill="{S2}"/>')
    for i in range(4):
        cx = 130 + i * 290
        a.add(f'<circle cx="{cx}" cy="157" r="12" fill="{GREEN if i < opened else S3}"/>')
        padlock(a, cx, 96, 1.05, GREEN if i < opened else AMBER)
    a.add(f'<rect x="1270" y="20" width="150" height="210" rx="10" fill="{a.lg([(0, light(AMBER, .45)), (1, AMBER2)])}" stroke="#fff" stroke-width="3"/>',
          f'<rect x="1290" y="40" width="110" height="80" rx="6" fill="#fff" opacity=".22"/><circle cx="1395" cy="140" r="9" fill="{NAVY}" opacity=".7"/>')
    arrow(a, 1150, 157, 1255, 157, BLUE, 8, 22)
    return a.out("Four padlocks on a path that leads to an exit door", scale)


def log_stack(scale=1.0):
    """Log files: six plain sheets and one faint hidden one."""
    a = Pic(420, 300)
    for i in range(6):
        x, y = 30 + (i % 3) * 120, 30 + (i // 3) * 130
        c = A_COL if i < 3 else B_COL
        a.add(f'<rect x="{x}" y="{y}" width="96" height="112" rx="8" fill="{WHITE}" stroke="{S2}" stroke-width="2"/>',
              f'<rect x="{x + 10}" y="{y + 16}" width="76" height="10" rx="5" fill="{c}"/>')
        _bars(a, x + 10, y + 38, [(0, 70, S2), (0, 56, S2), (0, 64, S2)], gap=18, h=7)
    a.add(f'<rect x="300" y="200" width="96" height="88" rx="8" fill="none" stroke="{RED}" stroke-width="3" stroke-dasharray="8 6" opacity=".9"/>'
          f'<circle cx="348" cy="244" r="22" fill="none" stroke="{RED}" stroke-width="5"/><line x1="364" y1="260" x2="386" y2="282" stroke="{RED}" stroke-width="6" stroke-linecap="round"/>')
    return a.out("Six log files for offices A and B, and one hidden file found with a magnifier", scale)


def pipeline_funnel(scale=1.0):
    """Many lines in, fewer out: a funnel of bars."""
    a = Pic(260, 300)
    for i, w in enumerate((220, 170, 120, 70, 26)):
        a.add(f'<rect x="{130 - w / 2}" y="{20 + i * 56}" width="{w}" height="34" rx="10" fill="{mix(SKY, BLUE, i / 4)}"/>')
    return a.out("A funnel: each command in the pipeline keeps fewer lines", scale)


def offices_shared(scale=1.0):
    """Office A and office B, each with its own copy, both reading and writing one shared counter."""
    a = Pic(760, 330)
    for x, c in ((30, A_COL), (530, B_COL)):
        a.add(f'<rect x="{x + 6}" y="{44}" width="200" height="190" rx="18" fill="#050d1f" opacity=".2" filter="{a.blur(7)}"/>',
              f'<rect x="{x}" y="30" width="200" height="190" rx="18" fill="{a.lg([(0, light(c, .5)), (1, c)])}" stroke="#fff" stroke-width="3"/>',
              f'<rect x="{x + 30}" y="60" width="140" height="70" rx="10" fill="#fff" opacity=".85"/>',
              f'<rect x="{x + 60}" y="150" width="80" height="46" rx="10" fill="{WHITE}" stroke="{dark(c, .2)}" stroke-width="3"/>')
    a.add(f'<ellipse cx="380" cy="120" rx="90" ry="26" fill="{light(GREEN, .4)}"/>'
          f'<rect x="290" y="120" width="180" height="120" fill="{a.lg([(0, GREEN), (1, GREEN2)])}"/>'
          f'<ellipse cx="380" cy="240" rx="90" ry="26" fill="{GREEN2}"/><ellipse cx="380" cy="120" rx="90" ry="26" fill="{light(GREEN, .55)}" stroke="#fff" stroke-width="2"/>')
    arrow(a, 238, 110, 286, 140, A_COL, 7, 20)
    arrow(a, 286, 200, 238, 190, A_COL, 7, 20)
    arrow(a, 522, 110, 474, 140, B_COL, 7, 20)
    arrow(a, 474, 200, 522, 190, B_COL, 7, 20)
    return a.out("Office A and office B each read and write one shared counter, and each keeps its own copy", scale)


def hall(scale=1.0, red=((0, 2), (1, 4), (2, 1))):
    """A hall of seats; the seats sold twice are red."""
    a = Pic(420, 250)
    a.add(f'<path d="M30,26 Q210,-4 390,26" fill="none" stroke="{S3}" stroke-width="8" stroke-linecap="round"/>')
    for r in range(3):
        for c in range(6):
            x, y = 34 + c * 60, 60 + r * 62
            hot = (r, c) in red
            a.add(f'<rect x="{x}" y="{y}" width="48" height="42" rx="10" fill="{RED if hot else SKY}"/>'
                  f'<rect x="{x + 6}" y="{y + 32}" width="36" height="7" rx="3.5" fill="#fff" opacity=".55"/>')
    return a.out("A concert hall of seats, three of them marked red because they were sold twice", scale)


def gate(scale=1.0):
    """A mutex: one thread inside the gate, the other waiting at it."""
    a = Pic(600, 260)
    a.add(f'<rect x="200" y="30" width="200" height="200" rx="22" fill="{S1}" stroke="{BLUE}" stroke-width="5" stroke-dasharray="14 10"/>')
    padlock(a, 200, 130, 0.9, AMBER)
    for x, y, c in ((300, 130, A_COL), (90, 130, B_COL)):
        a.add(f'<circle cx="{x}" cy="{y}" r="44" fill="{a.lg([(0, light(c, .5)), (1, c)])}" stroke="#fff" stroke-width="3"/>'
              f'<rect x="{x - 20}" y="{y - 5}" width="40" height="10" rx="5" fill="#fff" opacity=".85"/>')
    arrow(a, 410, 130, 560, 130, GREEN, 8, 22)
    a.add(f'<rect x="56" y="196" width="70" height="12" rx="6" fill="{S3}"/><rect x="56" y="214" width="46" height="12" rx="6" fill="{S3}"/>')
    return a.out("A gate with a padlock: one thread inside, the other waiting at the gate", scale)


def board(scale=1.0):
    """The escape board: rows of teams with their locks."""
    a = Pic(560, 300)
    a.add(f'<rect x="10" y="10" width="540" height="280" rx="18" fill="{DEEP}"/>')
    for r, opened in enumerate((5, 3, 2, 1)):
        y = 40 + r * 62
        a.add(f'<rect x="30" y="{y}" width="500" height="48" rx="10" fill="{"#123f33" if opened == 5 else "#142d54"}"/>',
              f'<rect x="46" y="{y + 18}" width="110" height="12" rx="6" fill="{WHITE}" opacity=".85"/>')
        for i in range(5):
            on = i < opened
            a.add(f'<rect x="{180 + i * 44}" y="{y + 9}" width="32" height="30" rx="7" fill="{GREEN if on else NAVY}" stroke="{GREEN if on else "#27457a"}" stroke-width="2"/>')
        a.add(f'<rect x="420" y="{y + 16}" width="90" height="16" rx="8" fill="{SKY}" opacity=".8"/>')
    return a.out("The escape board: one row per team, with the locks each team has opened and its time", scale)
