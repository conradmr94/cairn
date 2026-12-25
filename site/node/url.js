// node:url for a browser.
export const fileURLToPath = (url) => decodeURIComponent(new URL(url).pathname);
