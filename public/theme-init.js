// Applica il tema scuro prima del primo rendering (file esterno: la CSP non ammette script inline).
try {
  var t = localStorage.getItem('agendly.theme') || 'system';
  if (t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark');
} catch (e) {}
