// Every picture in the app (photos, klaf views, letters): the mouse wheel zooms in and out around the mouse,
// and when it is zoomed in, dragging moves it. The page layout does not change – the picture is enlarged inside its
// own place (a CSS transform, cut to its box). Wheel back out (or double-click) to see it all again.
// Pictures that use a plain drag themselves (marking places, moving corners) are moved with the right mouse button.
// Small thumbnails are left alone, so the wheel still scrolls the page over lists of them.
const MAX = 12, MIN_SIDE = 100;
const SKIP = '#video, #camFrame, #work, #spotCanvas, #reportCanvas, .parts-strip, .no-pz, [hidden]';
const state = new WeakMap(); // el → { s, x, y }

const pic = (t) => (t instanceof Element ? t.closest('canvas, img') : null);
function ok(el) {
  if (!el || el.closest(SKIP)) return false;
  return el.offsetWidth >= MIN_SIDE && el.offsetHeight >= MIN_SIDE;
}
function apply(el, st) {
  const W = el.offsetWidth, H = el.offsetHeight;
  st.s = Math.min(MAX, Math.max(1, st.s));
  st.x = Math.min(0, Math.max(W - W * st.s, st.x));
  st.y = Math.min(0, Math.max(H - H * st.s, st.y));
  if (st.s <= 1.001) { reset(el); return; }
  el.style.transformOrigin = '0 0';
  el.style.transform = `translate(${st.x}px, ${st.y}px) scale(${st.s})`;
  const s = st.s; // show only the picture's own box
  el.style.clipPath = `inset(${-st.y / s}px ${W - (W - st.x) / s}px ${H - (H - st.y) / s}px ${-st.x / s}px)`;
  el.style.touchAction = 'none';
  el.classList.add('pz-on');
}
export function reset(el) {
  state.delete(el);
  el.style.transform = el.style.clipPath = el.style.transformOrigin = el.style.touchAction = '';
  el.classList.remove('pz-on', 'pz-drag');
}

window.addEventListener('wheel', (e) => {
  const el = pic(e.target);
  if (!ok(el) || e.ctrlKey) return;
  e.preventDefault();
  const st = state.get(el) || { s: 1, x: 0, y: 0 };
  const r = el.getBoundingClientRect();
  const px = e.clientX - (r.left - st.x), py = e.clientY - (r.top - st.y); // the mouse, in the picture's own place
  const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  const s2 = Math.min(MAX, Math.max(1, st.s * Math.exp(-step * 0.002)));
  st.x = px - (px - st.x) * (s2 / st.s); st.y = py - (py - st.y) * (s2 / st.s); st.s = s2;
  state.set(el, st); apply(el, st);
}, { passive: false, capture: true });

let drag = null, swallowClick = false;
function start(e, el, now) {
  drag = { el, st: state.get(el), x: e.clientX, y: e.clientY, sx: state.get(el).x, sy: state.get(el).y, id: e.pointerId, moved: now };
  if (now) { el.classList.add('pz-drag'); e.stopPropagation(); e.preventDefault(); }
}
// right / middle button: always moves a zoomed picture (also pictures that use a plain drag themselves)
window.addEventListener('pointerdown', (e) => {
  const el = pic(e.target);
  if (!el || !state.get(el) || (e.button !== 1 && e.button !== 2)) return;
  start(e, el, true);
}, true);
// left button / finger: moves it, unless the picture itself uses this drag (it says so with preventDefault)
window.addEventListener('pointerdown', (e) => {
  const el = pic(e.target);
  if (drag || !el || !state.get(el) || e.button !== 0 || e.defaultPrevented) return;
  start(e, el, false);
});
window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved) { if (Math.hypot(dx, dy) < 5) return; drag.moved = true; drag.el.classList.add('pz-drag'); }
  drag.st.x = drag.sx + dx; drag.st.y = drag.sy + dy; apply(drag.el, drag.st);
  e.preventDefault();
});
const end = () => { if (!drag) return; if (drag.moved) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); } drag.el.classList.remove('pz-drag'); drag = null; };
window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
// a drag is not a click
window.addEventListener('click', (e) => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
window.addEventListener('contextmenu', (e) => { const el = pic(e.target); if (el && state.get(el)) e.preventDefault(); }, true);
// double-click a zoomed picture: back to the whole picture
window.addEventListener('dblclick', (e) => { const el = pic(e.target); if (el && state.get(el)) { reset(el); e.stopPropagation(); } }, true);
// a picture that is hidden or drawn at another size starts again unzoomed
window.addEventListener('resize', () => { for (const el of document.querySelectorAll('.pz-on')) reset(el); });
// a new picture in the same place (or its box closed): start unzoomed
new MutationObserver((list) => {
  for (const m of list) {
    const t = m.target;
    if (t.classList && t.classList.contains('pz-on') && m.attributeName !== 'hidden') reset(t);
    else if (m.attributeName === 'hidden' && t.hidden && t.querySelectorAll) for (const el of t.querySelectorAll('.pz-on')) reset(el);
  }
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['width', 'height', 'src', 'hidden'] });
