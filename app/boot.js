try {
  const appearance = JSON.parse(localStorage.getItem('echo:settings') || '{}').appearance;
  if (appearance === 'dark' || appearance === 'light') document.documentElement.dataset.theme = appearance;
} catch {  }
