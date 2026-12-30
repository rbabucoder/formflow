// Entry for hosts that load the app with require() (e.g. Hostinger/LiteSpeed lsnode).
// dist/index.js is ESM with top-level await, which require() cannot load, so import it dynamically.
import('./dist/index.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
