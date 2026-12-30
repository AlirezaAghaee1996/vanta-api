import { existsSync } from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { securityConfig as defaultConfig } from "./security-default-config.js";

export function mergeSecurityConfig(base = defaultConfig, override = {}) {
  if (!override || typeof override !== "object") {
    return base;
  }

  const mergedAccessLevels = { ...(base.accessLevels || {}) };

  if (override.accessLevels && typeof override.accessLevels === "object") {
    for (const [role, level] of Object.entries(override.accessLevels)) {
      mergedAccessLevels[role] = {
        ...(mergedAccessLevels[role] || {}),
        ...(level || {}),
      };
    }
  }

  return {
    ...base,
    ...override,
    accessLevels: mergedAccessLevels,
  };
}

let userConfig = {};

const userPath = path.resolve(process.cwd(), "security-config.js");

if (existsSync(userPath)) {
  try {
    const mod = await import(pathToFileURL(userPath).href);
    userConfig = mod?.securityConfig || mod?.default || {};
  } catch (err) {
    console.warn(
      `[vanta-api] Failed to load security-config.js: ${err.message}`,
    );
  }
}

export const securityConfig = mergeSecurityConfig(defaultConfig, userConfig);

export function configureSecurityConfig(customConfig = {}) {
  const merged = mergeSecurityConfig(securityConfig, customConfig);
  Object.assign(securityConfig, merged);
  return securityConfig;
}
