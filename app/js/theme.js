// Dark / light mode chosen in Settings (before the page is drawn, so it does not flash). No choice = like the device.
try { const t = localStorage.getItem('theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch (e) { /* private mode */ }
