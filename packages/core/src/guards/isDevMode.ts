export function isDevMode(): boolean {
  try {
    // Keep this as a direct static expression so bundlers (Vite/Webpack/esbuild)
    // can replace `process.env.NODE_ENV` and dead-code-eliminate dev checks.
    // A bare `process` reference in a browser throws ReferenceError, caught below.
    return process.env.NODE_ENV !== "production";
  } catch {
    return false;
  }
}
