#!/usr/bin/env python3
# Mezuzah Checker – PC helper (Ubuntu): the scanner, and a clear Hebrew voice for the read-out.
# A web page cannot talk to a scanner, so this small program does it for the app, the same way the app talks to
# Ollama: it runs on this computer only (127.0.0.1), and only the checker site may use it.
# It uses SANE (the "scanimage" program), which knows Wi-Fi scanners (sane-airscan / HP) and USB scanners.
#   GET  /status            -> {"ok": true, "sane": true, ...}
#   GET  /scanners[?fresh=1] -> {"ok": true, "list": [{"id", "name"}]}
#   POST /scan {"device", "dpi"} -> the page as a PNG picture (grey)
#   POST /speak {"text", "rate"}  -> Hebrew speech as a WAV sound (Piper, the "noa" voice – offline, free, CC BY 4.0)
# Started with the computer by the installer (a systemd user service). Nothing goes to the internet.
import json, os, re, shutil, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

VERSION = '1.1'
PORT = int(os.environ.get('MEZUZAH_SCAN_PORT', '17345'))
ALLOWED = {'https://moamar2458.github.io'}
LOCAL = re.compile(r'^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$')
DPIS = [150, 200, 300, 400, 600, 1200]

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


def speak(text, rate=1.0):
    import io, wave
    v = load_voice()
    cfg = None
    try:
        from piper import SynthesisConfig
        cfg = SynthesisConfig(length_scale=max(0.6, min(1.6, 1.0 / max(0.5, min(2.0, rate)))))
    except Exception:
        pass
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wf:
        if cfg is not None:
            v.synthesize_wav(text, wf, syn_config=cfg)
        else:
            v.synthesize_wav(text, wf)
    return buf.getvalue()
cache = {'at': 0, 'list': []}


def has_sane():
    return shutil.which('scanimage') is not None


def list_scanners(fresh=False):
    if not fresh and cache['list'] and time.time() - cache['at'] < 60:
        return cache['list']
    if not has_sane():
        return []
    try:
        # some drivers print other bytes before the list: read it as bytes and keep only the device lines
        raw = subprocess.run(['scanimage', '-f', '%d|%v %m%n', '-L'], capture_output=True, timeout=45).stdout
        out = raw.decode('utf8', 'replace')
    except Exception:
        out = ''
    found = []
    for line in out.splitlines():
        m = re.search(r'([a-z][\w-]*:[^|\x00-\x1f]*)\|([^\x00-\x1f]*)$', line)
        if not m:
            continue
        dev, name = m.group(1).strip(), re.sub(r'^eSCL\s+', '', m.group(2).strip()) or m.group(1).strip()
        found.append({'id': dev, 'name': name})
    # the same Wi-Fi scanner shows up a few times (airscan, escl, hpaio): one group per scanner
    # (same address or same [serial] tag), and the best way to reach it from each group
    def keys(d):
        txt = d['id'] + ' ' + d['name']
        return set(re.findall(r'\d{1,3}(?:\.\d{1,3}){3}', txt)) | set(re.findall(r'\[[0-9A-Fa-f]{4,}\]', txt)) or {d['id']}
    groups = []  # [set of keys, [devices]]
    for d in found:
        k = keys(d)
        hit = [g for g in groups if g[0] & k]
        merged = [k, [d]]
        for g in hit:
            merged[0] |= g[0]; merged[1] += g[1]; groups.remove(g)
        groups.append(merged)
    rank = lambda d: 0 if d['id'].startswith('airscan:') else 1 if d['id'].startswith('hpaio:') else 2
    best = {i: sorted(g[1], key=rank)[0] for i, g in enumerate(groups)}
    lst = list(best.values())
    cache.update(at=time.time(), list=lst)
    return lst


def scan(device, dpi):
    base = ['scanimage', '--format=png', f'--resolution={dpi}']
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
            return self.json(200, {'ok': True, 'app': 'mezuzah-scan-helper', 'version': VERSION, 'sane': has_sane(), 'busy': scan_lock.locked(), 'voice': voice_ready()})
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
        known = list_scanners()
        if device and not any(d['id'] == device for d in known):
            known = list_scanners(True)
            if not any(d['id'] == device for d in known):
                return self.json(400, {'ok': False, 'error': 'Unknown scanner – look for scanners again'})
        if not scan_lock.acquire(blocking=False):
            return self.json(409, {'ok': False, 'error': 'The scanner is busy'})
        try:
            png = scan(device, dpi)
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
