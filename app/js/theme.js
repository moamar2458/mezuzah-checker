// The look chosen in Settings (before the page is drawn, so it does not flash).
// theme: dark / light mode of the klaf look (no choice = like the device).
// look: 'dark' (dark with gold, also when nothing was chosen), 'light' (light and clean) or 'klaf' (the klaf look).
try {
  const t = localStorage.getItem('theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  const l = localStorage.getItem('look'); if (l !== 'klaf') document.documentElement.dataset.look = l === 'light' ? 'light' : 'dark';
} catch (e) { document.documentElement.dataset.look = 'dark'; /* private mode */ }
