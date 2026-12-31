export function isStrictObjectId(id, ObjectId) {
  return (
    typeof id === "string" &&
    Boolean(ObjectId) &&
    ObjectId.isValid(id) &&
    new ObjectId(id).toString() === id
  );
}

export function getSchemaFieldType(schema, fieldPath = "") {
  if (!schema || !fieldPath) return null;

  const schemaPath =
    typeof schema.path === "function" ? schema.path(fieldPath) : schema.paths?.[fieldPath];

  if (!schemaPath) return null;

  if (schemaPath.instance === "Array") {
    const casterInstance = schemaPath.caster?.instance;
    if (casterInstance) return casterInstance;

    const firstType = Array.isArray(schemaPath.options?.type)
      ? schemaPath.options.type[0]
      : null;

    if (firstType?.type?.name) return firstType.type.name;
    if (typeof firstType === "function" && firstType.name) return firstType.name;
    return "Array";
  }

  return schemaPath.instance || null;
}

export function shouldConvertToObjectIdFallback(key = "") {
  const cleanKey = String(key).replace(/^\$/, "").toLowerCase();

  return (
    cleanKey === "_id" ||
    cleanKey === "id" ||
    cleanKey.endsWith("id") ||
    cleanKey.endsWith("ids")
  );
}

export function castScalarValue(val, { fieldPath = "", key = "", schema = null, ObjectId = null } = {}) {
  if (val === null || val === undefined) return val;

  if (
    (ObjectId && val instanceof ObjectId) ||
    val instanceof Date ||
    val instanceof RegExp
  ) {
    return val;
  }

  // Operator-specific types take precedence over the target field's schema type
  if (key === "$size") {
    if (typeof val === "string" && /^[0-9]+$/.test(val)) {
      return Number(val);
    }
    return val;
  }

  if (key === "$exists") {
    if (val === "true" || val === true) return true;
    if (val === "false" || val === false) return false;
    return val;
  }

  const schemaType = getSchemaFieldType(schema, fieldPath);

  if (val === "null") return null;

  if (schemaType === "String") {
    return String(val);
  }

  if (schemaType === "Boolean") {
    if (val === "true" || val === true) return true;
    if (val === "false" || val === false) return false;
    return val;
  }

  if (schemaType === "ObjectId" || schemaType === "ObjectID") {
    if (typeof val === "string" && isStrictObjectId(val, ObjectId)) {
      return new ObjectId(val);
    }
    return val;
  }

  if (schemaType === "Date") {
    if (typeof val === "string" || typeof val === "number") {
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    return val;
  }

  if (schemaType === "Number") {
    if (typeof val === "string" && /^-?[0-9]+(\.[0-9]+)?$/.test(val)) {
      return Number(val);
    }
    return val;
  }

  // Fallback when schema type is unknown (e.g. dynamic or nested path)
  if (val === "true") return true;
  if (val === "false") return false;

  if (typeof val === "string") {
    const effectiveKey = fieldPath || key;
    if (
      isStrictObjectId(val, ObjectId) &&
      shouldConvertToObjectIdFallback(effectiveKey.split(".").pop())
    ) {
      return new ObjectId(val);
    }

    if (/^-?[0-9]+(\.[0-9]+)?$/.test(val)) {
      const unsigned = val.startsWith("-") ? val.slice(1) : val;
      const isLeadingZeroCode =
        unsigned.length > 1 && unsigned.startsWith("0") && !unsigned.includes(".");
      const isTooLongInteger = !unsigned.includes(".") && unsigned.length > 15;

      if (!isLeadingZeroCode && !isTooLongInteger) {
        return Number(val);
      }
    }
  }

  return val;
}
