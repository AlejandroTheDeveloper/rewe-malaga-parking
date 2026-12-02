import fs from "node:fs";

const CANDIDATE_CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
];

/**
 * Resolves a local Chrome/Chromium executable for playwright-core
 * without triggering Playwright browser downloads.
 */
export function resolveChromeExecutablePath(explicitPath?: string): string {
  const envPath = explicitPath?.trim() || process.env.CHROME_PATH?.trim();
  if (envPath) {
    if (fs.existsSync(envPath)) {
      return envPath;
    }
    throw new Error(`Configured CHROME_PATH does not exist: ${envPath}`);
  }

  for (const candidate of CANDIDATE_CHROME_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find Chrome/Chromium binary. Checked: ${CANDIDATE_CHROME_PATHS.join(", ")}. Set CHROME_PATH env var.`
  );
}
