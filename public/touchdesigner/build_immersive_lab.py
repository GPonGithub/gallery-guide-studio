# Immersive Lab - builds the TouchDesigner side of the Chatbot Designer's media connection.
#
# Run it inside TouchDesigner: open the Textport (Dialogs > Textport and DATs, or Alt+T) and type
#     exec(open('/full/path/to/build_immersive_lab.py').read())
# It (re)creates one component, /project1/immersive_lab, and leaves everything else alone.
#
# What it makes:
#   receiver           Web Server DAT on port 9980. The app connects with a WebSocket
#                      (ws://localhost:9980) and sends JSON messages; plain HTTP POSTs of the
#                      same JSON work too (handy for testing with curl).
#   area1 ... area11     the 11 projection outputs (Null TOPs, also out1 ... out11 as the
#                      component's TOP outputs). Each shows a picture or video, or black.
#   placed1 ... placed11 a GLSL TOP before each area: a picture placed on the app's room drawing
#                      arrives with a "uv" matrix, and the area shows its slice of the whole
#                      picture (raw1 ... raw11, unfitted); without one, the area is as before.
#   preview            all 11 areas in one grid, each numbered, for checking
#                      (open it with the component's Open Preview button).
#   sound1 ... sound8    audio slots (Audio File In CHOPs) - sounds are separate from pictures
#                      and video. Mixed, set to the app's volume / dip, out of audio_out.
#   message_guide      what each message means.
#   message_log        every message as it arrives (newest first) and what happened.
#   now_playing        what's on each area and audio slot right now.
#   media_list         the app's media list (sent on connecting): ID, file, path, and
#                      whether TouchDesigner can find it.
#
# The receiver also drives /project1/projector_out, the projector windows that projector_output.py
# makes, if there is one: the app's "Set up the projectors" step shows each projector's number and
# swaps which part of the picture each projector gets. It can also open Kantan Mapper's editor.
#
# The component's Media Folder parameter is where the files are; a message's path (the
# Media tab's column C) is found inside it. Each scene has its own media folder in the app: a message
# names it ("folder"), and it's looked for inside the Media Folder (keep the scenes' folders there).

import os

MEDIA_FOLDER = '/Users/grahamplumb/Documents/2. Post Snibbe/0. CCA Teaching/2026 Fall/1. Connected Hospital Project/1. Conversation App Media Folder'
PORT = 9980
WIDTH, HEIGHT = 1920, 1080
# 1-11: zone 2 (projectors 1-4, the walls' Kantan Mapper). 12-14: zone 1's faces 1-3 (projector 5).
# 15-17: zone 3's faces 1-3 (projector 6). Zones 1 and 3 are on kantanMapper_P56 (add_zone_areas.py).
AREAS = 17
SOUND_SLOTS = 8

problems = []


def warn(text):
    problems.append(text)
    print('  ! ' + text)


def setp(o, name, value):
    """Sets a parameter, reporting (not failing) if this TouchDesigner names it differently."""
    p = getattr(o.par, name, None)
    if p is None:
        warn('%s has no parameter "%s"' % (o.path, name))
        return
    try:
        # A menu that also takes any text (a rename's To, say) offers suggestions only: those take what's given.
        if p.isMenu and not p.isString and isinstance(value, str) and value not in p.menuNames:
            warn('%s.%s: no option "%s" (options: %s)' % (o.path, name, value, ', '.join(p.menuNames)))
            return
        p.val = value
    except Exception as e:
        warn('%s.%s = %r failed: %s' % (o.path, name, value, e))


def place(o, x, y):
    o.nodeX, o.nodeY = x, y
    return o


CALLBACKS = r'''# The Immersive Lab receiver: what each message from the Chatbot Designer does.
# (Made by build_immersive_lab.py - run that again rather than editing here.)

import json
import math
import os
import time

lab = parent()
# Areas 1-11 are zone 2; 12-14 zone 1's faces 1-3; 15-17 zone 3's faces 1-3 (the app's projectionLayout.ts).
AREAS = int(lab.par.Areas.eval())
SLOTS = int(lab.par.Soundslots.eval())


def table(name):
    return lab.op(name)


def media_root():
    return lab.par.Mediafolder.eval()


def full_path(msg):
    """The file on disk: the message's path inside its scene's folder (the message's "folder", inside the
    Media Folder - or the Media Folder itself), or its ID looked up in media_list."""
    path = msg.get('path') or ''
    if not path and msg.get('id'):
        ml = table('media_list')
        if ml[msg['id'], 'Path'] is not None:
            path = ml[msg['id'], 'Path'].val
    if not path:
        return ''
    if os.path.isabs(path):
        return path
    root = media_root()
    folder = msg.get('folder') or ''
    if folder:
        inside = os.path.join(root, folder, path)
        if os.path.isfile(inside):
            return inside
        # A student team's scene folder: STUDENT_WORK/<team>/<folder> (e.g. Team AE/Waiting Room_01).
        for found in student_files(folder, path, msg.get('team') or ''):
            return found
        # Anywhere else: the folder the scene is linked to, found by its name (beside the Media Folder,
        # or elsewhere in Documents - 2026-12-08: Scene 3's "TUI Class Posters").
        where = linked_folder(folder)
        if where and os.path.isfile(os.path.join(where, path)):
            return os.path.join(where, path)
    return os.path.join(root, path)


# Folders found by name: {name: path}, and when a name was last looked for and not found.
FOLDERS_FOUND = {}
FOLDERS_MISSED = {}


def linked_folder(folder):
    """A scene's media folder found by its name (the browser can't tell where the chosen folder is): beside
    the Media Folder first, then anywhere in Documents (a few levels down). Remembered once found."""
    name = os.path.basename(folder.rstrip('/'))
    if not name:
        return ''
    known = FOLDERS_FOUND.get(name)
    if known and os.path.isdir(known):
        return known
    if time.time() - FOLDERS_MISSED.get(name, 0) < 30:
        return ''
    root = media_root().rstrip('/')
    tops = [(os.path.dirname(root), 3), (os.path.expanduser('~/Documents'), 5)]
    for top, depth in tops:
        for here, dirs, files in os.walk(top):
            if here[len(top):].count(os.sep) >= depth:
                dirs[:] = []
            dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in ('node_modules', 'Library')
                             and not d.endswith(('.app', '.toe.dir')))
            if name in dirs:
                FOLDERS_FOUND[name] = os.path.join(here, name)
                return FOLDERS_FOUND[name]
    FOLDERS_MISSED[name] = time.time()
    return ''


# The students' work, beside the Media Folder: one folder per team, each holding that team's scene folders.
STUDENT_WORK = os.path.expanduser('~/Documents/2026 Fall Student Work')


def student_files(folder, path, team=''):
    """The file in a team's folder (the app sends the chosen folder's name, not where it is): the team folder
    itself if that's what was chosen ("Team ED"), else a scene folder of that name inside the sending team's
    folder first ("team": "Team AE"), then any team's."""
    try:
        teams = sorted(os.listdir(STUDENT_WORK))
    except OSError:
        return []
    if team in teams:
        teams.remove(team)
        teams.insert(0, team)
    found = []
    # The team's own folder chosen as the media folder (e.g. "Team ED", files in Scene Images/...).
    whole = os.path.join(STUDENT_WORK, folder, path)
    if os.path.isfile(whole):
        found.append(whole)
    for team in teams:
        f = os.path.join(STUDENT_WORK, team, folder, path)
        if os.path.isfile(f):
            found.append(f)
    if found:
        return found
    # A scene folder deeper inside a team's folder, chosen directly (2026-11-16: Team ED picked
    # "Waiting + Examine Room", which is Team ED/Scene Images/Waiting + Examine Room).
    name = os.path.basename(folder.rstrip('/'))
    for team in teams:
        top = os.path.join(STUDENT_WORK, team)
        for here, dirs, files in os.walk(top):
            if here[len(top):].count(os.sep) >= 3:
                dirs[:] = []
                continue
            dirs[:] = [d for d in dirs if not d.startswith('Originals before')]
            if os.path.basename(here) == name:
                f = os.path.join(here, path)
                if os.path.isfile(f):
                    found.append(f)
    return found


def log(msg, where, result):
    t = table('message_log')
    loop = msg.get('loop')
    t.insertRow([
        time.strftime('%H:%M:%S'),
        msg.get('type', ''),
        msg.get('action', ''),
        where,
        msg.get('id', ''),
        msg.get('path', ''),
        '' if loop is None else ('yes' if loop else 'no'),
        result,
    ], 1)
    while t.numRows > 101:
        t.deleteRow(t.numRows - 1)


def now(row, msg=None):
    t = table('now_playing')
    if msg is None:
        for col in ('ID', 'File', 'Loop', 'Since'):
            t[row, col] = ''
    else:
        t[row, 'ID'] = msg.get('id', '')
        t[row, 'File'] = msg.get('path', '')
        t[row, 'Loop'] = 'yes' if msg.get('loop') else 'no'
        t[row, 'Since'] = time.strftime('%H:%M:%S')


def set_loop_audio(ch, loop):
    p = ch.par.repeat
    if p is None:
        return
    if p.isMenu:
        names = p.menuNames
        want = [n for n in names if (n.lower() not in ('off', 'none', 'no')) == loop]
        if want:
            p.val = want[0]
    else:
        p.val = 1 if loop else 0


# --- pictures and video -------------------------------------------------------

def vec_par(g, i, comp):
    """The GLSL TOP's uniform value parameter (its name differs between TouchDesigner versions)."""
    for name in ('vec%dvalue%s' % (i, comp), 'value%d%s' % (i, comp)):
        p = getattr(g.par, name, None)
        if p is not None:
            return p
    return None


# --- AI characters ---------------------------------------------------------------
# An AI character is a page of the app (the orb that moves with the chatbot's voice), shown in an
# area by a Web Render TOP, characterN - made the first time that area shows one, as switch and raw
# input 4. The page connects back to this receiver and says "listen"; the app sends the voice's
# readings ("voice level", ~30 a second) and they're passed straight on to the listening pages
# (not logged or answered - see onWebSocketReceiveText).

CHARACTER_INPUT = 4
LISTENERS = set()


def set_par(o, name, value):
    p = getattr(o.par, name, None)
    if p is None:
        return False
    try:
        p.val = value
        return True
    except Exception:
        return False


def character_top(area):
    """The area's Web Render TOP for AI characters (made now if it's the first)."""
    w = lab.op('character%d' % area)
    if w is not None:
        return w
    sw, raw = lab.op('switch%d' % area), lab.op('raw%d' % area)
    # Inputs 0-3 (black, media, colour, words) come first; a character is always input 4.
    if len(sw.inputs) != CHARACTER_INPUT or len(raw.inputs) != CHARACTER_INPUT:
        raise Exception('switch%d / raw%d have %d / %d inputs, expected %d'
                        % (area, area, len(sw.inputs), len(raw.inputs), CHARACTER_INPUT))
    w = lab.create(webrenderTOP, 'character%d' % area)
    w.nodeX, w.nodeY = sw.nodeX - 200, sw.nodeY - 150
    set_par(w, 'outputresolution', 'custom')
    for name, expr in (('resolutionw', 'parent().par.Width'), ('resolutionh', 'parent().par.Height')):
        p = getattr(w.par, name, None)
        if p is not None:
            p.expr = expr
    sw.inputConnectors[CHARACTER_INPUT].connect(w)
    raw.inputConnectors[CHARACTER_INPUT].connect(w)
    return w


def character_off(area):
    """Stops an area's character page rendering (it isn't showing)."""
    w = lab.op('character%d' % area)
    if w is not None:
        set_par(w, 'active', False)


def show_character(area, msg):
    url = msg.get('url') or ''
    if not url.startswith('http'):
        return 'no page address'
    w = character_top(area)
    waking = not w.par.active.eval()
    if str(w.par.url.eval()) != url:
        w.par.url = url
    set_par(w, 'active', True)
    # Switched off and on again, the Web Render TOP stays blank until its page is loaded again.
    if waking and getattr(w.par, 'reloadsrc', None) is not None:
        w.par.reloadsrc.pulse()
    return ''


def route(area, index, msg):
    """Shows switch input `index` on an area; a placed picture (msg "uv": 9 numbers, row by row) shows
    its slice of the whole, unfitted picture instead of the fitted one."""
    if index != CHARACTER_INPUT:
        character_off(area)
    lab.op('switch%d' % area).par.index = index
    lab.op('raw%d' % area).par.index = index
    g = lab.op('placed%d' % area)
    uv = msg.get('uv')
    placed = isinstance(uv, list) and len(uv) == 9 and index > 0
    if placed:
        for row in range(3):
            for k, comp in enumerate('xyz'):
                p = vec_par(g, row, comp)
                if p is not None:
                    p.val = float(uv[row * 3 + k])
    p = vec_par(g, 3, 'x')
    if p is not None:
        p.val = 1 if placed else 0


# --- fades -----------------------------------------------------------------------
# A bar with a fade in / fade out on the app's timeline: its picture or video eases up from black (or
# down to black, then hides), and its sound eases up from silence (or down, then stops), over "fade"
# seconds. While fading, the area's fadeN levelTOP (or the sound's volume) follows an expression;
# otherwise it's a plain value, so nothing cooks for it.

FADE_EXPR = "op('receiver_callbacks').module.fade_level(%r, absTime.seconds)"


def fades():
    f = lab.fetch('fades', None)
    if f is None:
        f = {}
        lab.store('fades', f)
    return f


def fade_level(key, t=None):
    """How far up a fading area or sound is now (0-1); 1 when it isn't fading."""
    f = fades().get(key)
    if not f:
        return 1.0
    t0, a, b, dur = f[0], f[1], f[2], f[3]
    t = absTime.seconds if t is None else t
    u = 1.0 if dur <= 0 else max(0.0, min(1.0, (t - t0) / dur))
    u = (1 - math.cos(math.pi * u)) / 2
    return a + (b - a) * u


def fade_par(key):
    """The parameter a fade moves: the area's fadeN brightness, or the sound slot's volume."""
    if isinstance(key, int):
        lv = lab.op('fade%d' % key)
        return lv.par.brightness1 if lv is not None else None
    ch = lab.op('sound%d' % int(key[1:]))
    return ch.par.volume if ch is not None and hasattr(ch.par, 'volume') else None


def fade_target(key):
    # A sound's own volume (its bar's slider), or an area's brightness (its bar's sun), which its fade eases up to.
    if isinstance(key, str):
        return float(lab.fetch('slot_volume', {}).get(key, 1.0))
    return area_level(key)


def area_level(area):
    """How bright an area shows its picture or video (0 black - 1 as it is): its timeline bar's brightness."""
    return float(lab.fetch('area_level', {}).get(area, 1.0))


def set_area_level(area, msg):
    try:
        level = max(0.0, min(1.0, float(msg.get('brightness', 1.0))))
    except (TypeError, ValueError):
        level = 1.0
    levels = dict(lab.fetch('area_level', {}))
    levels[area] = level
    lab.store('area_level', levels)
    return level


def brightness(msg):
    """A bar's brightness slider moved: the area dims or brightens where it is (mid-fade, the fade eases to it)."""
    area = int(msg.get('area', 0))
    if not 1 <= area <= AREAS:
        return 'area %s?' % msg.get('area'), 'no such area'
    level = set_area_level(area, msg)
    p = fade_par(area)
    if p is not None:
        if area in fades():
            p.expr = (FADE_EXPR % area) + (' * %r' % level)
        else:
            p.mode = ParMode.CONSTANT
            p.val = level
    return 'area %d' % area, 'brightness %d%%' % round(level * 100)


def start_fade(key, a, b, seconds, then=None):
    """Eases an area (int) or sound slot ('sK') from a to b over `seconds`; `then` ('hide' / 'stop') after."""
    tok = lab.fetch('fade_token', 0) + 1
    lab.store('fade_token', tok)
    f = fades()
    p = fade_par(key)
    if seconds <= 0 or p is None:
        f.pop(key, None)
        if p is not None:
            p.mode = ParMode.CONSTANT
            p.val = b * fade_target(key)
        return
    f[key] = (absTime.seconds, a, b, seconds, tok)
    lab.store('fades', f)
    p.expr = (FADE_EXPR % key) + (' * %r' % fade_target(key))
    p.mode = ParMode.EXPRESSION
    run("op(%r).module.end_fade(%r, %r, %r)" % (lab.op('receiver_callbacks').path, key, tok, then), delayMilliSeconds=int(seconds * 1000) + 30)


def end_fade(key, tok, then):
    f = fades()
    if f.get(key, (0, 0, 0, 0, None))[4] != tok:
        return  # Something newer came for this area or sound: it's in charge now.
    b = f.pop(key)[2]
    p = fade_par(key)
    if p is not None:
        p.mode = ParMode.CONSTANT
        p.val = b * fade_target(key)
    if then == 'hide':
        hide_area(key)
    elif then == 'stop':
        stop_slot(int(key[1:]))


def stop_fade(key):
    """No fade for this area or sound any more (shown or hidden straight away): full up again."""
    fades().pop(key, None)
    p = fade_par(key)
    if p is not None:
        p.mode = ParMode.CONSTANT
        p.val = fade_target(key)


def fade_in(key, msg):
    secs = float(msg.get('fade') or 0)
    if secs > 0:
        start_fade(key, 0.0, 1.0, secs)
    else:
        stop_fade(key)


def show(msg):
    area = int(msg.get('area', 0))
    if not 1 <= area <= AREAS:
        return 'area %s?' % msg.get('area'), 'no such area'
    where = 'area %d' % area
    kind = msg.get('kind')
    # Its bar's brightness (the fade eases up to it; none sent: as it is).
    set_area_level(area, msg)
    if kind == 'color':
        # A colour wash: the area's colour layer (switch input 2).
        hexv = (msg.get('value') or '#000000').lstrip('#')
        try:
            r, g, b = (int(hexv[i:i + 2], 16) / 255 for i in (0, 2, 4))
        except ValueError:
            return where, 'not a colour: %s' % msg.get('value')
        col = lab.op('color%d' % area)
        col.par.colorr, col.par.colorg, col.par.colorb = r, g, b
        lab.op('movie%d' % area).par.play = 0
        route(area, 2, msg)
        fade_in(area, msg)
        now(where, dict(msg, path=msg.get('value')))
        return where, 'colour shown'
    if kind == 'text':
        # Words on the area: its text layer (switch input 3).
        lab.op('words%d' % area).par.text = msg.get('value') or ''
        lab.op('movie%d' % area).par.play = 0
        route(area, 3, msg)
        fade_in(area, msg)
        now(where, dict(msg, path=(msg.get('value') or '')[:60]))
        return where, 'text shown'
    if kind == 'character':
        # An AI character: the app's character page (input 4), moving with the chatbot's voice.
        problem = show_character(area, msg)
        if problem:
            return where, problem
        lab.op('movie%d' % area).par.play = 0
        route(area, CHARACTER_INPUT, msg)
        fade_in(area, msg)
        now(where, dict(msg, path='AI character ' + (msg.get('value') or 'spectrum')))
        return where, 'character shown'
    path = full_path(msg)
    if not path or not os.path.isfile(path):
        return where, 'file missing'
    movie = lab.op('movie%d' % area)
    movie.par.file = path
    movie.par.textendright = 'cycle' if msg.get('loop') else 'hold'
    movie.par.play = 1
    movie.par.cuepulse.pulse()
    route(area, 1, msg)
    fade_in(area, msg)
    now(where, msg)
    return where, 'shown' if msg.get('kind') == 'image' else 'playing'


def reload_file(msg):
    # The app replaced this file (converted it to H.264): every area playing it opens it again.
    fp = os.path.normpath(full_path(msg))
    areas = [a for a in range(1, AREAS + 1)
             if fp and os.path.normpath(str(lab.op('movie%d' % a).par.file.eval())) == fp]
    for a in areas:
        lab.op('movie%d' % a).par.reloadpulse.pulse()
    return ', '.join('area %d' % a for a in areas) or 'media', 'reloaded' if areas else 'not showing'


def hide_area(area):
    stop_fade(area)
    route(area, 0, {})
    lab.op('movie%d' % area).par.play = 0
    now('area %d' % area)


def hide(msg):
    area = int(msg.get('area', 0))
    if not 1 <= area <= AREAS:
        return 'area %s?' % msg.get('area'), 'no such area'
    secs = float(msg.get('fade') or 0)
    if secs > 0:
        start_fade(area, fade_level(area), 0.0, secs, 'hide')
        return 'area %d' % area, 'fading out'
    hide_area(area)
    return 'area %d' % area, 'hidden'


# --- sound --------------------------------------------------------------------

def slot_rows():
    t = table('now_playing')
    return [(k, t['sound %d' % k, 'ID'].val, t['sound %d' % k, 'Loop'].val, t['sound %d' % k, 'Since'].val)
            for k in range(1, SLOTS + 1)]


def free_slot():
    rows = slot_rows()
    for k, sid, loop, since in rows:
        if not sid:
            return k
    # None free: the oldest sound that plays once, else the oldest of all.
    once = [r for r in rows if r[2] != 'yes'] or rows
    return min(once, key=lambda r: r[3])[0]


def stop_slot(k):
    fades().pop('s%d' % k, None)
    lab.op('sound%d' % k).par.play = 0
    now('sound %d' % k)


def play_sound(msg):
    path = full_path(msg)
    if not path or not os.path.isfile(path):
        return 'sound', 'file missing'
    k = free_slot()
    ch = lab.op('sound%d' % k)
    ch.par.file = path
    set_loop_audio(ch, bool(msg.get('loop')))
    set_volume(ch, msg, k)
    fade_in('s%d' % k, msg)
    set_pan(k, msg)
    ch.par.play = 1
    ch.par.cuepulse.pulse()
    now('sound %d' % k, msg)
    return 'slot %d' % k, 'playing'


def set_volume(ch, msg, k):
    # The sound's own volume from its bar's slider: 0 (silent) to 4 (four times the file; the app limits it, TouchDesigner does not).
    v = max(0.0, min(4.0, float(msg.get('volume', 1))))
    vols = lab.fetch('slot_volume', {})
    vols['s%d' % k] = v
    lab.store('slot_volume', vols)
    if not hasattr(ch.par, 'volume'):
        return
    f = fades().get('s%d' % k)
    if f:
        # Fading: it eases to (or from) the new volume instead.
        ch.par.volume.expr = (FADE_EXPR % ('s%d' % k)) + ' * %r' % v
    else:
        ch.par.volume.mode = ParMode.CONSTANT
        ch.par.volume = v


def sound_volume(msg):
    sid = msg.get('id')
    slots = [k for k, rid, _, _ in slot_rows() if rid and rid == sid]
    for k in slots:
        set_volume(lab.op('sound%d' % k), msg, k)
    vol = round(max(0.0, min(4.0, float(msg.get('volume', 1)))) * 100)
    return ', '.join('slot %d' % k for k in slots) or 'sound', 'volume %d%%' % vol if slots else 'not playing'


def set_pan(k, msg):
    # Where the sound is heard in the room (the app's Spatialized Audio): how loud speakers 1-4 play it.
    c = lab.op('sp_pan%d' % k)
    if c is None:
        return
    gains = msg.get('pan') or [0.5, 0.5, 0.5, 0.5]
    for n in range(4):
        g = float(gains[n]) if n < len(gains) else 0.0
        getattr(c.par, 'value%d' % n).val = max(0.0, min(1.0, g))


def sound_pan(msg):
    sid = msg.get('id')
    slots = [k for k, rid, _, _ in slot_rows() if rid and rid == sid]
    for k in slots:
        set_pan(k, msg)
    g = msg.get('pan') or []
    text = ' '.join('%d:%d%%' % (n + 1, round(float(v) * 100)) for n, v in enumerate(g[:4]))
    return ', '.join('slot %d' % k for k in slots) or 'sound', ('speakers ' + text) if slots else 'not playing'


def sound_loop(msg):
    sid = msg.get('id')
    slots = [k for k, rid, _, _ in slot_rows() if rid and rid == sid]
    on = bool(msg.get('loop'))
    for k in slots:
        set_loop_audio(lab.op('sound%d' % k), on)
        table('now_playing')['sound %d' % k, 'Loop'] = 'yes' if on else 'no'
    return ', '.join('slot %d' % k for k in slots) or 'sound', ('looping' if on else 'not looping') if slots else 'not playing'


def stop_sound(msg):
    sid = msg.get('id')
    stopped = [k for k, rid, _, _ in slot_rows() if rid and (not sid or rid == sid)]
    secs = float(msg.get('fade') or 0)
    for k in stopped:
        if secs > 0:
            start_fade('s%d' % k, fade_level('s%d' % k), 0.0, secs, 'stop')
        else:
            stop_slot(k)
    done = 'fading out' if secs > 0 else 'stopped'
    return ', '.join('slot %d' % k for k in stopped) or 'sound', done if stopped else 'not playing'


def levels(msg):
    gain = max(0.0, min(1.0, float(msg.get('gain', 1))))
    seconds = max(0.0, float(msg.get('ms', 150))) / 1000
    lag = lab.op('level_lag')
    current = lab.op('level')
    if gain < float(current.par.value0):
        lag.par.lag2 = seconds
    else:
        lag.par.lag1 = seconds
    current.par.value0 = gain
    return 'audio', 'volume %d%%' % round(gain * 100)


def clear(msg):
    for area in range(1, AREAS + 1):
        hide_area(area)
    for k in range(1, SLOTS + 1):
        stop_slot(k)
    return 'everything', 'cleared'


# --- the media list -----------------------------------------------------------

def media_list(msg):
    t = table('media_list')
    t.clear(keepFirstRow=True)
    root = media_root()
    found = 0
    for item in msg.get('items', []):
        path = item.get('path', '')
        # Looked for as a show message finds it: in the scene's folder (or a team's), then the Media Folder.
        here = bool(path) and os.path.isfile(full_path({'path': path, 'folder': msg.get('folder'), 'team': msg.get('team')}))
        found += here
        t.appendRow([item.get('id', ''), item.get('name', ''), path, item.get('kind', ''),
                     item.get('status', ''), 'yes' if here else 'NO'])
    n = len(msg.get('items', []))
    return 'media list', '%d of %d files found' % (found, n)


# Zones 1 and 3 (projectors 5 and 6): each Kantan shape of kantanMapper_P56 shows its own area. On
# opening the .toe, Kantan has been setting all six to area 15 (2026-11-21 and 11-25: zone 1 black, the
# scene label gone), so the receiver puts them back whenever the app connects.
P56_SHAPES = ((1, 12), (3, 14), (4, 13), (6, 17), (7, 16), (8, 15))


def fix_zone_textures():
    shapes = op('/project1/MAPPER/kantanMapper_P56/project/allShapes')
    if shapes is None:
        return 0
    fixed = 0
    for item, area in P56_SHAPES:
        p = shapes.op('item%d/parameters' % item)
        want = '/project1/immersive_lab/area%d' % area
        if p is None or not hasattr(p.par, 'Texture'):
            continue
        now = p.par.Texture.eval()
        if getattr(now, 'path', now) != want:
            p.par.Texture = want
            fixed += 1
    return fixed


def hello(msg):
    try:
        fixed = fix_zone_textures()
    except Exception:
        fixed = 0
    try:
        moved = check_screens(force=True)
    except Exception:
        moved = []
    return 'app', 'connected' + (' (zone 1/3 textures put back: %d)' % fixed if fixed else '') + (
        ' (projector windows put back: %s)' % ', '.join(w.name for w in moved) if moved else '')


# The latest messages as they arrived (with their folder and team), for {"type":"diag"} - so the log
# can be read with curl instead of the Textport (2026-11-16).
RECENT = []


def diag(msg):
    t = table('message_log')
    rows = [[c.val for c in t.row(r)] for r in range(min(t.numRows, int(msg.get('rows', 40))))]
    return 'diag', 'ok', {'log': rows, 'recent': RECENT[-int(msg.get('rows', 40)):]}


# --- the projectors (projector_output.py's windows) --------------------------

def projector_out():
    return lab.parent().op('projector_out')


def projector_windows(po):
    return sorted(po.findChildren(type=windowCOMP, depth=1), key=lambda w: w.digits or 0)


# Each projector window's screen, remembered by WHERE that screen is (its left/top corner), not by its
# number: TouchDesigner numbers monitors by position, so plugging a projector in or out renumbers them
# while the windows stay put - and a window's "display" number then points at another screen (2026-11-09:
# two new projectors went in on the left and every number moved up by 2). Before any projector action the
# numbers are put right from the remembered positions; after a swap the new positions are remembered.

def monitor_at(left, top):
    for m in monitors:
        if m.left == left and m.top == top:
            return m
    return None


def remember_screens(wins):
    for w in wins:
        d = w.par.display.eval()
        m = next((m for m in monitors if m.index == d), None)
        if m is not None:
            w.store('screen_at', [m.left, m.top])


def heal_screens(wins):
    """Puts each window's display number right from its remembered screen; returns the windows moved."""
    moved = []
    for w in wins:
        at = w.fetch('screen_at', None, search=False)
        if not at:
            continue
        m = monitor_at(at[0], at[1])
        if m is not None and m.index != w.par.display.eval():
            w.par.display = m.index
            moved.append(w)
    return moved


# Projectors 5 and 6 found by SIZE (2026-12-07). Five of the six Epsons report the same serial number, so
# macOS keeps reshuffling the pair beside the wall projectors (three arrangements seen: 11-10, 11-11,
# 12-07). A remembered position can then belong to the OTHER projector, and zones 1 and 3 swap. Rule:
# projector 6 is the only 2560-wide screen; projector 5 is the leftmost of the other projector screens
# (not the Acer) that wall projectors 1-4 aren't using. Checked on hello, on every projectors message
# and, at most every SIDE_CHECK_SECONDS, on any other message; a window is only reopened if it moved.
SIDE_WIDE = 2560
SIDE_CHECK_SECONDS = 5
SIDE_CHECKED = [0.0]


def place_side_projectors(wins):
    """Points windows 5 and 6 at their screens by size; returns the windows whose screen changed."""
    byn = dict((w.digits, w) for w in wins)
    w5, w6 = byn.get(5), byn.get(6)
    if w5 is None or w6 is None:
        return []
    wide = [m for m in monitors if not m.isPrimary and m.width == SIDE_WIDE]
    if len(wide) != 1:
        return []  # Not the room's setup (or the wide projector is unplugged): leave everything alone.
    walls = set(byn[n].par.display.eval() for n in (1, 2, 3, 4) if n in byn)
    free = sorted((m for m in monitors if not m.isPrimary and m.width != SIDE_WIDE and m.index not in walls),
                  key=lambda m: m.left)
    if not free:
        return []
    moved = []
    for w, m in ((w6, wide[0]), (w5, free[0])):
        if w.par.display.eval() != m.index:
            w.par.display = m.index
            moved.append(w)
        w.store('screen_at', [m.left, m.top])
    return moved


def reopen_windows(ws):
    """A window shows on its new screen only once reopened: close, then open one at a time."""
    ws = [w for w in ws if getattr(w, 'isOpen', False)]
    for w in ws:
        w.par.winclose.pulse()
    for k, w in enumerate(ws):
        run('op(args[0]).par.winopen.pulse()', w.path, delayFrames=15 + 12 * k)


def check_screens(force=False):
    """Every projector window back on its own screen (positions, then 5 and 6 by size). Returns the moved."""
    now_s = time.time()
    if not force and now_s - SIDE_CHECKED[0] < SIDE_CHECK_SECONDS:
        return []
    SIDE_CHECKED[0] = now_s
    po = projector_out()
    if po is None:
        return []
    wins = projector_windows(po)
    moved = heal_screens(wins)
    if any(w.fetch('screen_at', None, search=False) is None for w in wins):
        remember_screens(wins)
    moved += [w for w in place_side_projectors(wins) if w not in moved]
    if moved:
        reopen_windows(moved)
        log({'type': 'projectors', 'action': 'auto'}, 'screens',
            'put back: ' + ', '.join(w.name for w in moved))
    return moved


def projector_state():
    """What the app's projector step shows: how many projectors, and whether their numbers are up."""
    po = projector_out()
    if po is None:
        return None
    wins = projector_windows(po)
    return {'count': len(wins),
            'identify': bool(po.par.Identify.eval()) if hasattr(po.par, 'Identify') else False,
            'open': sum(1 for w in wins if getattr(w, 'isOpen', False))}


NO_PROJECTORS = 'no projector windows - run projector_output.py in TouchDesigner'


def projectors(msg):
    """projectors status / identify / open / close / assign."""
    action = msg.get('action', '')
    po = projector_out()
    if po is None:
        return 'projectors', NO_PROJECTORS, {'ok': False, 'projectors': None}
    wins = projector_windows(po)
    # Screens renumbered or reshuffled since (a projector plugged in or out, macOS rearranging the
    # identical Epsons): every window back on its own screen first.
    check_screens(force=True)
    if action == 'identify':
        po.par.Identify = bool(msg.get('on'))
        result = 'numbers shown' if msg.get('on') else 'numbers hidden'
    elif action == 'open':
        for w in wins:
            w.par.winopen.pulse()
        # A paused timeline freezes per-frame work such as Kantan's corner dragging.
        op('/').time.play = True
        result = '%d windows opened' % len(wins)
    elif action == 'close':
        for w in wins:
            w.par.winclose.pulse()
        result = 'windows closed'
    elif action == 'assign':
        # shows[r-1] = the number projector r (as labelled in the room) shows now. Projector r
        # gets the screen that number was going to, so each shows its own number afterwards.
        try:
            shows = [int(n) for n in msg.get('shows', [])]
        except (TypeError, ValueError):
            shows = []
        if sorted(shows) != list(range(1, len(wins) + 1)):
            return 'projectors', 'each number 1-%d once, please' % len(wins), {
                'ok': False, 'projectors': projector_state()}
        before = [w.par.display.eval() for w in wins]
        for r, w in enumerate(wins):
            w.par.display = before[shows[r] - 1]
        remember_screens(wins)
        reopen = [w for w in wins if getattr(w, 'isOpen', False)]
        for w in reopen:
            w.par.winclose.pulse()
        if reopen:
            run('for p in args[0]: op(p).par.winopen.pulse()', [w.path for w in reopen], delayFrames=5)
        # The reopened windows count as open (they reopen a few frames from now).
        return 'projectors', 'projectors reassigned', {
            'projectors': dict(projector_state(), open=len(reopen))}
    else:
        result = '%d projectors' % len(wins)
    return 'projectors', result, {'projectors': projector_state()}


# --- Kantan Mapper (the projection mapping editor) -----------------------------

def kantan_mapper():
    m = op('/project1/MAPPER/kantanMapper1')
    if m is None:
        found = [c for c in op('/').findChildren(type=COMP, name='kantanMapper*') if hasattr(c.par, 'Open')]
        m = found[0] if found else None
    return m


def kantan(msg):
    """kantan open / close: Kantan Mapper's editor window, on this computer's screen.
    "mapper": "p56" picks projectors 5 and 6's mapper (kantanMapper_P56) instead of the walls'."""
    if msg.get('mapper') == 'p56':
        m = op('/project1/MAPPER/kantanMapper_P56')
        if m is None:
            return 'kantan', 'no Kantan Mapper for projectors 5 and 6 - run add_kantan_p56.py', {'ok': False}
    else:
        m = kantan_mapper()
    if m is None:
        return 'kantan', 'no Kantan Mapper in this project', {'ok': False}
    if msg.get('action') == 'close':
        m.par.Close.pulse()
        return 'kantan', 'editor closed'
    # Kantan drags corners frame by frame, so the timeline must play.
    op('/').time.play = True
    m.par.Open.pulse()
    return 'kantan', 'editor open'


# --- area numbers (area_labels.py's numbers on the shapes) --------------------

def area_numbers(msg):
    """numbers show / hide / status: area_labels' Show Numbers switch."""
    labels = lab.parent().op('area_labels')
    if labels is None or not hasattr(labels.par, 'Shownumbers'):
        return 'numbers', 'no area numbers - run area_labels.py', {'ok': False, 'areaNumbers': None}
    if msg.get('action') in ('show', 'hide'):
        labels.par.Shownumbers = msg.get('action') == 'show'
        # Kantan only redraws while the timeline plays.
        op('/').time.play = True
    on = bool(labels.par.Shownumbers.eval())
    return 'numbers', 'numbers shown' if on else 'numbers hidden', {'areaNumbers': on}


# --- the scene label (mic on / off, scene number and title) --------------------
# The app draws the label as a see-through PNG the size of an area's picture. It is laid over that
# area's picture (made here the first time: fadeN -> label_overN -> areaN), so Kantan shows it wherever
# it shows the area, above whatever media is there. Saved in turn as ..._a.png and ..._b.png beside
# the project, so TouchDesigner always opens the new file.

def label_ops(area):
    pic, over = lab.op('label_pic%d' % area), lab.op('label_over%d' % area)
    if pic is None:
        fade = lab.op('fade%d' % area)
        pic = lab.create(moviefileinTOP, 'label_pic%d' % area)
        pic.nodeX, pic.nodeY = fade.nodeX, fade.nodeY - 110
        over = lab.create(overTOP, 'label_over%d' % area)
        over.nodeX, over.nodeY = fade.nodeX + 25, fade.nodeY - 55
        over.inputConnectors[0].connect(pic)
        over.inputConnectors[1].connect(fade)
        set_par(over, 'outputresolution', 'custom')
        for name, expr in (('resolutionw', 'parent().par.Width'), ('resolutionh', 'parent().par.Height')):
            p = getattr(over.par, name, None)
            if p is not None:
                p.expr = expr
        set_par(over, 'prefit', 'fill')
    return pic, over


def scene_label(msg):
    """label show (png: base64, area) / hide (area)."""
    area = int(msg.get('area') or 0)
    if not 1 <= area <= AREAS:
        return '', 'no such area'
    where = 'area %d label' % area
    target, fade = lab.op('area%d' % area), lab.op('fade%d' % area)
    if msg.get('action') == 'hide':
        if lab.op('label_over%d' % area) is not None:
            target.inputConnectors[0].connect(fade)
        return where, 'label hidden'
    import base64
    folder = os.path.join(project.folder, 'scene_labels')
    os.makedirs(folder, exist_ok=True)
    pic, over = label_ops(area)
    old = str(pic.par.file.eval())
    path = os.path.join(folder, 'area%d_%s.png' % (area, 'b' if old.endswith('_a.png') else 'a'))
    with open(path, 'wb') as f:
        f.write(base64.b64decode(msg.get('png') or ''))
    pic.par.file = path
    target.inputConnectors[0].connect(over)
    # Kantan only redraws while the timeline plays.
    op('/').time.play = True
    return where, 'label shown'


HANDLERS = {
    ('label', 'show'): scene_label,
    ('label', 'hide'): scene_label,
    ('media', 'show'): show,
    ('media', 'play'): show,
    ('media', 'hide'): hide,
    ('media', 'reload'): reload_file,
    ('media', 'brightness'): brightness,
    ('sound', 'play'): play_sound,
    ('sound', 'stop'): stop_sound,
    ('sound', 'volume'): sound_volume,
    ('sound', 'loop'): sound_loop,
    ('sound', 'pan'): sound_pan,
    ('levels', ''): levels,
    ('clear', ''): clear,
    ('medialist', ''): media_list,
    ('hello', ''): hello,
    ('diag', ''): diag,
    ('projectors', 'status'): projectors,
    ('projectors', 'identify'): projectors,
    ('projectors', 'open'): projectors,
    ('projectors', 'close'): projectors,
    ('projectors', 'assign'): projectors,
    ('kantan', 'open'): kantan,
    ('kantan', 'close'): kantan,
    ('numbers', 'show'): area_numbers,
    ('numbers', 'hide'): area_numbers,
    ('numbers', 'status'): area_numbers,
}


def handle(text):
    """Does what one message says; returns the reply for the app."""
    try:
        msg = json.loads(text)
    except Exception:
        log({'type': '?'}, '', 'not JSON')
        return {'type': 'result', 'ok': False, 'result': 'not JSON'}
    # Kantan Mapper only redraws while the timeline plays: a stopped timeline leaves the wall projectors
    # black whatever the areas show (2026-11-16). Any message from the app starts it again.
    if msg.get('type') != 'voice' and not op('/').time.play:
        op('/').time.play = True
    # Projectors 5 and 6 reshuffled by macOS: caught on the next message (at most every few seconds).
    if msg.get('type') not in ('voice', 'diag', 'hello', 'projectors'):
        try:
            check_screens()
        except Exception as e:
            log({'type': 'projectors', 'action': 'auto'}, 'screens', 'error: %s' % e)
    if 'cue' in msg and 'type' not in msg:
        # A stage cue from the app's server (the flow's TouchDesigner address).
        log({'type': 'cue', 'action': msg.get('cue', ''), 'id': msg.get('stage', '')}, '', 'cue')
        return {'type': 'result', 'ok': True, 'result': 'cue'}
    handler = HANDLERS.get((msg.get('type', ''), msg.get('action', '')))
    if handler is None:
        log(msg, '', 'unknown message')
        return {'type': 'result', 'ok': False, 'result': 'unknown message', 'ref': msg.get('ref')}
    extra = {}
    try:
        # A handler returns (where, result), or (where, result, more for the reply).
        where, result, *more = handler(msg)
        extra = more[0] if more else {}
    except Exception as e:
        where, result = '', 'error: %s' % e
    log(msg, where, result)
    if msg.get('type') != 'diag':
        brief = dict((k, msg[k]) for k in ('type', 'action', 'area', 'id', 'path', 'folder', 'team') if k in msg)
        if 'items' in msg:
            brief['items'] = len(msg['items'])
        brief['result'] = result
        brief['time'] = time.strftime('%H:%M:%S')
        RECENT.append(brief)
        del RECENT[:-60]
    reply = {'type': 'result', 'ok': result not in ('file missing', 'no such area') and not result.startswith('error'),
             'result': result, 'where': where, 'id': msg.get('id'), 'ref': msg.get('ref')}
    reply.update(extra)
    if msg.get('type') == 'hello':
        root = media_root()
        reply.update({'type': 'ready', 'areas': AREAS, 'soundSlots': SLOTS, 'mediaFolder': root,
                      'width': int(lab.par.Width.eval()), 'height': int(lab.par.Height.eval()),
                      'folderFound': os.path.isdir(root), 'project': project.name})
    return reply


# --- Web Server DAT callbacks -------------------------------------------------

def voice(webServerDAT, client, data):
    """The voice stream for AI characters: True if `data` was one of its messages (handled here)."""
    if not data.startswith('{"type":"voice"'):
        return False
    if '"action":"listen"' in data:
        LISTENERS.add(client)
        return True
    for c in list(LISTENERS):
        try:
            webServerDAT.webSocketSendText(c, data)
        except Exception:
            LISTENERS.discard(c)
    return True


def onWebSocketReceiveText(webServerDAT, client, data):
    if voice(webServerDAT, client, data):
        return
    webServerDAT.webSocketSendText(client, json.dumps(handle(data)))


def onHTTPRequest(webServerDAT, request, response):
    if request.get('method') == 'POST':
        body = request.get('data', '')
        if isinstance(body, (bytes, bytearray)):
            body = body.decode('utf-8', 'replace')
        reply = handle(body)
    else:
        reply = {'type': 'ready', 'result': 'Immersive Lab receiver - send JSON by WebSocket or POST'}
    response['statusCode'] = 200
    response['statusReason'] = 'OK'
    response['Content-Type'] = 'application/json'
    response['Access-Control-Allow-Origin'] = '*'
    response['data'] = json.dumps(reply)
    return response


def onWebSocketOpen(webServerDAT, client, uri):
    return


def onWebSocketClose(webServerDAT, client):
    LISTENERS.discard(client)


def onWebSocketReceiveBinary(webServerDAT, client, data):
    return


def onWebSocketReceivePing(webServerDAT, client, data):
    webServerDAT.webSocketSendPong(client, data=data)


def onWebSocketReceivePong(webServerDAT, client, data):
    return


def onServerStart(webServerDAT):
    return


def onServerStop(webServerDAT):
    return
'''

GUIDE = [
    ['Message', 'What TouchDesigner does', 'Example'],
    ['media show', 'Shows a picture in an area (1-17: zone 2 is 1-11, zone 1 is 12-14, zone 3 is 15-17)',
     '{"type":"media","action":"show","area":3,"id":"M-001","path":"Maya.jpg","kind":"image"}'],
    ['media show (colour)', 'Fills an area with a colour (hex), no file',
     '{"type":"media","action":"show","area":4,"id":"M-020","kind":"color","value":"#0b1d36"}'],
    ['media show (text)', 'Shows words in an area (white on black, centred), no file',
     '{"type":"media","action":"show","area":5,"id":"M-021","kind":"text","value":"Welcome to the clinic"}'],
    ['media show (AI character)', 'Shows an AI character (the app page at url, in a Web Render TOP) that moves with the chatbot\'s voice',
     '{"type":"media","action":"show","area":3,"id":"M-030","kind":"character","value":"#ff2a2a","url":"http://localhost:3000/ai-character/show?td=ws://localhost:9980&color=ff2a2a"}'],
    ['voice listen', 'From a character page: send it the voice from now on (not logged, no reply)',
     '{"type":"voice","action":"listen"}'],
    ['voice level', 'From the app, ~30 a second while a character shows: passed on to the listening pages (not logged, no reply)',
     '{"type":"voice","action":"level","level":0.6,"low":0.4,"mid":0.7,"high":0.2}'],
    ['media play', 'Plays a video in an area; loop true = loops, false = plays once and holds the last frame',
     '{"type":"media","action":"play","area":5,"id":"M-007","path":"monitor.mov","kind":"video","loop":true}'],
    ['media hide', 'Clears an area to black', '{"type":"media","action":"hide","area":5}'],
    ['(fade)', 'On media show / play / hide and sound play / stop: eases it in from black or silence (or out, '
     'then hides or stops it) over this many seconds - a bar\'s fade on the app\'s timeline',
     '{"type":"media","action":"hide","area":5,"fade":1}'],
    ['(uv)', 'On media show / play: placed on the app\'s room drawing - the area shows its slice of the whole '
     'picture (output u,v -> picture u,v, a 3x3 matrix row by row; divide by the third)',
     '{"type":"media","action":"show","area":5,"path":"forest.jpg","kind":"image","uv":[1,0,0,0,1,0,0,0,1]}'],
    ['(folder)', 'On media and sound messages: the scene\'s media folder, looked for inside the Media Folder',
     '{"type":"media","action":"show","area":2,"folder":"Scene 3 media","path":"forest.jpg","kind":"image"}'],
    ['sound play', 'Plays a sound on a free audio slot (1-8); loop true = until stopped; volume 0-4 (its bar\'s slider); pan = speakers 1-4',
     '{"type":"sound","action":"play","id":"M-014","path":"ding.mp3","loop":false,"volume":1,"pan":[0.5,0.5,0.5,0.5]}'],
    ['media reload', 'A file the app replaced (converted to H.264): areas showing it open it again',
     '{"type":"media","action":"reload","folder":"Scene 3 media","path":"forest.mov"}'],
    ['sound pan', 'Where a playing sound is heard: how loud speakers 1-4 play it (0-1 each; 1 front left, 2 back right, 3 back left, 4 front right)',
     '{"type":"sound","action":"pan","id":"M-014","pan":[1,0,0,0]}'],
    ['sound volume', 'Sets a playing sound\'s own volume, 0 (silent) to 4', '{"type":"sound","action":"volume","id":"M-014","volume":0.8}'],
    ['sound loop', 'Turns a playing sound\'s looping on or off', '{"type":"sound","action":"loop","id":"M-014","loop":true}'],
    ['sound stop', 'Stops that sound (no id = every sound)', '{"type":"sound","action":"stop","id":"M-014"}'],
    ['levels', 'Sets the sounds\' volume (0-1), easing over ms - the Music / Sounds volume and the dip under the voice',
     '{"type":"levels","gain":0.4,"ms":400}'],
    ['clear', 'Hides every area and stops every sound (restart, new scene)', '{"type":"clear"}'],
    ['medialist', 'The app\'s media list (the sheet\'s Media tab) - fills media_list and checks each file is there',
     '{"type":"medialist","items":[{"id":"M-001","name":"Maya.jpg","path":"Maya.jpg","kind":"image","status":"present"}]}'],
    ['hello', 'The app checking in; TouchDesigner replies "ready" with its folder', '{"type":"hello"}'],
    ['projectors status', 'How many projector windows projector_output.py made, and whether their numbers show',
     '{"type":"projectors","action":"status"}'],
    ['projectors identify', 'Shows (on true) or hides "PROJECTOR N" on each projector',
     '{"type":"projectors","action":"identify","on":true}'],
    ['projectors open / close', 'Opens (and plays the timeline) or closes the projector windows',
     '{"type":"projectors","action":"open"}'],
    ['kantan open / close', 'Opens (and plays the timeline) or closes Kantan Mapper\'s editor window',
     '{"type":"kantan","action":"open"}'],
    ['numbers show / hide / status', 'Shows or hides the area numbers on the shapes (area_labels.py)',
     '{"type":"numbers","action":"hide"}'],
    ['label show / hide', 'The scene label (mic on / off, scene number and title): a see-through PNG (base64) '
     'the size of an area\'s picture, laid over that area\'s media; hide takes it off',
     '{"type":"label","action":"show","area":13,"png":"iVBORw0..."}'],
    ['projectors assign', 'shows: the number each projector (1, 2, ... as labelled in the room) shows now; '
     'swaps their screens so each shows its own', '{"type":"projectors","action":"assign","shows":[2,3,1,4]}'],
    ['(cue)', 'A stage cue from the app\'s server (the flow\'s TouchDesigner address) - logged only',
     '{"cue":"...","trigger":"...","stage":"2","sessionId":"...","slots":{}}'],
]


# Input 0: the area's fitted picture (as before). Input 1: the same, unfitted. Placed (uPlaced.x = 1),
# each output point is taken through the uv matrix to the picture; outside it, black.
PLACED_SHADER = '''uniform vec4 uRow0;
uniform vec4 uRow1;
uniform vec4 uRow2;
uniform vec4 uPlaced;
out vec4 fragColor;
void main()
{
    vec2 uv = vUV.st;
    if (uPlaced.x < 0.5) {
        fragColor = TDOutputSwizzle(texture(sTD2DInputs[0], uv));
        return;
    }
    vec3 o = vec3(uv, 1.0);
    vec3 p = vec3(dot(uRow0.xyz, o), dot(uRow1.xyz, o), dot(uRow2.xyz, o));
    vec4 c = vec4(0.0, 0.0, 0.0, 1.0);
    if (p.z > 0.0) {
        vec2 q = p.xy / p.z;
        if (q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0)
            c = vec4(texture(sTD2DInputs[1], q).rgb, 1.0);
    }
    fragColor = TDOutputSwizzle(c);
}
'''


SPEAKERS = 4


def build_spatial(lab):
    """Spatialized audio: each sound slot, made mono, is played by the room's four speakers (the
    GIGAPORT eX's outputs 1-4) as loud as its sp_panN levels say - the app sets them from where the
    sound's dot is. Safe to run again: it replaces its own nodes (named sp_...) and leaves the rest."""
    for o in list(lab.findChildren(name='sp_*', depth=1)):
        o.destroy()
    buses = []
    for n in range(1, SPEAKERS + 1):
        bus = place(lab.create(mathCHOP, 'sp_bus%d' % n), 1000, -1100 - (n - 1) * 160)
        setp(bus, 'chopop', 'add')
        buses.append(bus)
    for k in range(1, SOUND_SLOTS + 1):
        y = -1100 - (k - 1) * 130
        mono = place(lab.create(mathCHOP, 'sp_mono%d' % k), 0, y)
        mono.inputConnectors[0].connect(lab.op('sound%d' % k))
        setp(mono, 'chanop', 'avg')
        name = place(lab.create(renameCHOP, 'sp_name%d' % k), 150, y)
        name.inputConnectors[0].connect(mono)
        setp(name, 'renamefrom', '*')
        setp(name, 'renameto', 'm')
        pan = place(lab.create(constantCHOP, 'sp_pan%d' % k), 300, y - 60)
        for n in range(SPEAKERS):
            setp(pan, 'name%d' % n, 's%d' % (n + 1))
            setp(pan, 'value%d' % n, 0.5)
        for n in range(1, SPEAKERS + 1):
            g = place(lab.create(mathCHOP, 'sp_%d_%d' % (k, n)), 450 + (n - 1) * 120, y)
            g.inputConnectors[0].connect(name)
            g.par.gain.expr = "op('sp_pan%d')['s%d']" % (k, n)
            buses[n - 1].inputConnectors[k - 1].connect(g)
    quad = place(lab.create(mergeCHOP, 'sp_quad'), 1300, -1300)
    for n, bus in enumerate(buses, 1):
        out = place(lab.create(renameCHOP, 'sp_out%d' % n), 1150, -1100 - (n - 1) * 160)
        out.inputConnectors[0].connect(bus)
        setp(out, 'renamefrom', '*')
        setp(out, 'renameto', 'speaker%d' % n)
        quad.inputConnectors[n - 1].connect(out)
    level = place(lab.create(mathCHOP, 'sp_level'), 1450, -1300)
    level.inputConnectors[0].connect(quad)
    level.par.gain.expr = "op('level_lag')['gain']"
    dev = lab.op('audio_out')
    dev.inputConnectors[0].connect(level)
    dev.nodeX, dev.nodeY = 1600, -1300
    # The room's speakers: the GIGAPORT eX, if this computer has it.
    p = getattr(dev.par, 'device', None)
    if p is not None and p.isMenu:
        giga = [(v, l) for v, l in zip(p.menuNames, p.menuLabels) if 'gigaport' in (v + l).lower()]
        if giga:
            p.val = giga[0][0]
            print('Sound goes to %s (speakers 1-4 on its outputs 1-4).' % giga[0][1])
        else:
            warn('No GIGAPORT found for audio_out - sound goes to %s.' % (p.menuLabels[p.menuIndex] if p.menuLabels else '?'))


def build():
    home = op('/project1') or root
    old = home.op('immersive_lab')
    if old is not None:
        old.destroy()
    lab = place(home.create(baseCOMP, 'immersive_lab'), 0, 0)
    lab.color = (0.2, 0.35, 0.65)

    page = lab.appendCustomPage('Immersive Lab')
    page.appendFolder('Mediafolder', label='Media Folder')
    page.appendInt('Port', label='Port')
    page.appendInt('Width', label='Output Width')
    page.appendInt('Height', label='Output Height')
    page.appendInt('Areas', label='Projection Areas')
    page.appendInt('Soundslots', label='Sound Slots')
    page.appendPulse('Openpreview', label='Open Preview')
    lab.par.Mediafolder = MEDIA_FOLDER
    lab.par.Port = PORT
    lab.par.Width = WIDTH
    lab.par.Height = HEIGHT
    lab.par.Areas = AREAS
    lab.par.Soundslots = SOUND_SLOTS
    for name in ('Areas', 'Soundslots'):
        try:
            lab.par[name].readOnly = True
        except Exception:
            pass

    # Tables
    guide = place(lab.create(tableDAT, 'message_guide'), -800, 600)
    guide.clear()
    for row in GUIDE:
        guide.appendRow(row)

    logt = place(lab.create(tableDAT, 'message_log'), -800, 400)
    logt.clear()
    logt.appendRow(['Time', 'Type', 'Action', 'Area / slot', 'ID', 'File', 'Loop', 'Result'])

    nowt = place(lab.create(tableDAT, 'now_playing'), -800, 200)
    nowt.clear()
    nowt.appendRow(['Output', 'ID', 'File', 'Loop', 'Since'])
    for a in range(1, AREAS + 1):
        nowt.appendRow(['area %d' % a, '', '', '', ''])
    for k in range(1, SOUND_SLOTS + 1):
        nowt.appendRow(['sound %d' % k, '', '', '', ''])

    ml = place(lab.create(tableDAT, 'media_list'), -800, 0)
    ml.clear()
    ml.appendRow(['ID', 'File name', 'Path', 'Type', 'Status', 'Found'])

    # Receiver
    cb = place(lab.create(textDAT, 'receiver_callbacks'), -600, 800)
    cb.text = CALLBACKS
    ws = place(lab.create(webserverDAT, 'receiver'), -800, 800)
    setp(ws, 'callbacks', cb.name)
    ws.par.port.expr = "parent().par.Port"
    setp(ws, 'active', True)

    # Pictures and video: movie -> fit -> switch (black / media) -> area null -> out
    black = place(lab.create(constantTOP, 'black'), -400, 600)
    setp(black, 'outputresolution', 'custom')
    black.par.resolutionw.expr = 'parent().par.Width'
    black.par.resolutionh.expr = 'parent().par.Height'
    for c in ('colorr', 'colorg', 'colorb'):
        setp(black, c, 0)
    setp(black, 'alpha', 1)

    # The placed-picture shader, shared by placed1 ... placed11.
    shader = place(lab.create(textDAT, 'placed_shader'), -400, 400)
    shader.text = PLACED_SHADER

    preview = place(lab.create(layoutTOP, 'preview'), 900, 600)
    for a in range(1, AREAS + 1):
        y = 600 - (a - 1) * 160
        movie = place(lab.create(moviefileinTOP, 'movie%d' % a), -200, y)
        setp(movie, 'playmode', 'sequential')
        setp(movie, 'play', False)
        setp(movie, 'textendright', 'cycle')
        fit = place(lab.create(fitTOP, 'fit%d' % a), 0, y)
        fit.inputConnectors[0].connect(movie)
        setp(fit, 'fit', 'fitoutside')
        setp(fit, 'outputresolution', 'custom')
        fit.par.resolutionw.expr = 'parent().par.Width'
        fit.par.resolutionh.expr = 'parent().par.Height'
        # A colour wash and words, for text and colour items (no file).
        col = place(lab.create(constantTOP, 'color%d' % a), 0, y - 50)
        setp(col, 'outputresolution', 'custom')
        col.par.resolutionw.expr = 'parent().par.Width'
        col.par.resolutionh.expr = 'parent().par.Height'
        setp(col, 'alpha', 1)
        words = place(lab.create(textTOP, 'words%d' % a), 0, y - 100)
        setp(words, 'outputresolution', 'custom')
        words.par.resolutionw.expr = 'parent().par.Width'
        words.par.resolutionh.expr = 'parent().par.Height'
        setp(words, 'alignx', 'center')
        setp(words, 'aligny', 'center')
        setp(words, 'fontsizex', 110)
        setp(words, 'wordwrap', True)
        setp(words, 'bgalpha', 1)
        sw = place(lab.create(switchTOP, 'switch%d' % a), 200, y)
        sw.inputConnectors[0].connect(black)
        sw.inputConnectors[1].connect(fit)
        sw.inputConnectors[2].connect(col)
        sw.inputConnectors[3].connect(words)
        setp(sw, 'index', 0)
        # The same sources unfitted, for a picture placed on the room drawing (see route()).
        raw = place(lab.create(switchTOP, 'raw%d' % a), 200, y - 60)
        raw.inputConnectors[0].connect(black)
        raw.inputConnectors[1].connect(movie)
        raw.inputConnectors[2].connect(col)
        raw.inputConnectors[3].connect(words)
        setp(raw, 'index', 0)
        g = place(lab.create(glslTOP, 'placed%d' % a), 300, y)
        g.inputConnectors[0].connect(sw)
        g.inputConnectors[1].connect(raw)
        setp(g, 'pixeldat', shader.path)
        setp(g, 'outputresolution', 'custom')
        g.par.resolutionw.expr = 'parent().par.Width'
        g.par.resolutionh.expr = 'parent().par.Height'
        for i, name in enumerate(('uRow0', 'uRow1', 'uRow2', 'uPlaced')):
            for pname in ('vec%dname' % i, 'uniname%d' % i):
                if getattr(g.par, pname, None) is not None:
                    setp(g, pname, name)
                    break
            else:
                problems.append('%s: no uniform name parameter for %s' % (g.path, name))
        # Fades in and out (a bar's fade on the app's timeline): brightness, 1 unless fading.
        fade = place(lab.create(levelTOP, 'fade%d' % a), 350, y)
        fade.inputConnectors[0].connect(g)
        setp(fade, 'brightness1', 1)
        area = place(lab.create(nullTOP, 'area%d' % a), 400, y)
        area.inputConnectors[0].connect(fade)
        out = place(lab.create(outTOP, 'out%d' % a), 600, y)
        out.inputConnectors[0].connect(area)
        # The preview only: the area's number in its corner, so even black areas can be told apart.
        label = place(lab.create(textTOP, 'label%d' % a), 600, y - 60)
        setp(label, 'text', str(a))
        setp(label, 'outputresolution', 'custom')
        label.par.resolutionw.expr = 'parent().par.Width'
        label.par.resolutionh.expr = 'parent().par.Height'
        setp(label, 'fontsizex', 90)
        setp(label, 'alignx', 'left')
        setp(label, 'aligny', 'top')
        setp(label, 'positionx', 30)
        setp(label, 'positiony', -20)
        setp(label, 'bgalpha', 0)
        tile = place(lab.create(overTOP, 'tile%d' % a), 750, y)
        tile.inputConnectors[0].connect(label)
        tile.inputConnectors[1].connect(area)
        preview.inputConnectors[a - 1].connect(tile)
    setp(preview, 'align', 'gridrows')

    # Sound: slots -> mix (with the app's volume, eased by level_lag) -> audio_out
    level = place(lab.create(constantCHOP, 'level'), 0, -1500)
    setp(level, 'name0', 'gain')
    setp(level, 'value0', 1)
    lag = place(lab.create(lagCHOP, 'level_lag'), 200, -1500)
    lag.inputConnectors[0].connect(level)
    setp(lag, 'lag1', 1.2)
    setp(lag, 'lag2', 0.4)
    mix = place(lab.create(mathCHOP, 'mix'), 200, -1300)
    for k in range(1, SOUND_SLOTS + 1):
        ch = place(lab.create(audiofileinCHOP, 'sound%d' % k), -200, -1100 - (k - 1) * 130)
        setp(ch, 'playmode', 'sequential')
        setp(ch, 'play', False)
        mix.inputConnectors[k - 1].connect(ch)
    setp(mix, 'chopop', 'add')
    mix.par.gain.expr = "op('level_lag')['gain']"
    dev = place(lab.create(audiodeviceoutCHOP, 'audio_out'), 400, -1300)
    dev.inputConnectors[0].connect(mix)
    aout = place(lab.create(outCHOP, 'out_audio'), 400, -1450)
    aout.inputConnectors[0].connect(mix)
    build_spatial(lab)

    # The Open Preview button: a window with all 11 areas.
    pe = place(lab.create(parameterexecuteDAT, 'open_preview'), -600, 600)
    pe.text = "def onPulse(par):\n    if par.name == 'Openpreview':\n        par.owner.op('preview').openViewer()\n    return\n"
    setp(pe, 'op', '..')
    setp(pe, 'pars', 'Openpreview')
    setp(pe, 'valuechange', False)
    setp(pe, 'onpulse', True)
    preview.openViewer()

    print('Immersive Lab built at %s - receiver on port %d (ws://localhost:%d).' % (lab.path, PORT, PORT))
    if not os.path.isdir(MEDIA_FOLDER):
        warn('Media folder not found: ' + MEDIA_FOLDER)
    print('%d problem(s).' % len(problems) if problems else 'No problems.')
    return lab


build()
