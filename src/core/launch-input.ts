/** Launch input parsing shared by the template, job and workflow domains. */
import { readFileSync, statSync } from "node:fs";

import { validationError } from "./errors.js";
import { registerSecretValues } from "./redact.js";

export function parseExtraVars(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // try standard JSON object or fail
  }
  throw validationError("--extra-vars is neither valid JSON nor valid YAML", [
    `Provide extra vars as a JSON object string, e.g. --extra-vars '{"env":"prod"}'`,
  ]);
}

export function readPasswordsFile(filePath: string): Record<string, unknown> {
  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    throw validationError(`credential passwords file "${filePath}" could not be read`);
  }

  if ((stats.mode & 0o077) !== 0) {
    throw validationError(
      `credential passwords file "${filePath}" is group- or world-readable; permissions must be 0600`,
    );
  }

  const content = readFileSync(filePath, "utf8");
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      registerSecretValues(parsed);
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fail
  }
  throw validationError(`credential passwords file "${filePath}" must contain a JSON object`);
}
