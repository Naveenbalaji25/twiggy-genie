/**
 * Tiny zero-dependency `.env.local` / `.env` loader for CLI scripts.
 * Existing shell environment variables always take precedence.
 * Never prints secret values.
 */
import fs from "node:fs";
import path from "node:path";

export function loadLocalEnvFiles(): void {
  const candidates = [".env.local", ".env"];
  for (const filename of candidates) {
    const filePath = path.resolve(process.cwd(), filename);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }
      const eqIndex = line.indexOf("=");
      if (eqIndex <= 0) {
        continue;
      }
      const key = line.slice(0, eqIndex).trim();
      if (process.env[key] !== undefined) {
        continue;
      }
      let value = line.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}
