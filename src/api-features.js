import winston from "winston";
import HandleERROR from "./handleError.js";
import {
  securityConfig as globalSecurityConfig,
  mergeSecurityConfig,
  configureSecurityConfig,
} from "./config.js";
import {
  isForbiddenField,
  isPrototypePollutionKey,
  escapeRegex,
  validateSafeRegex,
} from "./utils/security.js";
import { castScalarValue } from "./utils/cast.js";
import {
  normalizePopulateInput,
  buildPopulateStages,
} from "./stages/populate.js";

const defaultLogger = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json(),
  ),
  transports: [new winston.transports.Console()],
});

const RESERVED_QUERY_KEYS = new Set([
  "page",
  "limit",
  "sort",
  "fields",
  "populate",
  "q",
]);

const LOGICAL_OPERATORS = new Set(["$and", "$or", "$nor"]);
const ARRAY_OPERATORS = new Set(["$in", "$nin"]);

export class ApiFeatures {
  static configure(customConfig = {}) {
    return configureSecurityConfig(customConfig);
  }

  constructor(model, query = {}, roleOrOptions = "") {
    this.model = model;
    this.query = query && typeof query === "object" ? { ...query } : {};
    this.pipeline = [];
    this.manualFilters = {};
    this.useCursor = false;
    this._pagination = null;
    this._filterCalled = false;
    this._filterStageIndex = -1;
    this._projectStageIndex = -1;
    this._unsetForbiddenStageIndex = -1;

    const options =
      roleOrOptions && typeof roleOrOptions === "object"
        ? roleOrOptions
        : { role: roleOrOptions };

    this.config = options.config
      ? mergeSecurityConfig(globalSecurityConfig, options.config)
      : globalSecurityConfig;

    this.logger = options.logger || defaultLogger;

    const requestedRole = options.role || "";
    this.userRole =
      requestedRole && this.config.accessLevels?.[requestedRole]
        ? requestedRole
        : "guest";

    this._sanitization();
  }

  filter() {
    this._filterCalled = true;
    const rawQueryFilters = this._parseQueryFilters();
    const normalizedQueryFilters =
      this._normalizeLogicalOperators(rawQueryFilters);
    const sanitizedQueryFilters = this._sanitizeFilters(normalizedQueryFilters);
    const safeQueryFilters = this._applySecurityFilters(sanitizedQueryFilters);

    const normalizedManualFilters = this._normalizeLogicalOperators(
      this.manualFilters,
    );
    const sanitizedManualFilters = this._sanitizeFilters(
      normalizedManualFilters,
    );

    const mergedFilters = this._deepMergeFilters(
      safeQueryFilters,
      sanitizedManualFilters,
    );

    if (Object.keys(mergedFilters).length) {
      if (this._filterStageIndex >= 0) {
        this.pipeline[this._filterStageIndex] = { $match: mergedFilters };
      } else {
        this._filterStageIndex = this.pipeline.length;
        this.pipeline.push({ $match: mergedFilters });
      }
    }

    return this;
  }

  addManualFilters(filters = {}) {
    if (filters && typeof filters === "object" && !Array.isArray(filters)) {
      const normalizedFilters = this._normalizeLogicalOperators(filters);
      this.manualFilters = this._deepMergeFilters(
        this.manualFilters,
        normalizedFilters,
      );

      // If filter() was already called, keep the $match stage in sync
      if (this._filterCalled) {
        const sanitizedManual = this._sanitizeFilters(this.manualFilters);
        if (Object.keys(sanitizedManual).length) {
          if (this._filterStageIndex >= 0) {
            const existingMatch =
              this.pipeline[this._filterStageIndex].$match || {};
            this.pipeline[this._filterStageIndex] = {
              $match: this._deepMergeFilters(existingMatch, sanitizedManual),
            };
          } else {
            this._filterStageIndex = 0;
            this.pipeline.unshift({ $match: sanitizedManual });
            if (this._projectStageIndex >= 0) this._projectStageIndex += 1;
            if (this._unsetForbiddenStageIndex >= 0) {
              this._unsetForbiddenStageIndex += 1;
            }
          }
        }
      }
    }

    return this;
  }

  search(fields = []) {
    const q = this.query.q;
    if (!q || !Array.isArray(fields) || !fields.length) return this;

    const safeQ = escapeRegex(String(q).trim());
    if (!safeQ) return this;

    const forbiddenFields = this.config.forbiddenFields || [];

    const conditions = fields
      .filter(
        (field) =>
          typeof field === "string" &&
          field.trim() &&
          !isForbiddenField(field.trim(), forbiddenFields),
      )
      .map((field) => ({
        [field.trim()]: { $regex: safeQ, $options: "i" },
      }));

    if (conditions.length) {
      this.pipeline.push({
        $match: {
          $or: conditions,
        },
      });
    }

    return this;
  }

  sort() {
    if (!this.query.sort) return this;

    const sortObj = {};
    const validFields = new Set(Object.keys(this.model?.schema?.paths || {}));
    const forbiddenFields = this.config.forbiddenFields || [];

    String(this.query.sort)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((part) => {
        const direction = part.startsWith("-") ? -1 : 1;
        const field = part.replace(/^[-+]/, "");

        if (
          isPrototypePollutionKey(field) ||
          isForbiddenField(field, forbiddenFields)
        ) {
          this.logger.warn(`Attempt to sort by forbidden field: ${field}`);
          return;
        }

        if (validFields.has(field) || field.includes(".")) {
          sortObj[field] = direction;
        }
      });

    if (Object.keys(sortObj).length) {
      this.pipeline.push({ $sort: sortObj });
    }

    return this;
  }

  limitFields(input = "") {
    const forbiddenFields = this.config.forbiddenFields || [];

    const parseFieldList = (str) =>
      String(str || "")
        .split(",")
        .map((field) => field.trim())
        .filter(Boolean);

    const devFields = parseFieldList(input);
    const clientFields = parseFieldList(this.query.fields);

    const checkNoMix = (list) => {
      const hasInc = list.some((f) => !f.startsWith("-"));
      const hasExc = list.some((f) => f.startsWith("-"));
      if (hasInc && hasExc) {
        throw new HandleERROR("Cannot mix include and exclude fields", 400);
      }
    };

    checkNoMix(devFields);
    checkNoMix(clientFields);

    const devHasInclude = devFields.some((f) => !f.startsWith("-"));
    const devHasExclude = devFields.some((f) => f.startsWith("-"));
    const clientHasInclude = clientFields.some((f) => !f.startsWith("-"));
    const clientHasExclude = clientFields.some((f) => f.startsWith("-"));

    let effectiveFields = [];

    if (clientHasInclude && devHasExclude) {
      // Developer excluded fields (e.g. -__v) while client requested specific includes
      const excludedSet = new Set(devFields.map((f) => f.replace(/^-/, "")));
      effectiveFields = clientFields.filter(
        (f) => !excludedSet.has(f.replace(/^-/, "")),
      );
    } else if (devHasInclude && clientHasExclude) {
      const excludedSet = new Set(
        clientFields.map((f) => f.replace(/^-/, "")),
      );
      effectiveFields = devFields.filter(
        (f) => !excludedSet.has(f.replace(/^-/, "")),
      );
    } else {
      effectiveFields = [...devFields, ...clientFields];
    }

    const project = {};

    for (const field of effectiveFields) {
      const cleanField = field.replace(/^-/, "");
      if (
        isPrototypePollutionKey(cleanField) ||
        isForbiddenField(cleanField, forbiddenFields)
      ) {
        this.logger.warn(`Attempt to select forbidden field: ${cleanField}`);
        continue;
      }
      project[cleanField] = field.startsWith("-") ? 0 : 1;
    }

    if (Object.keys(project).length) {
      this._projectStageIndex = this.pipeline.length;
      this.pipeline.push({ $project: project });
    }

    if (forbiddenFields.length) {
      this._unsetForbiddenStageIndex = this.pipeline.length;
      this.pipeline.push({ $unset: forbiddenFields });
    }

    return this;
  }

  paginate() {
    const access = this.config.accessLevels?.[this.userRole] || {};
    const maxLimit = access.maxLimit || 100;

    const page = Math.max(parseInt(this.query.page, 10) || 1, 1);
    const limit = Math.min(
      Math.max(parseInt(this.query.limit, 10) || 10, 1),
      maxLimit,
    );

    this._pagination = { page, limit };
    this.pipeline.push({ $skip: (page - 1) * limit }, { $limit: limit });

    return this;
  }

  populate(input = "") {
    const populateList = normalizePopulateInput(input, this.query.populate);
    const allowedPopulate =
      this.config.accessLevels?.[this.userRole]?.allowedPopulate || [];
    const forbiddenFields = this.config.forbiddenFields || [];

    const { stages } = buildPopulateStages({
      model: this.model,
      populateList,
      allowedPopulate,
      forbiddenFields,
      logger: this.logger,
    });

    if (!stages.length) return this;

    // If limitFields() was called before populate(), move its $project/$unset
    // after populate stages so $lookup can still read localField ObjectIds.
    const deferredStages = [];

    if (this._unsetForbiddenStageIndex >= 0) {
      deferredStages.unshift(
        this.pipeline.splice(this._unsetForbiddenStageIndex, 1)[0],
      );
      if (this._projectStageIndex > this._unsetForbiddenStageIndex) {
        this._projectStageIndex -= 1;
      }
      this._unsetForbiddenStageIndex = -1;
    }

    if (this._projectStageIndex >= 0) {
      deferredStages.unshift(
        this.pipeline.splice(this._projectStageIndex, 1)[0],
      );
      this._projectStageIndex = -1;
    }

    this.pipeline.push(...stages);

    for (const stage of deferredStages) {
      if ("$project" in stage) {
        this._projectStageIndex = this.pipeline.length;
      } else if ("$unset" in stage) {
        this._unsetForbiddenStageIndex = this.pipeline.length;
      }
      this.pipeline.push(stage);
    }

    return this;
  }

  addStage(stage) {
    if (stage && typeof stage === "object" && !Array.isArray(stage)) {
      this.pipeline.push(stage);
    }
    return this;
  }

  async execute(options = {}) {
    try {
      const useCursor = Boolean(options.useCursor || this.useCursor);
      const maxTimeMS = options.maxTimeMS || 10000;
      const readConcern = options.readConcern || "majority";
      const allowDiskUse = Boolean(options.allowDiskUse);

      if (options.debug) {
        this.logger.info("Pipeline:", this.pipeline);
      }

      const maxStages = this.config.maxPipelineStages || 50;
      if (this.pipeline.length > maxStages) {
        throw new HandleERROR("Too many pipeline stages", 400);
      }

      const countPipeline = this._buildCountPipeline();

      const countAgg = this.model
        .aggregate([...countPipeline, { $count: "total" }])
        .option({ maxTimeMS });

      const dataAgg = this.model
        .aggregate(this.pipeline)
        .option({ maxTimeMS });

      if (options.collation) {
        countAgg.collation(options.collation);
        dataAgg.collation(options.collation);
      }

      if (allowDiskUse) {
        countAgg.allowDiskUse(true);
        dataAgg.allowDiskUse(true);
      }

      if (typeof dataAgg.readConcern === "function") {
        dataAgg.readConcern(readConcern);
      }

      if (useCursor) {
        const [countResult] = await countAgg;
        const total = countResult?.total || 0;
        const cursor = dataAgg.cursor({
          batchSize: options.batchSize || 100,
        });

        return {
          success: true,
          count: total,
          ...(this._pagination
            ? { pagination: this._buildPaginationMeta(total) }
            : {}),
          cursor,
        };
      }

      const [countResults, data] = await Promise.all([countAgg, dataAgg]);
      const total = countResults?.[0]?.total || 0;

      return {
        success: true,
        count: total,
        ...(this._pagination
          ? { pagination: this._buildPaginationMeta(total) }
          : {}),
        data,
      };
    } catch (err) {
      this._handleError(err);
    }
  }

  _buildPaginationMeta(total) {
    const { page, limit } = this._pagination;
    const totalPages = Math.ceil(total / limit);

    return {
      total,
      page,
      limit,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  _sanitization() {
    for (const key of Object.keys(this.query)) {
      if (
        isPrototypePollutionKey(key) ||
        key.startsWith("$") ||
        ["$where", "$accumulator", "$function"].includes(key)
      ) {
        delete this.query[key];
      }
    }

    ["page", "limit"].forEach((field) => {
      if (
        this.query[field] !== undefined &&
        this.query[field] !== "" &&
        !/^[0-9]+$/.test(String(this.query[field]))
      ) {
        throw new HandleERROR(`Invalid ${field}`, 400);
      }
    });
  }

  _parseQueryFilters() {
    const obj = { ...this.query };
    for (const key of RESERVED_QUERY_KEYS) {
      delete obj[key];
    }

    const out = {};
    const allowedOperators = this.config.allowedOperators || [];
    const maxRegexLength = this.config.maxRegexLength || 100;

    const parseValue = (val, operator = "") => {
      if (operator === "$regex") {
        return validateSafeRegex(val, maxRegexLength);
      }

      if (typeof val === "string" && val.includes(",")) {
        return val.split(",").map((v) => v.trim());
      }

      if (ARRAY_OPERATORS.has(operator) && !Array.isArray(val)) {
        return [val];
      }

      return val;
    };

    for (const [rawKey, rawVal] of Object.entries(obj)) {
      if (isPrototypePollutionKey(rawKey)) continue;

      const bracketMatch = rawKey.match(/^(.+)\[\$?(\w+)\]$/);

      if (bracketMatch) {
        const [, field, op] = bracketMatch;
        const cleanOp = op.replace(/^\$/, "");

        if (
          !isPrototypePollutionKey(field) &&
          allowedOperators.includes(cleanOp)
        ) {
          const mongoOp = `$${cleanOp}`;
          out[field] = {
            ...(out[field] || {}),
            [mongoOp]: parseValue(rawVal, mongoOp),
          };
        }

        continue;
      }

      if (rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)) {
        const nestedObj = {};

        for (const [op, val] of Object.entries(rawVal)) {
          if (isPrototypePollutionKey(op)) continue;
          const cleanOp = op.replace(/^\$/, "");

          if (allowedOperators.includes(cleanOp)) {
            const mongoOp = `$${cleanOp}`;
            nestedObj[mongoOp] = parseValue(val, mongoOp);
          }
        }

        if (Object.keys(nestedObj).length) {
          out[rawKey] = {
            ...(out[rawKey] || {}),
            ...nestedObj,
          };
        }

        continue;
      }

      const parsedVal = parseValue(rawVal);
      if (Array.isArray(parsedVal)) {
        out[rawKey] = { $in: parsedVal };
      } else {
        out[rawKey] = parsedVal;
      }
    }

    return out;
  }

  _sanitizeFilters(filters = {}) {
    const ObjectId = this.model?.base?.Types?.ObjectId || null;
    const schema = this.model?.schema || null;

    const sanitizeNode = (node, key = "", fieldPath = "") => {
      if (
        (ObjectId && node instanceof ObjectId) ||
        node instanceof Date ||
        node instanceof RegExp
      ) {
        return node;
      }

      if (Array.isArray(node)) {
        return node.map((item) => sanitizeNode(item, key, fieldPath));
      }

      if (node && typeof node === "object") {
        const result = {};

        for (const [childKey, childVal] of Object.entries(node)) {
          if (isPrototypePollutionKey(childKey)) continue;

          const nextFieldPath = childKey.startsWith("$")
            ? fieldPath
            : childKey;

          result[childKey] = sanitizeNode(childVal, childKey, nextFieldPath);
        }

        return result;
      }

      return castScalarValue(node, {
        fieldPath,
        key,
        schema,
        ObjectId,
      });
    };

    return sanitizeNode(filters);
  }

  _normalizeLogicalOperators(filters = {}) {
    const ObjectId = this.model?.base?.Types?.ObjectId || null;

    if (Array.isArray(filters)) {
      return filters.map((item) => this._normalizeLogicalOperators(item));
    }

    if (
      !filters ||
      typeof filters !== "object" ||
      (ObjectId && filters instanceof ObjectId) ||
      filters instanceof Date ||
      filters instanceof RegExp
    ) {
      return filters;
    }

    const out = {};

    for (const [key, value] of Object.entries(filters)) {
      if (isPrototypePollutionKey(key)) continue;

      const normalizedKey =
        key === "and"
          ? "$and"
          : key === "or"
            ? "$or"
            : key === "nor"
              ? "$nor"
              : key;

      out[normalizedKey] = this._normalizeLogicalOperators(value);
    }

    return out;
  }

  _deepMergeFilters(a = {}, b = {}) {
    const ObjectId = this.model?.base?.Types?.ObjectId || null;
    const out = { ...a };

    const isPlainObj = (v) =>
      Boolean(v) &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(ObjectId && v instanceof ObjectId) &&
      !(v instanceof Date) &&
      !(v instanceof RegExp);

    for (const [key, value] of Object.entries(b)) {
      if (isPrototypePollutionKey(key)) continue;

      if (
        isPlainObj(value) &&
        isPlainObj(out[key]) &&
        !LOGICAL_OPERATORS.has(key)
      ) {
        out[key] = this._deepMergeFilters(out[key], value);
      } else {
        out[key] = value;
      }
    }

    return out;
  }

  _applySecurityFilters(filters = {}) {
    const ObjectId = this.model?.base?.Types?.ObjectId || null;
    const forbiddenFields = this.config.forbiddenFields || [];

    const cleanNode = (node) => {
      if (
        (ObjectId && node instanceof ObjectId) ||
        node instanceof Date ||
        node instanceof RegExp
      ) {
        return node;
      }

      if (Array.isArray(node)) {
        return node.map(cleanNode);
      }

      if (node === null || typeof node !== "object") {
        return node;
      }

      const result = {};

      for (const [key, value] of Object.entries(node)) {
        if (
          isPrototypePollutionKey(key) ||
          isForbiddenField(key, forbiddenFields)
        ) {
          continue;
        }

        result[key] = cleanNode(value);
      }

      return result;
    };

    return cleanNode(filters);
  }

  _buildCountPipeline() {
    return this.pipeline.filter((stage) => {
      return !(
        "$skip" in stage ||
        "$limit" in stage ||
        "$sort" in stage ||
        "$project" in stage ||
        "$lookup" in stage ||
        "$unwind" in stage ||
        "$set" in stage ||
        "$unset" in stage
      );
    });
  }

  _handleError(err) {
    this.logger.error(`[ApiFeatures] ${err.message}`, { stack: err.stack });
    throw err;
  }
}

export default ApiFeatures;
