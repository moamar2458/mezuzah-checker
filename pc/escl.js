// Wi-Fi scanners (eSCL / "AirScan" / Mopria – e.g. HP OfficeJet 5200) without any extra program.
// A browser cannot talk to the scanner itself (the scanner does not allow web pages), so the PC program does:
//   1. finds scanners on the network (mDNS: _uscan._tcp / _uscans._tcp), or uses an address the sofer typed
//   2. asks for one page (flatbed, grey, the chosen dpi, JPEG) and hands the picture to the app.
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';

// ---------- a tiny mDNS question ----------
function dnsName(name) {
  const parts = name.split('.').filter(Boolean);
  const bufs = parts.map((p) => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}
function query(names) {
  const head = Buffer.alloc(12); head.writeUInt16BE(names.length, 4);
  const qs = names.map((n) => Buffer.concat([dnsName(n), Buffer.from([0, 12, 0, 1])])); // PTR, IN
  return Buffer.concat([head, ...qs]);
}
function readName(buf, off) {
  const labels = []; let jumped = false, end = off, guard = 0;
  while (guard++ < 64) {
    const len = buf[off];
    if (len === undefined) break;
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len)); off += len + 1;
  }
  return { name: labels.join('.'), end };
}
function parse(buf) {
  const rr = [];
  const qd = buf.readUInt16BE(4), n = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) off = readName(buf, off).end + 4;
  for (let i = 0; i < n && off < buf.length; i++) {
    const { name, end } = readName(buf, off); off = end;
    const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 8); off += 10;
    const d = off; off += len;
    if (type === 12) rr.push({ name, type: 'PTR', ptr: readName(buf, d).name });
    else if (type === 33) rr.push({ name, type: 'SRV', port: buf.readUInt16BE(d + 4), target: readName(buf, d + 6).name });
    else if (type === 16) { const txt = {}; let p = d; while (p < d + len) { const l = buf[p]; const s = buf.toString('utf8', p + 1, p + 1 + l); const k = s.indexOf('='); if (k > 0) txt[s.slice(0, k).toLowerCase()] = s.slice(k + 1); p += l + 1; } rr.push({ name, type: 'TXT', txt }); }
    else if (type === 1 && len === 4) rr.push({ name, type: 'A', ip: [...buf.subarray(d, d + 4)].join('.') });
  }
  return rr;
}

/** Scanners on the network: [{ id: 'escl:<url>', name, url }] */
export function discover(ms = 3000) {
  return new Promise((resolve) => {
    const all = [];
    let sock;
    try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch { resolve([]); return; }
    const finish = () => {
      try { sock.close(); } catch { /* closed */ }
      const by = (t) => all.filter((r) => r.type === t);
      const out = new Map();
      for (const p of by('PTR').filter((r) => /_uscans?\._tcp\.local$/i.test(r.name))) {
        const inst = p.ptr, secure = /_uscans\./i.test(p.name);
        const srv = by('SRV').find((r) => r.name === inst);
        if (!srv) continue;
        const a = by('A').find((r) => r.name === srv.target);
        const txt = (by('TXT').find((r) => r.name === inst) || {}).txt || {};
        if (!a) continue;
        const rs = (txt.rs || 'eSCL').replace(/^\/+|\/+$/g, '');
        const url = `${secure ? 'https' : 'http'}://${a.ip}:${srv.port}/${rs}`;
        const name = (txt.ty || inst.split('._')[0] || a.ip).trim();
        // keep the plain http address when the scanner offers both
        const old = out.get(a.ip);
        if (!old || (old.url.startsWith('https') && !secure)) out.set(a.ip, { id: `escl:${url}`, name: `${name} (Wi-Fi, ${a.ip})`, url });
      }
      resolve([...out.values()]);
    };
    sock.on('message', (m) => { try { all.push(...parse(m)); } catch { /* not for us */ } });
    sock.on('error', () => finish());
    sock.bind(0, () => {
      const q = query(['_uscan._tcp.local', '_uscans._tcp.local']);
      sock.send(q, 5353, '224.0.0.251');
      setTimeout(() => { try { sock.send(q, 5353, '224.0.0.251'); } catch { /* closed */ } }, 700);
      setTimeout(finish, ms);
    });
  });
}

// ---------- talking to the scanner ----------
function request(url, { method = 'GET', body = null, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, timeout, rejectUnauthorized: false, headers: body ? { 'Content-Type': 'text/xml', 'Content-Length': Buffer.byteLength(body) } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('The scanner took too long'), { killed: true })));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Is there an eSCL scanner at this address (IP or URL)? Returns { id, name, url } or null. */
export async function probe(addr) {
  const a = String(addr || '').trim().replace(/\/+$/, '');
  if (!a) return null;
  const bases = /^https?:\/\//i.test(a) ? [a.match(/\/escl$/i) ? a : `${a}/eSCL`] : [`http://${a}:8080/eSCL`, `http://${a}/eSCL`, `https://${a}/eSCL`, `https://${a}:443/eSCL`];
  for (const url of bases) {
    try {
      const r = await request(`${url}/ScannerCapabilities`, { timeout: 5000 });
      if (r.status === 200 && /ScannerCapabilities/i.test(r.body.toString('utf8', 0, 4000))) {
        const xml = r.body.toString('utf8');
        const model = (xml.match(/<pwg:MakeAndModel>([^<]+)</i) || [])[1] || 'Scanner';
        return { id: `escl:${url}`, name: `${model.trim()} (Wi-Fi, ${new URL(url).hostname})`, url };
      }
    } catch { /* try the next */ }
  }
  return null;
}

// r: the part of the glass to scan, in 1/300 inch: { x, y, w, h }
const settings = (dpi, gray, r) => `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.0</pwg:Version>
  <pwg:ScanRegions><pwg:ScanRegion><pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>
    <pwg:XOffset>${r.x}</pwg:XOffset><pwg:YOffset>${r.y}</pwg:YOffset><pwg:Width>${r.w}</pwg:Width><pwg:Height>${r.h}</pwg:Height></pwg:ScanRegion></pwg:ScanRegions>
  <pwg:InputSource>Platen</pwg:InputSource>
  <scan:ColorMode>${gray ? 'Grayscale8' : 'RGB24'}</scan:ColorMode>
  <scan:XResolution>${dpi}</scan:XResolution><scan:YResolution>${dpi}</scan:YResolution>
  <pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat><scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>
</scan:ScanSettings>`;

/** What the flatbed of this scanner offers: its resolutions, and the size of the glass (in 1/300 inch). */
async function flatbed(url) {
  const out = { res: [], w: 2550, h: 3508 };
  try {
    const xml = (await request(`${url}/ScannerCapabilities`, { timeout: 8000 })).body.toString('utf8');
    const platen = (xml.split(/<scan:Platen>/i)[1] || xml).split(/<\/scan:Platen>/i)[0];
    out.res = [...new Set([...platen.matchAll(/<scan:XResolution>(\d+)</gi)].map((m) => Number(m[1])))].sort((a, b) => a - b);
    const mw = Number((platen.match(/<scan:MaxWidth>(\d+)</i) || [])[1]), mh = Number((platen.match(/<scan:MaxHeight>(\d+)</i) || [])[1]);
    if (mw > 500 && mh > 500) { out.w = mw; out.h = mh; }
  } catch { /* the usual values */ }
  return out;
}

/**
 * Scan from the flatbed. region: the part of the glass to scan, as parts of its width / height
 * ({ x0, y0, x1, y1 } in 0..1) – or nothing for the whole glass. Returns { data (JPEG), type, dpi }.
 */
export async function scan(url, dpi = 600, region = null) {
  const bed = await flatbed(url), offered = bed.res;
  // the nearest resolution the scanner has (a quick look asks for a low one; 1200 is not asked from a 600 dpi scanner)
  if (offered.length && !offered.includes(dpi)) dpi = offered.filter((r) => r <= dpi).pop() || offered[0];
  let area = { x: 0, y: 0, w: bed.w, h: bed.h };
  if (region) {
    const c = (v) => Math.min(1, Math.max(0, Number(v) || 0));
    const x = Math.round(c(region.x0) * bed.w), y = Math.round(c(region.y0) * bed.h);
    const w = Math.max(150, Math.round((c(region.x1) - c(region.x0)) * bed.w)), h = Math.max(150, Math.round((c(region.y1) - c(region.y0)) * bed.h));
    area = { x: Math.min(x, bed.w - 150), y: Math.min(y, bed.h - 150), w: Math.min(w, bed.w - x), h: Math.min(h, bed.h - y) };
  }
  let job = null;
  for (const gray of [false, true]) {
    // colour first: the yellow of the klaf helps the app find its edge
    const r = await request(`${url}/ScanJobs`, { method: 'POST', body: settings(dpi, gray, area), timeout: 30000 });
    if (r.status === 201 && r.headers.location) { job = r.headers.location; break; }
    if (r.status === 503) throw new Error('The scanner is busy – try again in a moment');
  }
  if (!job) throw new Error('The scanner did not accept the scan');
  // the scanner may answer with its own network name (HPxxxx.local), which this PC cannot always find:
  // the job is always asked for at the address the scanner was found at
  const jp = /^https?:/i.test(job) ? new URL(job).pathname : job;
  const jobUrl = new URL(jp, url).href;
  // the page is ready when the scanner has scanned it (a 600 dpi page can take a minute)
  for (let i = 0; i < 90; i++) {
    const r = await request(`${jobUrl.replace(/\/+$/, '')}/NextDocument`, { timeout: 240000 });
    if (r.status === 200 && r.body.length > 1000) return { data: r.body, type: r.headers['content-type'] || 'image/jpeg', dpi };
    if (r.status !== 503 && r.status !== 202) throw new Error(`The scanner answered ${r.status}`);
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('The scanner took too long');
}
