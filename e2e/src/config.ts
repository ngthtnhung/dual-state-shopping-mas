import fs from "node:fs";
import path from "node:path";

export interface E2EConfig {
  baseUrl: string;
  apiUrl: string;
  screenshotsDir: string;
}

export function normalizeUrl(rawUrl: string | undefined, fallback: string): string {
  const candidate = (rawUrl ?? "").trim() || fallback;
  return candidate.replace(/\/+$/, "");
}

export function resolveE2ERoot(): string {
  let current = __dirname;
  for (let i = 0; i < 6; i += 1) {
    if (fs.existsSync(path.join(current, "package.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(__dirname, "..");
}

export function getE2EConfig(): E2EConfig {
  const rootDir = resolveE2ERoot();
  return {
    baseUrl: normalizeUrl(process.env.E2E_BASE_URL, "http://127.0.0.1:5173"),
    apiUrl: normalizeUrl(process.env.E2E_API_URL, "http://127.0.0.1:8000"),
    screenshotsDir: path.join(rootDir, "screenshots"),
  };
}

export const E2E_CONFIG: E2EConfig = getE2EConfig();

export function resolveChromiumExecutablePath(): string | undefined {
  const configured = process.env.E2E_CHROMIUM_PATH?.trim();
  if (configured && !fs.existsSync(configured)) {
    throw new Error(`E2E_CHROMIUM_PATH does not exist: ${configured}`);
  }
  return configured || undefined;
}
