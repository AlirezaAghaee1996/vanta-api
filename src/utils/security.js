import HandleERROR from "../handleError.js";

const PROTOTYPE_POLLUTION_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

// Detects nested quantifiers like (a+)+, (a*)*, (a+){2,}, (.+)+
const UNSAFE_REGEX_PATTERN =
  /\((?:[^()\\]|\\.)*[+*?]\s*\)[+*?]|\((?:[^()\\]|\\.)*\{\d+,\d*\}\s*\)[+*?{]/;

export function isPrototypePollutionKey(key) {
  return PROTOTYPE_POLLUTION_KEYS.has(String(key));
}

export function isForbiddenField(field, forbiddenFields = []) {
  if (!field || !Array.isArray(forbiddenFields) || !forbiddenFields.length) {
    return false;
  }

  const normalizedField = String(field).trim();
  const segments = normalizedField.split(".");

  return forbiddenFields.some((forbidden) => {
    const cleanForbidden = String(forbidden).trim();
    if (!cleanForbidden) return false;
    return (
      normalizedField === cleanForbidden ||
      normalizedField.startsWith(`${cleanForbidden}.`) ||
      segments.includes(cleanForbidden)
    );
  });
}

export function isPopulateAllowed(path, allowedPopulate = []) {
  if (!Array.isArray(allowedPopulate) || !allowedPopulate.length) {
    return false;
  }

  return (
    allowedPopulate.includes("*") ||
    allowedPopulate.includes(path) ||
    allowedPopulate.includes(String(path).split(".")[0])
  );
}

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateSafeRegex(pattern, maxLength = 100) {
  const str = String(pattern);

  if (str.length > maxLength) {
    throw new HandleERROR(
      `Regex pattern exceeds maximum allowed length of ${maxLength}`,
      400,
    );
  }

  if (UNSAFE_REGEX_PATTERN.test(str)) {
    throw new HandleERROR("Unsafe regex pattern is not allowed", 400);
  }

  try {
    new RegExp(str);
  } catch {
    throw new HandleERROR("Invalid regex pattern", 400);
  }

  return str;
}
