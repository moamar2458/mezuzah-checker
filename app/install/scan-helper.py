#!/usr/bin/env python3
# Mezuzah Checker – PC helper (Ubuntu): the scanner, and a clear Hebrew voice for the read-out.
# A web page cannot talk to a scanner, so this small program does it for the app, the same way the app talks to
# Ollama: it runs on this computer only (127.0.0.1), and only the checker site may use it.
# It uses SANE (the "scanimage" program), which knows Wi-Fi scanners (sane-airscan / HP) and USB scanners.
# A scanner that is connected both by a USB cable and by Wi-Fi is shown once and scanned through the cable; when the
# cable does not answer (pulled out, or the scan fails), the same scan is done over Wi-Fi.
#   GET  /status            -> {"ok": true, "sane": true, ...}
#   GET  /scanners[?fresh=1] -> {"ok": true, "list": [{"id", "name", "via": "usb" | "wifi"}]}
#   POST /scan {"device", "dpi"} -> the page as a PNG picture (grey)
#   POST /speak {"text", "rate"}  -> Hebrew speech as a WAV sound (Piper, the "noa" voice – offline, free, CC BY 4.0)
# Started with the computer by the installer (a systemd user service). Nothing goes to the internet.
import glob, json, os, re, shutil, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

VERSION = '1.4'
PORT = int(os.environ.get('MEZUZAH_SCAN_PORT', '17345'))
ALLOWED = {'https://moamar2458.github.io'}
LOCAL = re.compile(r'^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$')
DPIS = [75, 100, 150, 200, 300, 400, 600, 1200]

scan_lock = threading.Lock()
speak_lock = threading.Lock()
DATA = os.path.dirname(os.path.abspath(__file__))
VOICE_MODEL = os.environ.get('MEZUZAH_VOICE', os.path.join(DATA, 'voice', 'he_IL-noa-medium.onnx'))
_voice = {'obj': None, 'err': None}


def voice_ready():
    if not os.path.exists(VOICE_MODEL):
        return False
    try:
        import piper  # noqa: F401  (installed by the installer, in this helper's own Python)
        return True
    except Exception:
        return False


def load_voice():
    if _voice['obj'] is None:
        from piper import PiperVoice
        _voice['obj'] = PiperVoice.load(VOICE_MODEL)
    return _voice['obj']


# ---------- Hebrew pronunciation ----------
# Piper's Hebrew reading (renikud) is good for most words, but it drops numbers and the word "לא", reads a single
# letter as nothing, and puts the stress in the wrong place in some words the read-out says all the time
# ("כשר" as kesar, "פסול" as pesol, "מקום" as makom with the stress on ma). The app's own words get a fixed
# pronunciation here (stressed IPA, like renikud's); every other word is read by Piper itself.
SAY = {
    'מקום': 'makˈom', 'המקום': 'hamakˈom', 'מקומות': 'mekomˈot', 'מתוך': 'mitˈoχ', 'שורה': 'ʃuʁˈa', 'בשורה': 'baʃuʁˈa',
    'אות': 'ʔˈot', 'האות': 'haʔˈot', 'באות': 'baʔˈot', 'אותיות': 'ʔotijˈot', 'מילה': 'milˈa', 'במילה': 'bemilˈa',
    'המילה': 'hamilˈa', 'המילים': 'hamilˈim', 'כשר': 'kaʃˈeʁ', 'כשרה': 'kʃeʁˈa', 'פסול': 'pasˈul', 'פסולה': 'psulˈa',
    'הידור': 'hidˈuʁ', 'בעיית': 'beajˈat', 'בעיה': 'beajˈa', 'לא': 'lˈo', 'כן': 'kˈen', 'ענית': 'anˈita',
    'אמרת': 'amˈaʁta', 'כבר': 'kvˈaʁ', 'הבא': 'habˈa', 'הבאה': 'habaʔˈa', 'הקודם': 'hakodˈem', 'גדול': 'gadˈol',
    'מדי': 'midˈaj', 'רווח': 'ʁˈevaχ', 'להיות': 'lihjˈot', 'נראית': 'niʁʔˈet', 'נראה': 'niʁʔˈe', 'אמורה': 'amuʁˈa',
    'האחרון': 'haʔaχaʁˈon', 'שמע': 'ʃemˈa', 'עצור': 'ʔatsˈoʁ', 'שוב': 'ʃˈuv', 'לבדוק': 'livdˈok', 'נוגעת': 'nogˈaʔat', 'סימן': 'simˈan', 'עודף': 'ʔodˈef', 'עודפת': 'ʔodˈefet', 'חסרה': 'χaseʁˈa', 'שליד': 'ʃelejˈad', 'השם': 'haʃˈem', 'חזור': 'χazˈoʁ', 'סופית': 'sofˈit',
    'הא': 'hˈe', 'אלף': 'ʔˈalef', 'בית': 'bˈet', 'גימל': 'gˈimel', 'דלת': 'dˈalet', 'וו': 'vˈav', 'זין': 'zˈajin',
    'חית': 'χˈet', 'טית': 'tˈet', 'יוד': 'jˈud', 'כף': 'kˈaf', 'למד': 'lˈamed', 'מם': 'mˈem', 'נון': 'nˈun',
    'סמך': 'sˈameχ', 'עין': 'ʔˈajin', 'פא': 'pˈe', 'צדי': 'tsˈadi', 'קוף': 'kˈuf', 'ריש': 'ʁˈejʃ', 'שין': 'ʃˈin', 'תו': 'tˈav',
}
# every word of the mezuzah, as it is read (the read-out says "in the word ..."); the Names are said as one says them
# when not praying: "השם", "אלוקינו"
MEZUZAH = {
    'שמע': 'ʃemˈa', 'ישראל': 'jisʁaʔˈel', 'יהוה': 'haʃˈem', 'אלהינו': 'elokˈenu', 'אחד': 'eχˈad', 'ואהבת': 'veʔahavtˈa',
    'את': 'ʔˈet', 'אלהיך': 'elokˈeχa', 'בכל': 'beχˈol', 'לבבך': 'levavχˈa', 'ובכל': 'uveχˈol', 'נפשך': 'nafʃeχˈa',
    'מאדך': 'meʔodˈeχa', 'והיו': 'vehajˈu', 'הדברים': 'hadevaʁˈim', 'האלה': 'haʔˈele', 'אשר': 'aʃˈeʁ', 'אנכי': 'ʔanoχˈi',
    'מצוך': 'metsavˈeχa', 'היום': 'hajˈom', 'על': 'ʔˈal', 'ושננתם': 'veʃinantˈam', 'לבניך': 'levanˈeχa',
    'ודברת': 'vedibaʁtˈa', 'בם': 'bˈam', 'בשבתך': 'beʃivteχˈa', 'בביתך': 'bevetˈeχa', 'ובלכתך': 'uveleχteχˈa',
    'בדרך': 'vadˈeʁeχ', 'ובשכבך': 'uveʃoχbeχˈa', 'ובקומך': 'uvekumˈeχa', 'וקשרתם': 'ukʃaʁtˈam', 'לאות': 'leʔˈot',
    'ידך': 'jadˈeχa', 'לטטפת': 'letotafˈot', 'בין': 'bˈejn', 'עיניך': 'ʔenˈeχa', 'וכתבתם': 'uχtavtˈam',
    'מזזות': 'mezuzˈot', 'ביתך': 'betˈeχa', 'ובשעריך': 'uviʃʔaʁˈeχa', 'והיה': 'vehajˈa', 'אם': 'ʔˈim',
    'תשמעו': 'tiʃmeʔˈu', 'אל': 'ʔˈel', 'מצותי': 'mitsvotˈaj', 'מצוה': 'metsavˈe', 'אתכם': 'ʔetχˈem',
    'לאהבה': 'leʔahavˈa', 'אלהיכם': 'elokeχˈem', 'ולעבדו': 'ulʔovdˈo', 'לבבכם': 'levavχˈem', 'נפשכם': 'nafʃeχˈem',
    'ונתתי': 'venatatˈi', 'מטר': 'metˈaʁ', 'ארצכם': 'aʁtseχˈem', 'בעתו': 'beʔitˈo', 'יורה': 'jˈoʁe',
    'ומלקוש': 'umalkˈoʃ', 'ואספת': 'veʔasaftˈa', 'דגנך': 'deganˈeχa', 'ותירשך': 'vetiʁoʃχˈa', 'ויצהרך': 'vejitshaʁˈeχa',
    'עשב': 'ʔˈesev', 'בשדך': 'besadˈeχa', 'לבהמתך': 'livhemtˈeχa', 'ואכלת': 'veʔaχaltˈa', 'ושבעת': 'vesavaʔtˈa',
    'השמרו': 'hiʃamʁˈu', 'לכם': 'laχˈem', 'פן': 'pˈen', 'יפתה': 'jiftˈe', 'וסרתם': 'vesaʁtˈem', 'ועבדתם': 'vaʔavadtˈem',
    'אלהים': 'elokˈim', 'אחרים': 'ʔaχeʁˈim', 'והשתחויתם': 'vehiʃtaχavitˈem', 'להם': 'lahˈem', 'וחרה': 'veχaʁˈa',
    'אף': 'ʔˈaf', 'בכם': 'baχˈem', 'ועצר': 'veʔatsˈaʁ', 'השמים': 'haʃamˈajim', 'ולא': 'velˈo', 'יהיה': 'jihjˈe',
    'והאדמה': 'vehaʔadamˈa', 'לא': 'lˈo', 'תתן': 'titˈen', 'יבולה': 'jevulˈa', 'ואבדתם': 'vaʔavadtˈem',
    'מהרה': 'meheʁˈa', 'מעל': 'meʔˈal', 'הארץ': 'haʔˈaʁets', 'הטבה': 'hatovˈa', 'נתן': 'notˈen', 'ושמתם': 'vesamtˈem',
    'דברי': 'devaʁˈaj', 'אלה': 'ʔˈele', 'ועל': 'veʔˈal', 'אתם': 'ʔotˈam', 'ידכם': 'jedχˈem', 'לטוטפת': 'letotafˈot',
    'עיניכם': 'ʔenejχˈem', 'ולמדתם': 'velimadtˈem', 'בניכם': 'bneχˈem', 'לדבר': 'ledabˈeʁ', 'מזוזות': 'mezuzˈot',
    'למען': 'lemˈaʔan', 'ירבו': 'jiʁbˈu', 'ימיכם': 'jemeχˈem', 'וימי': 'vimˈe', 'האדמה': 'haʔadamˈa', 'נשבע': 'niʃbˈa',
    'לאבתיכם': 'laʔavotejχˈem', 'לתת': 'latˈet', 'כימי': 'kimˈe',
}
SAY = {**MEZUZAH, **SAY}  # the app's own words first (e.g. "לא", "שמע" are the same in both)
LETTER_NAME = {'א': 'אלף', 'ב': 'בית', 'ג': 'גימל', 'ד': 'דלת', 'ה': 'הא', 'ו': 'וו', 'ז': 'זין', 'ח': 'חית', 'ט': 'טית',
               'י': 'יוד', 'כ': 'כף', 'ך': 'כף סופית', 'ל': 'למד', 'מ': 'מם', 'ם': 'מם סופית', 'נ': 'נון', 'ן': 'נון סופית',
               'ס': 'סמך', 'ע': 'עין', 'פ': 'פא', 'ף': 'פא סופית', 'צ': 'צדי', 'ץ': 'צדי סופית', 'ק': 'קוף', 'ר': 'ריש',
               'ש': 'שין', 'ת': 'תו'}
UNITS = ['', 'ˈaχat', 'ʃtˈajim', 'ʃalˈoʃ', 'ʔaʁbˈa', 'χamˈeʃ', 'ʃˈeʃ', 'ʃˈeva', 'ʃmonˈe', 'tˈeʃa']
TEENS = ['ˈeseʁ', 'ʔaχˈat esʁˈe', 'ʃtˈejm esʁˈe', 'ʃlˈoʃ esʁˈe', 'ʔaʁbˈa esʁˈe', 'χamˈeʃ esʁˈe', 'ʃˈeʃ esʁˈe',
         'ʃvˈa esʁˈe', 'ʃmonˈe esʁˈe', 'tʃˈa esʁˈe']
TENS = ['', '', 'esʁˈim', 'ʃloʃˈim', 'ʔaʁbaʔˈim', 'χamiʃˈim', 'ʃiʃˈim', 'ʃivʔˈim', 'ʃmonˈim', 'tiʃʔˈim']
HUNDREDS = ['', 'meʔˈa', 'matˈajim', 'ʃlˈoʃ meʔˈot', 'ʔaʁbˈa meʔˈot', 'χamˈeʃ meʔˈot', 'ʃˈeʃ meʔˈot', 'ʃvˈa meʔˈot',
            'ʃmonˈe meʔˈot', 'tʃˈa meʔˈot']


def and_(ipa):  # "and" before the last part of a number: ve-, but u- before sh-/b-/m-/p- sounds
    return ('u' if ipa.lstrip('ˈ')[:1] in 'ʃbmp' else 've') + ipa


def number_ipa(n):
    if n == 0:
        return 'ˈefes'
    if n >= 1000:
        return ' '.join(number_ipa(int(d)) for d in str(n))  # long numbers: digit by digit
    h, rest = divmod(n, 100)
    parts = [HUNDREDS[h]] if h else []
    if rest:
        if rest < 10:
            r = UNITS[rest]
        elif rest < 20:
            r = TEENS[rest - 10]
        else:
            t, u = divmod(rest, 10)
            r = TENS[t] + (' ' + and_(UNITS[u]) if u else '')
        parts.append(and_(r) if h and (rest < 10 or rest % 10 == 0 or rest < 20) else r)
    return ' '.join(parts)


def clause_ipa(v, words):
    """One clause (up to a comma): Piper reads it whole (the context helps it), then our fixed words are put in place."""
    plain = ['אחת' if w.isdigit() else w for w in words]  # a stand-in, so every word keeps its place
    try:
        toks = ' '.join(''.join(p) for p in v.phonemize(' '.join(plain))).split(' ')
    except Exception:
        toks = []
    if len(toks) != len(words):  # could not line the words up: read word by word
        toks = []
        for w in plain:
            try:
                toks.append(' '.join(''.join(p) for p in v.phonemize(w)).strip())
            except Exception:
                toks.append('')
    out = []
    for w, t in zip(words, toks):
        if w.isdigit():
            out.append(number_ipa(int(w)))
        elif w in SAY:
            out.append(SAY[w])
        elif t:
            out.append(t)
    return ' '.join(out)


def text_to_sentences(v, text):
    """The text as sentences of phonemes (stressed IPA), with ',' and '.' kept for the pauses."""
    text = re.sub(r'[֑-ׇ]', '', text)  # nikud and cantillation marks
    text = text.replace('״', '').replace('׳', '').replace('"', ' ').replace('–', ',').replace('—', ',')
    sentences, clauses, words = [], [], []

    def end_clause():
        if words:
            c = clause_ipa(v, words)
            if c:
                clauses.append(c)
            words.clear()

    for tok in re.findall(r'\d+|[א-ת]+|[A-Za-z]+|[.,!?;:]', text):
        if tok in '.!?':
            end_clause()
            if clauses:
                sentences.append(', '.join(clauses) + tok)
            clauses.clear()
        elif tok in ',;:':
            end_clause()
        elif len(tok) == 1 and tok in LETTER_NAME:
            words.extend(LETTER_NAME[tok].split())
        else:
            words.append(tok)
    end_clause()
    if clauses:
        sentences.append(', '.join(clauses) + '.')
    return sentences


def speak(text, rate=1.0):
    import io, wave
    import numpy as np
    v = load_voice()
    cfg = None
    try:
        from piper import SynthesisConfig
        cfg = SynthesisConfig(length_scale=max(0.6, min(1.6, 1.0 / max(0.5, min(2.0, rate)))))
    except Exception:
        pass
    sr = v.config.sample_rate
    pause = np.zeros(int(sr * 0.22), dtype=np.float32)
    chunks = []
    for sent in text_to_sentences(v, text):
        ids = v.phonemes_to_ids(list(sent))
        a = v.phoneme_ids_to_audio(ids, cfg)
        if isinstance(a, tuple):
            a = a[0]
        a = np.asarray(a, dtype=np.float32).reshape(-1)
        m = float(np.max(np.abs(a))) if a.size else 0.0
        if m > 1e-8:
            a = a / m * 0.9
        chunks += [a, pause]
    audio = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)
    pcm = (np.clip(audio, -1, 1) * 32767).astype('<i2').tobytes()
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wf:
        wf.setnchannels(1); wf.setsampwidth(2); wf.setframerate(sr); wf.writeframes(pcm)
    return buf.getvalue()


cache = {'at': 0, 'list': [], 'routes': {}, 'groups': [], 'cable': set(), 'ports': None}
USB_SYS = os.environ.get('MEZUZAH_USB_SYS', '/sys/bus/usb/devices')
MARK = '@@dev@@'  # put before every device line, so the line is found even after a driver's stray bytes
IPV4 = r'\d{1,3}(?:\.\d{1,3}){3}'


def has_sane():
    return shutil.which('scanimage') is not None


def same_id(dev):
    # sane-airscan numbers its scanners (airscan:e0:Name, airscan:e1:Name) in the order it happens to find them;
    # the number is not needed to open the scanner, so the same scanner is known by its name alone
    return re.sub(r'^airscan:([a-z])[0-9a-f]+:', r'airscan:\1:', dev)


def by_cable(dev, name, kind):
    """Is this way to the scanner the USB cable (and not the network)?"""
    if dev.startswith('hpaio:'):
        return dev.startswith('hpaio:/usb/')
    if dev.startswith('escl:'):  # the cable (ipp-usb) answers on this computer itself
        return bool(re.match(r'escl:https?://(localhost|127\.|\[::1\])', dev))
    if dev.startswith('airscan:'):
        return bool(re.search(r'ip=(127\.|::1)', kind)) if 'ip=' in kind else name.endswith('(USB)')
    rest = dev.split(':', 1)[-1]
    return not (re.search(IPV4, rest) or re.search(r'(^|[:/;])net', rest))


def model_of(name):
    m = re.sub(r'\[[0-9A-Fa-f]{4,}\]|\(USB\)', ' ', name)
    m = re.sub(r'^\s*(HP|Hewlett[- ]Packard)\s+', '', m, flags=re.I)
    return re.sub(r'[\s_]+', ' ', m).strip().lower()


def usb_ports():
    """What is plugged into this computer's USB ports right now. A change since the scanners were listed means that a
    cable was plugged in or pulled out, so the list has to be made again."""
    out = []
    for f in sorted(glob.glob(os.path.join(USB_SYS, '*', 'devnum'))):
        d = os.path.dirname(f)
        try:
            out.append((os.path.basename(d),) + tuple(open(os.path.join(d, n)).read().strip() for n in ('devnum', 'idVendor', 'idProduct')))
        except Exception:
            pass
    return out


def list_scanners(fresh=False):
    ports = usb_ports()
    if not fresh and cache['list'] and time.time() - cache['at'] < 60 and ports == cache['ports']:
        return cache['list']
    if not has_sane():
        return []
    try:
        # some drivers print other bytes before the list: read it as bytes and keep only the device lines
        raw = subprocess.run(['scanimage', '-f', MARK + '%d|%v %m|%t%n', '-L'], capture_output=True, timeout=45).stdout
        out = raw.decode('utf8', 'replace')
    except Exception:
        out = ''
    found = []
    for line in out.splitlines():
        m = re.search(re.escape(MARK) + r'([^|\x00-\x1f]+)\|([^|\x00-\x1f]*)\|([^\x00-\x1f]*)$', line)
        if not m:
            continue
        dev, kind = m.group(1).strip(), m.group(3).strip()
        name = re.sub(r'^(eSCL|WSD)\s+', '', m.group(2).strip()) or dev
        found.append({'id': dev, 'name': name, 'kind': kind, 'usb': by_cable(dev, name, kind)})
    # the same scanner shows up a few times (airscan, escl, hpaio – and again for the USB cable): one group per
    # scanner (same network address, same [serial] tag, or the same model on the cable)
    def keys(d):
        k = marks_of(d['id'] + ' ' + d['name'] + ' ' + d['kind'])
        if d['usb']:
            k.add('usb ' + model_of(d['name']))
        return k or {d['id']}
    groups = []  # [set of keys, [devices]]
    for d in found:
        k = keys(d)
        hit = [g for g in groups if g[0] & k]
        merged = [k, [d]]
        for g in hit:
            merged[0] |= g[0]; merged[1] = g[1] + merged[1]; groups.remove(g)
        groups.append(merged)
    # HP's own driver knows a Wi-Fi scanner by its model alone (no [serial] tag). When the one other scanner of that
    # model is on the cable and has no Wi-Fi way yet, it is the same scanner
    models = lambda g, usb: {model_of(d['name']) for d in g[1] if d['usb'] == usb}
    for g in [g for g in groups if all(d['id'].startswith('hpaio:/net/') for d in g[1])]:
        same = [o for o in groups if o is not g and models(o, True) & models(g, False) and not models(o, False)]
        if len(same) == 1:
            same[0][0] |= g[0]; same[0][1] += g[1]; groups.remove(g)
    rank = lambda d: 0 if d['id'].startswith('airscan:') else 1 if d['id'].startswith('hpaio:') else 2
    lst, routes = [], {}
    for g in groups:
        usb = sorted([d for d in g[1] if d['usb']], key=rank)
        net = sorted([d for d in g[1] if not d['usb']], key=rank)
        # the cable first; the network (Wi-Fi) is kept as the way to fall back on
        way = [d['id'] for d in (usb[:1] + net[:1])]
        best = (usb or net)[0]
        name = best['name'] + (' (USB)' if usb and '(USB)' not in best['name'] else '')
        lst.append({'id': best['id'], 'name': name, 'via': 'usb' if usb else 'wifi'})
        for d in g[1]:
            routes[same_id(d['id'])] = way
        g.append(way)
    cable = {d['id'] for d in found if d['usb']}
    cache.update(at=time.time(), list=lst, routes=routes, groups=groups, cable=cable, ports=ports)
    return lst


def marks_of(txt):
    """What tells one scanner from another in its names: its network address and its [serial] tag."""
    return {ip for ip in re.findall(IPV4, txt) if not ip.startswith('127.')} | {t.upper() for t in re.findall(r'\[[0-9A-Fa-f]{4,}\]', txt)}


def routes_of(device):
    """The ways to reach this scanner, the best first (the USB cable, then Wi-Fi); None when it is not known."""
    if not device:  # no scanner chosen: the first one found, or whatever SANE picks
        return cache['routes'].get(same_id(cache['list'][0]['id'])) if cache['list'] else ['']
    way = cache['routes'].get(same_id(device))
    if way is None:
        # the app still holds the name of a way that is gone (the cable was pulled out since it listed the scanners,
        # or the other way round): the same scanner, the way it can be reached now
        k = marks_of(device)
        way = next((g[2] for g in cache['groups'] if g[0] & k), None)
    return way


def way_now(device):
    """The ways to reach this scanner for a scan that starts now, the best first; None when it is not known."""
    way = routes_of(device)
    if way and way[0] in cache['cable'] and cache['at'] and usb_ports() == cache['ports']:
        # on the cable, and nothing was plugged in or pulled out since the scanners were listed: the list is still
        # right, so there is no need to look for scanners again before the scan (that takes about 15 seconds)
        return way
    # Wi-Fi, or a cable was touched: look again (while nothing changes – at most once a minute)
    before = cache['at']
    list_scanners()
    way = routes_of(device)
    if way is None and cache['at'] == before:  # the list was not made anew just now
        list_scanners(True)
        way = routes_of(device)
    return way


_glass = {}


def glass_of(device):
    # the size of the scanner glass in mm (asked once): scanimage -A prints "-x 0..215.9mm" and "-y 0..297mm"
    if device not in _glass:
        size = (215.9, 297.0)
        try:
            out = subprocess.run(['scanimage'] + (['-d', device] if device else []) + ['-A'], capture_output=True, timeout=30).stdout.decode('utf8', 'replace')
            x = re.search(r'-x\s+[\d.]+\.\.([\d.]+)mm', out)
            y = re.search(r'-y\s+[\d.]+\.\.([\d.]+)mm', out)
            if x and y:
                size = (float(x.group(1)), float(y.group(1)))
        except Exception:
            pass
        _glass[device] = size
    return _glass[device]


def scan(device, dpi, region=None):
    # region: the part of the glass to scan, as parts of its width / height (x0, y0, x1, y1 in 0..1), or None for all of it
    base = ['scanimage', '--format=png', f'--resolution={dpi}']
    if region:
        gw, gh = glass_of(device)
        x0, y0, x1, y1 = region
        base += ['-l', f'{x0 * gw:.1f}', '-t', f'{y0 * gh:.1f}', '-x', f'{(x1 - x0) * gw:.1f}', '-y', f'{(y1 - y0) * gh:.1f}']
    if device:
        base[1:1] = ['-d', device]
    tries = [base + ['--mode', 'Gray', '--source', 'Flatbed'], base + ['--mode', 'Gray'], base]
    err = ''
    for args in tries:
        p = subprocess.run(args, capture_output=True, timeout=300)
        if p.returncode == 0 and p.stdout[:4] == b'\x89PNG':
            return p.stdout
        err = (p.stderr or b'').decode('utf8', 'replace').strip().splitlines()[-1:] or ['scan failed']
        err = err[0]
        if 'Invalid argument' not in err and 'unrecognized option' not in err:
            break
    raise RuntimeError(err)


def scan_any(way, dpi, region=None):
    """Scan through the first way that works: the USB cable, and when it fails – Wi-Fi."""
    err = None
    for i, dev in enumerate(way):
        t0 = time.time()
        try:
            png = scan(dev, dpi, region)
        except RuntimeError as e:
            err = e
            cache['at'] = 0  # something changed: look for the scanners again before the next scan
            more = ' – trying the next way' if i + 1 < len(way) else ''
            sys.stderr.write('%s scan failed through %s (%s)%s\n' % (time.strftime('%H:%M:%S'), dev or 'the default scanner', e, more))
            continue
        sys.stderr.write('%s scanned through %s in %.1f s\n' % (time.strftime('%H:%M:%S'), dev or 'the default scanner', time.time() - t0))
        return png
    raise err or RuntimeError('scan failed')


# ---------- how strong this computer is (for choosing the Qwen size) ----------
def hardware():
    ram = 0
    try:
        with open('/proc/meminfo') as f:
            for line in f:
                if line.startswith('MemTotal:'):
                    ram = int(line.split()[1]) * 1024
    except Exception:
        pass
    gpus = []
    if shutil.which('nvidia-smi'):
        try:
            out = subprocess.run(['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=8).stdout
            for line in out.strip().splitlines():
                name, mem = [x.strip() for x in line.rsplit(',', 1)]
                gpus.append({'name': name, 'vram': int(float(mem)) * 1024 * 1024})
        except Exception:
            pass
    if not gpus:  # AMD (and some others) say how much memory the graphics card has here
        import glob
        for f in glob.glob('/sys/class/drm/card*/device/mem_info_vram_total'):
            try:
                v = int(open(f).read().strip())
                if v > 512 * 1024 * 1024:
                    gpus.append({'name': 'AMD', 'vram': v})
            except Exception:
                pass
    return {'ram': ram, 'cpus': os.cpu_count() or 0, 'gpus': gpus}


class Handler(BaseHTTPRequestHandler):
    server_version = 'mezuzah-scan-helper/' + VERSION

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (time.strftime('%H:%M:%S'), fmt % args))

    def origin_ok(self):
        o = self.headers.get('Origin')
        return o is None or o in ALLOWED or bool(LOCAL.match(o))

    def head(self, code, ctype='application/json', length=None):
        self.send_response(code)
        o = self.headers.get('Origin')
        if o and (o in ALLOWED or LOCAL.match(o)):
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Type', ctype)
        self.send_header('Cache-Control', 'no-store')
        if length is not None:
            self.send_header('Content-Length', str(length))
        self.end_headers()

    def json(self, code, obj):
        b = json.dumps(obj).encode()
        self.head(code, length=len(b))
        self.wfile.write(b)

    def do_OPTIONS(self):
        if not self.origin_ok():
            return self.json(403, {'ok': False, 'error': 'not allowed'})
        self.head(204, length=0)

    def do_GET(self):
        if not self.origin_ok():
            return self.json(403, {'ok': False, 'error': 'not allowed'})
        u = urlparse(self.path)
        if u.path == '/status':
            return self.json(200, {'ok': True, 'app': 'mezuzah-scan-helper', 'version': VERSION, 'sane': has_sane(), 'busy': scan_lock.locked(), 'voice': voice_ready(), 'region': True})
        if u.path == '/hw':
            return self.json(200, {'ok': True, **hardware()})
        if u.path == '/scanners':
            return self.json(200, {'ok': True, 'sane': has_sane(), 'list': list_scanners('fresh' in parse_qs(u.query))})
        self.json(404, {'ok': False, 'error': 'not found'})

    def do_POST(self):
        if not self.origin_ok():
            return self.json(403, {'ok': False, 'error': 'not allowed'})
        path = urlparse(self.path).path
        if path == '/speak':
            try:
                n = min(int(self.headers.get('Content-Length') or 0), 20000)
                body = json.loads(self.rfile.read(n) or b'{}')
                text = str(body.get('text') or '').strip()[:2000]
                rate = float(body.get('rate') or 1.0)
            except Exception:
                return self.json(400, {'ok': False, 'error': 'bad request'})
            if not text:
                return self.json(400, {'ok': False, 'error': 'no text'})
            if not voice_ready():
                return self.json(503, {'ok': False, 'error': 'The Hebrew voice is not installed – run the installer again'})
            with speak_lock:
                try:
                    wav = speak(text, rate)
                except Exception as e:
                    return self.json(500, {'ok': False, 'error': str(e)})
            self.head(200, 'audio/wav', len(wav))
            self.wfile.write(wav)
            return
        if path != '/scan':
            return self.json(404, {'ok': False, 'error': 'not found'})
        try:
            n = min(int(self.headers.get('Content-Length') or 0), 10000)
            body = json.loads(self.rfile.read(n) or b'{}')
        except Exception:
            return self.json(400, {'ok': False, 'error': 'bad request'})
        dpi = int(body.get('dpi') or 600)
        dpi = dpi if dpi in DPIS else 600
        device = str(body.get('device') or '')
        region = None
        try:
            r = body.get('region')
            if r:
                v = [min(1.0, max(0.0, float(r[k]))) for k in ('x0', 'y0', 'x1', 'y1')]
                if v[2] - v[0] > 0.03 and v[3] - v[1] > 0.03:
                    region = v
        except Exception:
            region = None
        way = way_now(device)
        if way is None:
            return self.json(400, {'ok': False, 'error': 'Unknown scanner – look for scanners again'})
        if not scan_lock.acquire(blocking=False):
            return self.json(409, {'ok': False, 'error': 'The scanner is busy'})
        try:
            png = scan_any(way, dpi, region)
        except Exception as e:
            return self.json(500, {'ok': False, 'error': str(e)})
        finally:
            scan_lock.release()
        self.head(200, 'image/png', len(png))
        self.wfile.write(png)


if __name__ == '__main__':
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'Mezuzah PC helper on http://127.0.0.1:{PORT} (SANE: {"yes" if has_sane() else "no – install sane-utils"}, Hebrew voice: {"yes" if voice_ready() else "no"})', flush=True)
    if voice_ready():  # load the voice now, so the first sentence is not slow
        threading.Thread(target=lambda: (load_voice(), None), daemon=True).start()
    srv.serve_forever()
