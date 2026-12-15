// The look chosen in Settings (before the page is drawn, so it does not flash).
// theme: dark / light mode of the klaf look (no choice = like the device).
// look: 'dark' (dark with gold) or 'light' (light and clean); no choice = the klaf look.
try {
  const t = localStorage.getItem('theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  const l = localStorage.getItem('look'); if (l === 'dark' || l === 'light') document.documentElement.dataset.look = l;
} catch (e) { /* private mode */ }
