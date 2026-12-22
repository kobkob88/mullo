export const ctx = {
  config: {},
  refresh: () => {},
  go: (hash) => { location.hash = hash; },
  toast: (message) => console.info(message),
};

export function setContext(values) {
  Object.assign(ctx, values);
}
