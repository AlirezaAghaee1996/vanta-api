import pluralize from "pluralize";
import HandleERROR from "../handleError.js";
import { isForbiddenField, isPopulateAllowed } from "../utils/security.js";

function toPascalCase(str = "") {
  return String(str)
    .replace(/[_\-\s]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

function inferModelNameFromPath(path = "") {
  let clean = String(path).split(".").pop();
  clean = clean.replace(/Ids$/i, "");
  clean = clean.replace(/Id$/i, "");
  clean = pluralize.singular(clean);

  return toPascalCase(clean);
}

function makeTempLookupName(path = "") {
  return `__vanta_lookup_${String(path).replace(/[^a-zA-Z0-9]/g, "_")}`;
}

function dotPathToPopulate(path) {
  const parts = String(path)
    .split(".")
    .map((part) => part.trim())
    .filter(Boolean);

  if (!parts.length) return null;

  const root = { path: parts[0] };
  let current = root;

  for (const part of parts.slice(1)) {
    current.populate = [{ path: part }];
    current = current.populate[0];
  }

  return root;
}

function mergePopulateOptions(a, b) {
  const merged = { ...a, ...b };

  if (a.populate || b.populate) {
    const aList = Array.isArray(a.populate)
      ? a.populate
      : a.populate
        ? [a.populate]
        : [];
    const bList = Array.isArray(b.populate)
      ? b.populate
      : b.populate
        ? [b.populate]
        : [];

    merged.populate = dedupePopulate([...aList, ...bList]);
  }

  return merged;
}

export function dedupePopulate(items) {
  const map = new Map();

  for (const item of items) {
    if (!item?.path) continue;

    if (!map.has(item.path)) {
      map.set(item.path, item);
      continue;
    }

    const existing = map.get(item.path);
    map.set(item.path, mergePopulateOptions(existing, item));
  }

  return [...map.values()];
}

function normalizePopulateObject(item) {
  const normalized = { ...item };

  if (typeof normalized.path === "string") {
    normalized.path = normalized.path.trim();
  }

  if (typeof normalized.select === "string") {
    normalized.select = normalized.select.trim();
  }

  if (normalized.populate) {
    normalized.populate = normalizePopulateItems(normalized.populate);
  }

  return normalized;
}

export function normalizePopulateItems(input) {
  if (!input) return [];

  const normalized = [];

  const processOne = (item) => {
    if (!item) return;

    if (typeof item === "string") {
      const parts = item
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);

      for (const part of parts) {
        if (part.includes(".")) {
          const parsed = dotPathToPopulate(part);
          if (parsed) normalized.push(parsed);
        } else {
          normalized.push({ path: part });
        }
      }
      return;
    }

    if (Array.isArray(item)) {
      item.forEach(processOne);
      return;
    }

    if (typeof item === "object" && item.path) {
      normalized.push(normalizePopulateObject(item));
    }
  };

  processOne(input);
  return dedupePopulate(normalized);
}

export function normalizePopulateInput(input = "", queryPopulate = "") {
  const items = [];

  if (input) {
    items.push(...normalizePopulateItems(input));
  }

  if (queryPopulate) {
    items.push(...normalizePopulateItems(String(queryPopulate)));
  }

  return dedupePopulate(items);
}

function resolveRegisteredModel(model, refModelName = "") {
  const connection = model?.db;
  if (!connection?.models) return null;

  const singular = pluralize.singular(refModelName);
  const candidates = [
    refModelName,
    singular,
    toPascalCase(refModelName),
    toPascalCase(singular),
  ];

  for (const name of candidates) {
    if (connection.models[name]) {
      return connection.models[name];
    }
  }

  return (
    Object.values(connection.models).find(
      (m) =>
        m.modelName?.toLowerCase() === refModelName.toLowerCase() ||
        m.modelName?.toLowerCase() === singular.toLowerCase(),
    ) || null
  );
}

function getPopulateInfo({ model, schema, path, fullPath, populateItem = {} }) {
  const schemaPath =
    typeof schema?.path === "function" ? schema.path(path) : schema?.paths?.[path];

  const isArray =
    populateItem.isArray === true ||
    schemaPath?.instance === "Array" ||
    Array.isArray(schemaPath?.options?.type);

  const refModelName =
    populateItem.ref ||
    populateItem.modelName ||
    schemaPath?.options?.ref ||
    schemaPath?.caster?.options?.ref ||
    (Array.isArray(schemaPath?.options?.type)
      ? schemaPath.options.type[0]?.ref
      : undefined) ||
    inferModelNameFromPath(path);

  const registeredModel = resolveRegisteredModel(model, refModelName);

  const explicitCollection = populateItem.collection || populateItem.from;
  if (!registeredModel && !explicitCollection) {
    throw new HandleERROR(
      `Model "${refModelName}" not found for populate path "${fullPath}"`,
      400,
    );
  }

  const collection =
    explicitCollection ||
    registeredModel?.collection?.name ||
    pluralize(String(refModelName).toLowerCase());

  return {
    path,
    fullPath,
    refModelName,
    collection,
    refSchema: registeredModel?.schema || null,
    isArray,
    localField: fullPath,
    as: fullPath,
  };
}

function parseSelect(select = "", forbiddenFields = [], logger = null) {
  const fields = String(select)
    .split(/\s+/)
    .map((field) => field.trim())
    .filter(Boolean)
    .filter((field) => {
      const cleanField = field.replace(/^-/, "");
      if (isForbiddenField(cleanField, forbiddenFields)) {
        logger?.warn?.(
          `Attempt to select forbidden field in populate: ${cleanField}`,
        );
        return false;
      }
      return true;
    });

  const hasInclude = fields.some((field) => !field.startsWith("-"));
  const hasExclude = fields.some((field) => field.startsWith("-"));

  if (hasInclude && hasExclude) {
    throw new HandleERROR(
      "Cannot mix include and exclude in populate select",
      400,
    );
  }

  return {
    mode: hasExclude ? "exclude" : "include",
    fields: fields.map((field) => field.replace(/^-/, "")),
  };
}

function ensureIdField(fields = []) {
  return fields.includes("_id") ? fields : ["_id", ...fields];
}

// Builds nested $mergeObjects update inside an array item without invalid dotted keys
function buildNestedMergeExpression(baseExpr, pathSegments, leafValueExpr) {
  const [head, ...rest] = pathSegments;

  if (!rest.length) {
    return {
      $mergeObjects: [
        baseExpr,
        {
          [head]: leafValueExpr,
        },
      ],
    };
  }

  const nextExpr = `${baseExpr}.${head}`;
  const updatedChild = {
    $cond: [
      { $ne: [nextExpr, null] },
      buildNestedMergeExpression(nextExpr, rest, leafValueExpr),
      nextExpr,
    ],
  };

  return {
    $mergeObjects: [
      baseExpr,
      {
        [head]: updatedChild,
      },
    ],
  };
}

function buildLookupMatchExpression(refExpr, tempLookupName) {
  return {
    $cond: [
      { $isArray: refExpr },
      {
        $filter: {
          input: {
            $map: {
              input: refExpr,
              as: "refId",
              in: {
                $first: {
                  $filter: {
                    input: `$${tempLookupName}`,
                    as: "joined",
                    cond: { $eq: ["$$joined._id", "$$refId"] },
                  },
                },
              },
            },
          },
          as: "matched",
          cond: { $ne: ["$$matched", null] },
        },
      },
      {
        $first: {
          $filter: {
            input: `$${tempLookupName}`,
            as: "joined",
            cond: { $eq: ["$$joined._id", refExpr] },
          },
        },
      },
    ],
  };
}

function applyPopulateSelectStages({
  stages,
  path,
  select,
  isArray,
  forbiddenFields,
  logger,
}) {
  if (!select) {
    if (forbiddenFields.length) {
      stages.push({
        $unset: forbiddenFields.map((field) => `${path}.${field}`),
      });
    }
    return;
  }

  const parsed = parseSelect(select, forbiddenFields, logger);

  if (parsed.mode === "exclude" || !parsed.fields.length) {
    const excludeFields = new Set([...forbiddenFields, ...parsed.fields]);
    if (excludeFields.size) {
      stages.push({
        $unset: Array.from(excludeFields).map((field) => `${path}.${field}`),
      });
    }
    return;
  }

  const includeFields = ensureIdField(parsed.fields);

  if (isArray) {
    const selectedObject = {};
    for (const field of includeFields) {
      selectedObject[field] = `$$item.${field}`;
    }

    stages.push({
      $set: {
        [path]: {
          $map: {
            input: { $ifNull: [`$${path}`, []] },
            as: "item",
            in: selectedObject,
          },
        },
      },
    });
    return;
  }

  const selectedObject = {};
  for (const field of includeFields) {
    selectedObject[field] = `$${path}.${field}`;
  }

  stages.push({
    $set: {
      [path]: {
        $cond: [{ $ne: [`$${path}`, null] }, selectedObject, `$${path}`],
      },
    },
  });
}

function applyNestedSelectInsideArray({
  stages,
  arrayPath,
  pathSegments,
  select,
  forbiddenFields,
  logger,
}) {
  const fullSubPath = `${arrayPath}.${pathSegments.join(".")}`;

  if (!select) {
    if (forbiddenFields.length) {
      stages.push({
        $unset: forbiddenFields.map((field) => `${fullSubPath}.${field}`),
      });
    }
    return;
  }

  const parsed = parseSelect(select, forbiddenFields, logger);

  if (parsed.mode === "exclude" || !parsed.fields.length) {
    const excludeFields = new Set([...forbiddenFields, ...parsed.fields]);
    if (excludeFields.size) {
      stages.push({
        $unset: Array.from(excludeFields).map(
          (field) => `${fullSubPath}.${field}`,
        ),
      });
    }
    return;
  }

  const includeFields = ensureIdField(parsed.fields);
  const targetExpr = `$$item.${pathSegments.join(".")}`;
  const selectedObject = {};

  for (const field of includeFields) {
    selectedObject[field] = `${targetExpr}.${field}`;
  }

  const leafExpr = {
    $cond: [{ $ne: [targetExpr, null] }, selectedObject, targetExpr],
  };

  stages.push({
    $set: {
      [arrayPath]: {
        $map: {
          input: { $ifNull: [`$${arrayPath}`, []] },
          as: "item",
          in: buildNestedMergeExpression("$$item", pathSegments, leafExpr),
        },
      },
    },
  });
}

function addNestedPopulateInsideArray({
  stages,
  model,
  arrayPath,
  parentSegments,
  populateItem,
  allowedPopulate,
  forbiddenFields,
  schema,
  logger,
}) {
  if (!populateItem?.path) return;

  const childPath = populateItem.path;
  const pathSegments = [...parentSegments, childPath];
  const fullPath = `${arrayPath}.${pathSegments.join(".")}`;

  if (!isPopulateAllowed(fullPath, allowedPopulate)) {
    return;
  }

  const info = getPopulateInfo({
    model,
    schema,
    path: childPath,
    fullPath,
    populateItem,
  });

  const tempLookupName = makeTempLookupName(fullPath);

  stages.push({
    $lookup: {
      from: info.collection,
      localField: fullPath,
      foreignField: "_id",
      as: tempLookupName,
    },
  });

  const refExpr = `$$item.${pathSegments.join(".")}`;
  const leafExpr = buildLookupMatchExpression(refExpr, tempLookupName);

  stages.push({
    $set: {
      [arrayPath]: {
        $map: {
          input: { $ifNull: [`$${arrayPath}`, []] },
          as: "item",
          in: buildNestedMergeExpression("$$item", pathSegments, leafExpr),
        },
      },
    },
  });

  stages.push({ $unset: tempLookupName });

  if (populateItem.populate) {
    const nestedList = normalizePopulateItems(populateItem.populate);
    for (const nested of nestedList) {
      addNestedPopulateInsideArray({
        stages,
        model,
        arrayPath,
        parentSegments: pathSegments,
        populateItem: nested,
        allowedPopulate,
        forbiddenFields,
        schema: info.refSchema,
        logger,
      });
    }
  }

  applyNestedSelectInsideArray({
    stages,
    arrayPath,
    pathSegments,
    select: populateItem.select,
    forbiddenFields,
    logger,
  });
}

function addPopulateStagesRecursive({
  stages,
  model,
  populateItem,
  parentPath = "",
  parentIsArray = false,
  schema = null,
  allowedPopulate = [],
  forbiddenFields = [],
  logger = null,
}) {
  if (!populateItem?.path) return;

  const path = populateItem.path;
  const fullPath = parentPath ? `${parentPath}.${path}` : path;

  if (!isPopulateAllowed(fullPath, allowedPopulate)) {
    return;
  }

  const info = getPopulateInfo({
    model,
    schema,
    path,
    fullPath,
    populateItem,
  });

  if (!parentIsArray) {
    stages.push({
      $lookup: {
        from: info.collection,
        localField: info.localField,
        foreignField: "_id",
        as: info.as,
      },
    });

    if (!info.isArray) {
      stages.push({
        $unwind: {
          path: `$${info.as}`,
          preserveNullAndEmptyArrays: true,
        },
      });
    }

    if (populateItem.populate) {
      const nestedList = normalizePopulateItems(populateItem.populate);
      for (const nested of nestedList) {
        addPopulateStagesRecursive({
          stages,
          model,
          populateItem: nested,
          parentPath: info.as,
          parentIsArray: info.isArray,
          schema: info.refSchema,
          allowedPopulate,
          forbiddenFields,
          logger,
        });
      }
    }

    applyPopulateSelectStages({
      stages,
      path: info.as,
      select: populateItem.select,
      isArray: info.isArray,
      forbiddenFields,
      logger,
    });

    return;
  }

  addNestedPopulateInsideArray({
    stages,
    model,
    arrayPath: parentPath,
    parentSegments: [],
    populateItem,
    allowedPopulate,
    forbiddenFields,
    schema,
    logger,
  });
}

export function buildPopulateStages({
  model,
  populateList = [],
  allowedPopulate = [],
  forbiddenFields = [],
  logger = null,
}) {
  const stages = [];
  const rootPaths = [];

  for (const populateItem of populateList) {
    if (!populateItem?.path) continue;
    if (isPopulateAllowed(populateItem.path, allowedPopulate)) {
      rootPaths.push(populateItem.path);
    }

    addPopulateStagesRecursive({
      stages,
      model,
      populateItem,
      parentPath: "",
      parentIsArray: false,
      schema: model?.schema || null,
      allowedPopulate,
      forbiddenFields,
      logger,
    });
  }

  return { stages, rootPaths };
}
