export function applyTheme(appearance) {
  const root = document.documentElement;
  if (appearance === 'dark' || appearance === 'light') root.dataset.theme = appearance;
  else delete root.dataset.theme;
}
