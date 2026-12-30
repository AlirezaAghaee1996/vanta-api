# Vanta API (`vanta-api`) v2.0.0 🚀

Advanced, security-first MongoDB/Mongoose Aggregation query builder and Express utilities for Node.js APIs.

(ساختار پیشرفته و امن تبدیل کوئری‌های HTTP به MongoDB Aggregation Pipeline به همراه ابزارهای مدیریت خطای Express برای Node.js و Mongoose)

[🇬🇧 English Documentation](#english-documentation) | [🇮🇷 مستندات فارسی](#persian-documentation)

---

<h2 id="english-documentation">🇬🇧 English Documentation</h2>

### Table of Contents
1. [Installation](#-installation)
2. [Quick Start](#-quick-start)
3. [Constructor & Options](#%EF%B8%8F-constructor--options)
4. [Method Order & Performance Guide](#-method-order--performance-guide)
5. [All Accepted Input Types (Cheat Sheet)](#-all-accepted-input-types-cheat-sheet)
6. [Complete Method Reference](#%EF%B8%8F-complete-method-reference)
   - [`filter()`](#1-filter)
   - [`addManualFilters(filters)`](#2-addmanualfiltersfilters)
   - [`search(fields)`](#3-searchfields)
   - [`sort()`](#4-sort)
   - [`limitFields(input)`](#5-limitfieldsinput)
   - [`paginate()`](#6-paginate)
   - [`populate(input)`](#7-populateinput)
   - [`addStage(stage)`](#8-addstagestage)
   - [`execute(options)`](#9-executeoptions)
7. [Security Configuration (`security-config.js` & `ApiFeatures.configure`)](#%EF%B8%8F-security-configuration)
8. [Built-in Security Guarantees](#-built-in-security-guarantees)
9. [Express Helpers (`catchAsync`, `HandleERROR`, `catchError`)](#-express-helpers)
10. [Common Usage Patterns & Full Production Example](#-full-production-example)
11. [Migrating from v1.x to v2.0.0](#-migrating-from-v1x-to-v200)

---

### 📦 Installation

```bash
npm install vanta-api
```

**Requirements:**
- Node.js (ESM `"type": "module"` project)
- Peer dependency: `mongoose` `^7 || ^8 || ^9`

Upon installation, a `postinstall` script automatically creates a `security-config.js` file in your project root (if it does not already exist). You can customize that file, or configure security programmatically via `ApiFeatures.configure(...)` or per instance.

---

### 🚀 Quick Start

```javascript
import express from 'express';
import ApiFeatures, { catchAsync, catchError } from 'vanta-api';
import User from './models/User.js';

const app = express();

app.get('/users', catchAsync(async (req, res) => {
  const features = new ApiFeatures(User, req.query, req.user?.role || 'guest')
    .filter()
    .addManualFilters({ isDeleted: false })
    .search(['name', 'email', 'bio'])
    .sort()
    .paginate()
    .populate('role,profile')
    .limitFields('-__v');

  const result = await features.execute();

  res.status(200).json({
    success: true,
    count: result.count,
    pagination: result.pagination,
    data: result.data,
  });
}));

app.use(catchError);
```

---

### ⚙️ Constructor & Options

```javascript
// Signature 1: Pass user role as a string
new ApiFeatures(Model, req.query, 'admin');

// Signature 2: Pass an options object (v2.0.0+)
new ApiFeatures(Model, req.query, {
  role: 'admin',
  config: {
    forbiddenFields: ['password', 'secretKey'],
    accessLevels: {
      admin: { maxLimit: 200, allowedPopulate: ['*'] },
    },
  },
  logger: customLogger, // Any object with { info, warn, error }
});
```

| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `model` | `Mongoose.Model` | Required | The Mongoose model to run the aggregation pipeline on. |
| `query` | `Object` | `{}` | Typically `req.query` from Express. Cloned internally without mutating the original object. |
| `roleOrOptions` | `string \| Object` | `'guest'` | Either a role string (must exist in `accessLevels`, otherwise falls back to `'guest'`) or an options object `{ role, config, logger }`. |

**Reserved query keys** (automatically excluded from `filter()`): `page`, `limit`, `sort`, `fields`, `populate`, `q`.

---

### ⚡ Method Order & Performance Guide

Because Vanta API builds a MongoDB Aggregation Pipeline stage by stage, **the order in which you chain methods matters** for both correctness and speed:

```javascript
// ✅ Recommended default order (fastest & most accurate)
const features = new ApiFeatures(User, req.query, 'admin')
  .filter()               // 1. $match early — uses indexes and shrinks dataset
  .addManualFilters(...)  // 2. Merges into $match (works before OR after filter())
  .search([...])          // 3. $match ($or regex) on remaining documents
  .sort()                 // 4. $sort BEFORE paginate() so sorting spans all matches
  .paginate()             // 5. $skip + $limit BEFORE populate() so $lookup only runs on current page!
  .populate(...)          // 6. $lookup on only the 10–20 paginated documents
  .limitFields('-__v');   // 7. $project + $unset at the end (auto-deferred if called before populate())
```

**Important Ordering Rules:**
- **`sort()` MUST come before `paginate()`:** If you call `paginate()` first, MongoDB slices 10 unsorted documents and only sorts those 10 instead of sorting the entire matched set.
- **`paginate()` before `populate()` is dramatically faster:** `$lookup` runs only on the documents of the current page instead of every matching document in the collection.
- **Exception — sorting or filtering on a populated field:** If clients need `?sort=author.name` or you need a custom `$match` on a populated relation, place `populate()` **before** `sort()` / `addStage({ $match: ... })`, and keep `paginate()` after `sort()`:
  ```javascript
  new ApiFeatures(Post, req.query, 'admin')
    .filter()
    .populate('author')
    .sort()       // Can now sort by author.name
    .paginate()
    .limitFields();
  ```
- **Order-independent helpers:**
  - `addManualFilters()` works identically whether called **before or after** `filter()`.
  - `limitFields()` works safely even if called **before** `populate()` (Vanta API automatically moves `$project`/`$unset` after `$lookup`).

---

### 📋 All Accepted Input Types (Cheat Sheet)

| Method | Accepted Input Types | Examples |
| :--- | :--- | :--- |
| `new ApiFeatures(model, query, roleOrOptions)` | `model`: Mongoose Model<br>`query`: plain object (`req.query`)<br>`roleOrOptions`: `string` \| `{ role?, config?, logger? }` | `new ApiFeatures(User, req.query, 'admin')`<br>`new ApiFeatures(User, req.query, { role: 'user', config: {...}, logger })` |
| `.filter()` | No arguments (reads `req.query`):<br>• Exact value (`?status=active`)<br>• Bracket op (`?age[gte]=18`)<br>• Nested object (`{ age: { gte: '18' } }`)<br>• Comma list (`?tags=js,node`)<br>• Single/multi `$in`/`$nin` (`?id[in]=1`) | `features.filter()` |
| `.addManualFilters(filters)` | Plain object containing:<br>• Exact values & Mongo operators (`$gte`, `$in`, ...)<br>• `Date`, `RegExp`, `ObjectId` instances<br>• Logical shorthands `and` / `or` / `nor` or `$and` / `$or` / `$nor` | `features.addManualFilters({ isDeleted: false, createdAt: { $gte: new Date() }, or: [{ a: 1 }, { b: 2 }] })` |
| `.search(fields)` | `string[]` (array of field names / dotted paths; reads `req.query.q`) | `features.search(['name', 'email', 'profile.bio'])` |
| `.sort()` | No arguments (reads `req.query.sort`: comma-separated fields, optional `-` or `+` prefix, supports dotted paths) | URL: `?sort=-price,rating,+createdAt,author.name` |
| `.limitFields(input)` | Optional `string` (comma-separated include or `-` exclude fields; merged with `req.query.fields`) | `features.limitFields()`<br>`features.limitFields('name,email')`<br>`features.limitFields('-__v,-internalNotes')` |
| `.paginate()` | No arguments (reads numeric `req.query.page` & `req.query.limit`) | URL: `?page=2&limit=20` |
| `.populate(input)` | • `string` (single path, comma-separated, or dot-path)<br>• `string[]` (array of paths)<br>• `Object`: `{ path, select?, populate?, ref?, modelName?, collection?, from?, isArray? }`<br>• `Array<string \| Object>` (mixed array)<br>• Also reads `req.query.populate` | `features.populate('role')`<br>`features.populate('role,profile')`<br>`features.populate('comments.author.role')`<br>`features.populate(['role', { path: 'comments', select: 'text', populate: 'author' }])` |
| `.addStage(stage)` | Any MongoDB aggregation stage object (`$addFields`, `$group`, `$match`, `$unwind`, ...) | `features.addStage({ $addFields: { isAdult: { $gte: ['$age', 18] } } })` |
| `.execute(options)` | Optional `{ useCursor?, batchSize?, allowDiskUse?, maxTimeMS?, readConcern?, collation?, debug? }` | `await features.execute({ allowDiskUse: true, collation: { locale: 'en' } })` |
| `ApiFeatures.configure(config)` | Partial `securityConfig` object (deep-merges `accessLevels`) | `ApiFeatures.configure({ forbiddenFields: ['password', 'pin'] })` |

---

### 🛠️ Complete Method Reference

All builder methods return `this` and can be chained freely.

#### 1. `filter()`
Converts URL query parameters into a safe MongoDB `$match` stage.

**Supported Query Formats:**
- **Exact match:** `GET /users?status=active` -> `{ status: 'active' }`
- **Bracket operators:** `GET /users?age[gte]=18&age[lt]=30` -> `{ age: { $gte: 18, $lt: 30 } }`
- **Nested query objects (Express `qs` parser):** `req.query = { age: { gte: '18', lt: '30' } }` -> `{ age: { $gte: 18, $lt: 30 } }`
- **Comma-separated values (`$in`):** `GET /users?status=active,pending` -> `{ status: { $in: ['active', 'pending'] } }`
- **Single-value `$in` / `$nin`:** `GET /users?status[in]=active` -> `{ status: { $in: ['active'] } }` (automatically wrapped in an array so MongoDB never throws `$in needs an array`)
- **Regex operator (ReDoS-protected):** `GET /users?name[regex]=^ali` -> `{ name: { $regex: '^ali' } }`
- **Existence & array size:** `GET /users?deletedAt[exists]=false&tags[size]=3`
- **Booleans & null:** `GET /users?active=true&deletedAt=null` -> `{ active: true, deletedAt: null }`

**Schema-Aware Type Casting (v2.0.0):**
`filter()` inspects your Mongoose schema (`model.schema.path(...)`) to cast values accurately:
- `ObjectId` fields: strict 24-hex strings are cast to `Types.ObjectId` (even for fields not ending in `Id`, such as `author` or `role`).
- `String` fields: numeric strings like zip codes (`"12345"`) or SKUs stay `String` and are NOT converted to numbers.
- `Number` fields: numeric strings are cast to `Number`.
- `Boolean` fields: `"true"` / `"false"` are cast to `Boolean`.
- `Date` fields: valid date/ISO strings are cast to `Date`.
- Unknown/dynamic fields: falls back safely, preserving leading-zero strings (e.g., phone numbers `"09123456789"`) and >15-digit numeric IDs as strings to avoid floating-point precision loss.

---

#### 2. `addManualFilters(filters)`
Injects trusted backend-side filters that clients **cannot override** via URL query parameters.

- Works whether called **before or after** `filter()`.
- Preserves native `Date`, `RegExp`, and `ObjectId` instances.
- Normalizes logical shorthand keys (`and` -> `$and`, `or` -> `$or`, `nor` -> `$nor`).
- Trusted backend filters are **not** stripped by `forbiddenFields` (so your server can filter by internal fields like `resetToken` if needed, while client queries remain strictly blocked).

```javascript
features
  .filter()
  .addManualFilters({
    isDeleted: false,
    tenantId: req.user.tenantId,
    createdAt: { $gte: new Date('2026-01-01') },
    or: [{ visibility: 'public' }, { owner: req.user._id }],
  });
```

---

#### 3. `search(fields)`
Performs a case-insensitive `$regex` search across the given fields when `req.query.q` is present.

- Automatically escapes all regex special characters (`.*+?^${}()|[\]\\`) to prevent regex injection.
- Automatically skips any field matching `forbiddenFields` (including nested paths).

```javascript
// GET /users?q=john.doe
features.search(['firstName', 'lastName', 'email']);
// Pushes: { $match: { $or: [ { firstName: { $regex: 'john\\.doe', $options: 'i' } }, ... ] } }
```

---

#### 4. `sort()`
Builds a `$sort` stage from `req.query.sort`.

- Prefix with `-` for descending (`-1`), omit or `+` for ascending (`1`).
- Supports multiple comma-separated fields and nested dotted paths (`profile.score`).
- Validates top-level fields against `model.schema.paths`.
- **Security:** Blocks sorting on any field in `forbiddenFields` (including nested paths like `author.password`).

```javascript
// GET /users?sort=-createdAt,name
features.sort();
// Pushes: { $sort: { createdAt: -1, name: 1 } }
```

---

#### 5. `limitFields(input)`
Controls output projection (`$project`) and guarantees `forbiddenFields` are removed (`$unset`).

- **Client inclusion:** `GET /users?fields=name,email` -> returns only `_id`, `name`, `email`.
- **Client exclusion:** `GET /users?fields=-phone,-address` -> returns everything except `phone`, `address`, and `forbiddenFields`.
- **Combining developer defaults with client query (v2.0.0):**
  - `features.limitFields('-__v')` + `GET /users?fields=name,email` works cleanly without throwing a mix error!
  - If the client itself mixes include and exclude (`?fields=name,-email`), throws `HandleERROR("Cannot mix include and exclude fields", 400)`.
- **Safe with `populate()`:** Even if `limitFields()` is called before `populate()`, Vanta API defers `$project`/`$unset` after `$lookup` so referenced ObjectIds are never dropped prematurely.

---

#### 6. `paginate()`
Adds `$skip` and `$limit` stages from `req.query.page` and `req.query.limit`.

- Defaults: `page = 1`, `limit = 10`.
- Enforces `limit <= accessLevels[userRole].maxLimit` (default fallback `100`).
- Rejects non-numeric `page` or `limit` values with `HandleERROR("Invalid page", 400)`.
- When `paginate()` is called, `execute()` automatically includes a `pagination` metadata object in its response:

```javascript
{
  total: 125,
  page: 2,
  limit: 20,
  totalPages: 7,
  hasNextPage: true,
  hasPrevPage: true
}
```

---

#### 7. `populate(input)`
Performs Mongoose-like population inside the aggregation pipeline using `$lookup`, `$unwind`, and `$map`/`$mergeObjects`.

**Supported Input Formats:**
```javascript
// 1. Comma-separated string
features.populate('role,profile');

// 2. Dot-notation for nested relations
features.populate('comments.author.role');

// 3. Mongoose-style objects & arrays (with select, nested populate, custom ref/collection)
features.populate([
  { path: 'role', select: 'title permissions' },
  { path: 'profile', select: '-internalNotes' },
  {
    path: 'comments',
    select: 'text createdAt author',
    populate: {
      path: 'author',
      select: 'name avatar role',
      populate: { path: 'role', select: 'title' },
    },
  },
]);

// 4. Explicit ref / collection override (optional)
features.populate({
  path: 'assignee',
  ref: 'User',
  collection: 'app_users',
  isArray: false,
  select: 'name email',
});
```

**Also reads `req.query.populate`:** e.g. `GET /users?populate=role,comments.author` (merged and deduplicated with programmatic `populate(input)`).

**Key v2.0.0 Behavior:**
- Resolves real MongoDB collection names via `registeredModel.collection.name`.
- **Always strips `forbiddenFields`** (e.g., `password`) from every populated document at every nesting level, **even when `select` is omitted**.
- Respects `accessLevels[userRole].allowedPopulate` (`["*"]`, exact path, or top-level path).
- Handles 3+ levels of nesting inside arrays cleanly without invalid dotted keys in `$mergeObjects`, and omits `null` dangling references inside populated arrays.
- Throws `HandleERROR(..., 400)` if a requested model does not exist in the Mongoose connection.

---

#### 8. `addStage(stage)`
Appends any custom MongoDB aggregation stage directly to the pipeline.

```javascript
features.addStage({
  $addFields: {
    fullName: { $concat: ['$firstName', ' ', '$lastName'] },
  },
});
```

---

#### 9. `execute(options)`
Runs the count pipeline and data pipeline **in parallel** (`Promise.all`) and returns the final result.

```javascript
const result = await features.execute({
  useCursor: false,       // true -> returns MongoDB cursor instead of data array
  batchSize: 100,         // cursor batch size (when useCursor: true)
  allowDiskUse: false,    // allow MongoDB disk spilling for large sorts/aggregations
  maxTimeMS: 10000,       // timeout in ms applied to BOTH count and data pipelines
  readConcern: 'majority',// MongoDB read concern
  collation: { locale: 'en', strength: 2 }, // optional collation for sorting/filtering
  debug: false,           // true -> logs generated pipeline via logger.info
});
```

**Return Value (`useCursor: false`):**
```javascript
{
  success: true,
  count: 42,
  pagination: { // included when .paginate() was called
    total: 42,
    page: 1,
    limit: 10,
    totalPages: 5,
    hasNextPage: true,
    hasPrevPage: false,
  },
  data: [ /* matched documents */ ],
}
```

**Return Value (`useCursor: true`):**
```javascript
{
  success: true,
  count: 42,
  pagination: { /* ... */ },
  cursor: AggregationCursor, // async iterable: for await (const doc of result.cursor) { ... }
}
```

---

### 🛡️ Security Configuration

#### Option A: `security-config.js` in Project Root (Auto-loaded)
```javascript
export const securityConfig = {
  // MongoDB operators allowed from client URL queries
  allowedOperators: [
    'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'regex', 'exists', 'size', 'or', 'and'
  ],

  // Fields blocked from filter, sort, search, limitFields, and ALL populated docs
  forbiddenFields: ['password', 'resetToken', 'refreshToken'],

  // Maximum allowed character length for client $regex queries
  maxRegexLength: 100,

  // Maximum allowed stages in the final aggregation pipeline
  maxPipelineStages: 50,

  // Per-role pagination and populate permissions
  accessLevels: {
    guest: { maxLimit: 20, allowedPopulate: [] },
    user: { maxLimit: 50, allowedPopulate: ['category', 'author'] },
    admin: { maxLimit: 1000, allowedPopulate: ['*'] },
    superAdmin: { maxLimit: 1000, allowedPopulate: ['*'] },
  },
};
```

#### Option B: Programmatic Global Configuration (`ApiFeatures.configure`)
```javascript
import ApiFeatures from 'vanta-api';

ApiFeatures.configure({
  forbiddenFields: ['password', 'twoFactorSecret'],
  maxPipelineStages: 60,
  accessLevels: {
    guest: { maxLimit: 25, allowedPopulate: ['category'] },
  },
});
```

#### Option C: Per-Instance Override
```javascript
const features = new ApiFeatures(Product, req.query, {
  role: req.user?.role || 'guest',
  config: {
    accessLevels: {
      guest: { maxLimit: 10, allowedPopulate: ['brand'] },
    },
  },
});
```

---

### 🔒 Built-in Security Guarantees

1. **NoSQL Injection Prevention:** Top-level `$` keys (`$where`, `$accumulator`, `$function`) are stripped; only operators listed in `allowedOperators` are accepted.
2. **Prototype Pollution Protection:** `__proto__`, `constructor`, and `prototype` keys are ignored across all query parsers and object mergers.
3. **Nested Forbidden Field Protection:** If `'password'` is in `forbiddenFields`, then `password`, `user.password`, `author.password`, and `comments.author.password` are all blocked in `filter()`, `sort()`, `search()`, `limitFields()`, and automatically unset in `populate()`.
4. **ReDoS Protection:** Client `$regex` filters enforce `maxRegexLength`, validate regex syntax, and reject catastrophic nested quantifiers (such as `(a+)+`). `search()` escapes all regex metacharacters.
5. **Pipeline DoS Protection:** Enforces `maxPipelineStages` and `maxTimeMS` on both count and data queries.
6. **Production Error Safety:** `catchError` hides non-operational `500` error messages when `NODE_ENV=production`.

---

### 🧰 Express Helpers

#### `catchAsync(fn)`
Wraps Express route handlers so both async rejections and synchronous throws are forwarded to `next(err)`.

```javascript
import { catchAsync } from 'vanta-api';

app.get('/items', catchAsync(async (req, res) => {
  const data = await getItems();
  res.json({ success: true, data });
}));
```

#### `HandleERROR(message, statusCode)`
Operational error class with `statusCode`, `status` (`'fail'` for 4xx, `'error'` for 5xx), and `isOperational = true`.

```javascript
import { HandleERROR } from 'vanta-api';

if (!user) {
  throw new HandleERROR('User not found', 404);
}
```

#### `catchError(err, req, res, next)`
Global Express error-handling middleware. Returns `{ success: false, message }` with `err.statusCode || 500`. In `NODE_ENV=production`, non-operational 5xx errors return `"Internal server error"` instead of leaking internal details.

```javascript
import { catchError } from 'vanta-api';

app.use(catchError);
```

---

### 🧪 Full Production Example

```javascript
import express from 'express';
import ApiFeatures, { catchAsync, catchError, HandleERROR } from 'vanta-api';
import Post from './models/Post.js';

const app = express();

app.get('/api/posts', catchAsync(async (req, res) => {
  const features = new ApiFeatures(Post, req.query, {
    role: req.user?.role || 'guest',
  })
    .filter()
    .addManualFilters({ isPublished: true })
    .search(['title', 'summary', 'tags'])
    .sort()
    .paginate()
    .populate([
      { path: 'author', select: 'name avatar' },
      { path: 'comments', populate: { path: 'author', select: 'name' } },
    ])
    .limitFields('-__v');

  const { count, pagination, data } = await features.execute({
    allowDiskUse: true,
    maxTimeMS: 8000,
    collation: { locale: 'en', strength: 2 },
  });

  res.status(200).json({
    success: true,
    count,
    pagination,
    data,
  });
}));

app.use(catchError);
```

---

### 🔄 Migrating from v1.x to v2.0.0

- **`guest.allowedPopulate` default changed from `["*"]` to `[]`:** If unauthenticated guests need to populate specific paths, explicitly allow them in `security-config.js` or `ApiFeatures.configure({ accessLevels: { guest: { allowedPopulate: ['category'] } } })`.
- **Invalid populate targets now throw `HandleERROR(..., 400)`** instead of an unhandled `500` error.
- **`maxPipelineStages` default unified to `50`** across default config, postinstall template, and `execute()`.
- **`execute()` now includes `pagination`** when `.paginate()` is used (existing `success`, `count`, `data`/`cursor` fields remain unchanged).
- **Windows `security-config.js` loading fixed:** If your custom `security-config.js` on Windows was previously silently ignored in v1, it will now load properly in v2.

---
---

<h2 id="persian-documentation">🇮🇷 مستندات فارسی (Persian Documentation)</h2>

### فهرست مطالب
1. [نصب و راه‌اندازی](#-نصب-و-راهاندازی)
2. [شروع سریع](#-شروع-سریع)
3. [سازنده (Constructor) و تنظیمات](#%EF%B8%8F-سازنده-constructor-و-تنظیمات)
4. [ترتیب پیشنهادی متدها و بهینه‌سازی](#-ترتیب-پیشنهادی-متدها-و-بهینهسازی)
5. [جدول کامل انواع ورودی‌های مجاز برای هر متد](#-جدول-کامل-انواع-ورودیهای-مجاز-برای-هر-متد)
6. [مرجع کامل متدها](#%EF%B8%8F-مرجع-کامل-متدها)
   - [`filter()`](#1-متد-filter)
   - [`addManualFilters(filters)`](#2-متد-addmanualfiltersfilters)
   - [`search(fields)`](#3-متد-searchfields)
   - [`sort()`](#4-متد-sort)
   - [`limitFields(input)`](#5-متد-limitfieldsinput)
   - [`paginate()`](#6-متد-paginate)
   - [`populate(input)`](#7-متد-populateinput)
   - [`addStage(stage)`](#8-متد-addstagestage)
   - [`execute(options)`](#9-متد-executeoptions)
7. [تنظیمات امنیتی (`security-config.js` و `ApiFeatures.configure`)](#%EF%B8%8F-تنظیمات-امنیتی)
8. [مکانیزم‌های امنیتی داخلی](#-مکانیزمهای-امنیتی-داخلی)
9. [ابزارهای کمکی Express (`catchAsync`, `HandleERROR`, `catchError`)](#-ابزارهای-کمکی-express)
10. [نمونه کامل واقعی](#-نمونه-کامل-واقعی)
11. [راهنمای ارتقا از نسخه ۱ به ۲](#-راهنمای-ارتقا-از-نسخه-۱-به-۲)

---

### 📦 نصب و راه‌اندازی

```bash
npm install vanta-api
```

**پیش‌نیازها:**
- Node.js با پشتیبانی از ESM (`"type": "module"`)
- نسخه `mongoose` برابر `^7 || ^8 || ^9`

پس از نصب، اسکریپت `postinstall` به صورت خودکار فایل `security-config.js` را در روت پروژه شما می‌سازد (در صورتی که از قبل وجود نداشته باشد). علاوه بر فایل کانفیگ، می‌توانید تنظیمات را به صورت برنامه‌نویسی با `ApiFeatures.configure(...)` یا به صورت مجزا برای هر نمونه تعریف کنید.

---

### 🚀 شروع سریع

```javascript
import express from 'express';
import ApiFeatures, { catchAsync, catchError } from 'vanta-api';
import User from './models/User.js';

const app = express();

app.get('/users', catchAsync(async (req, res) => {
  const features = new ApiFeatures(User, req.query, req.user?.role || 'guest')
    .filter()
    .addManualFilters({ isDeleted: false })
    .search(['name', 'email', 'bio'])
    .sort()
    .paginate()
    .populate('role,profile')
    .limitFields('-__v');

  const result = await features.execute();

  res.status(200).json({
    success: true,
    count: result.count,
    pagination: result.pagination,
    data: result.data,
  });
}));

app.use(catchError);
```

---

### ⚙️ سازنده (Constructor) و تنظیمات

```javascript
// روش اول: ارسال نقش کاربر به صورت رشته
new ApiFeatures(Model, req.query, 'admin');

// روش دوم: ارسال آبجکت تنظیمات (جدید در نسخه ۲)
new ApiFeatures(Model, req.query, {
  role: 'admin',
  config: {
    forbiddenFields: ['password', 'secretKey'],
    accessLevels: {
      admin: { maxLimit: 200, allowedPopulate: ['*'] },
    },
  },
  logger: customLogger, // هر آبجکتی با متدهای { info, warn, error }
});
```

| پارامتر | نوع | پیش‌فرض | توضیحات |
| :--- | :--- | :--- | :--- |
| `model` | `Mongoose.Model` | الزامی | مدل Mongoose که پایپ‌لاین روی آن اجرا می‌شود. |
| `query` | `Object` | `{}` | معمولاً `req.query` اکسپرس. یک کپی از آن گرفته می‌شود تا آبجکت اصلی تغییر نکند. |
| `roleOrOptions` | `string \| Object` | `'guest'` | رشته نقش کاربر (اگر در `accessLevels` نباشد به `'guest'` برمی‌گردد) یا آبجکت `{ role, config, logger }`. |

**کلیدهای رزروشده در کوئری** (که به صورت خودکار از `filter()` کنار گذاشته می‌شوند): `page`، `limit`، `sort`، `fields`، `populate`، `q`.

---

### ⚡ ترتیب پیشنهادی متدها و بهینه‌سازی

از آنجا که Vanta API یک MongoDB Aggregation Pipeline را مرحله‌به‌مرحله می‌سازد، **ترتیب صدا زدن متدها هم روی درستی نتیجه و هم روی سرعت اجرا اثر مستقیم دارد**:

```javascript
// ✅ ترتیب پیشنهادی استاندارد (سریع‌ترین و دقیق‌ترین حالت)
const features = new ApiFeatures(User, req.query, 'admin')
  .filter()               // ۱. $match در ابتدا — استفاده از ایندکس و کاهش سریع رکوردها
  .addManualFilters(...)  // ۲. ادغام در $match (قبل یا بعد از filter() فرقی ندارد)
  .search([...])          // ۳. جستجوی متنی روی رکوردهای فیلترشده
  .sort()                 // ۴. مرتب‌سازی حتماً قبل از paginate()
  .paginate()             // ۵. صفحه‌بندی قبل از populate() تا $lookup فقط روی همین صفحه اجرا شود
  .populate(...)          // ۶. $lookup فقط روی ۱۰–۲۰ رکورد صفحه فعلی!
  .limitFields('-__v');   // ۷. انتخاب/حذف فیلدها در انتها (اگر قبل populate هم باشد خودکار منتقل می‌شود)
```

**قوانین مهم ترتیب:**
- **`sort()` حتماً قبل از `paginate()` باشد:** اگر `paginate()` جلوتر باشد، مانگودی‌بی اول ۱۰ رکورد نامرتب جدا می‌کند و فقط همان ۱۰ تا را مرتب می‌کند نه کل جدول را!
- **`paginate()` قبل از `populate()` سرعت را چند برابر می‌کند:** چون `$lookup` به جای کل دیتابیس، فقط روی رکوردهای همان صفحه اجرا می‌شود.
- **استثنا — مرتب‌سازی یا فیلتر روی فیلدِ populateشده:** اگر نیاز دارید مثلاً با `?sort=author.name` مرتب کنید یا با `addStage({ $match: ... })` روی رابطه فیلتر بزنید، باید `populate()` را **قبل از** `sort()` بگذارید و `paginate()` را بعد از `sort()`:
  ```javascript
  new ApiFeatures(Post, req.query, 'admin')
    .filter()
    .populate('author')
    .sort()       // حالا می‌تواند روی author.name مرتب کند
    .paginate()
    .limitFields();
  ```
- **متدهایی که ترتیبشان انعطاف‌پذیر است:**
  - `addManualFilters()` چه **قبل** و چه **بعد** از `filter()` صدا زده شود یکسان عمل می‌کند.
  - `limitFields()` حتی اگر **قبل** از `populate()` صدا زده شود، به صورت خودکار به بعد از `$lookup` منتقل می‌شود تا شناسه‌ها حذف نشوند.

---

### 📋 جدول کامل انواع ورودی‌های مجاز برای هر متد

| متد | انواع ورودی مجاز | نمونه‌های استفاده |
| :--- | :--- | :--- |
| `new ApiFeatures(model, query, roleOrOptions)` | `model`: مدل Mongoose<br>`query`: آبجکت ساده (`req.query`)<br>`roleOrOptions`: `string` \| `{ role?, config?, logger? }` | `new ApiFeatures(User, req.query, 'admin')`<br>`new ApiFeatures(User, req.query, { role: 'user', config: {...}, logger })` |
| `.filter()` | بدون آرگومان (از `req.query` می‌خواند):<br>• مقدار دقیق (`?status=active`)<br>• اپراتور کروشه‌ای (`?age[gte]=18`)<br>• آبجکت تو در تو (`{ age: { gte: '18' } }`)<br>• لیست کامایی (`?tags=js,node`)<br>• تک/چندمقداری `$in`/`$nin` (`?id[in]=1`) | `features.filter()` |
| `.addManualFilters(filters)` | آبجکت شامل:<br>• مقادیر دقیق و اپراتورهای مانگو (`$gte`, `$in`, ...)<br>• نمونه‌های `Date`، `RegExp` و `ObjectId`<br>• کلیدهای منطقی `and` / `or` / `nor` یا `$and` / `$or` / `$nor` | `features.addManualFilters({ isDeleted: false, createdAt: { $gte: new Date() }, or: [{ a: 1 }, { b: 2 }] })` |
| `.search(fields)` | `string[]` (آرایه‌ای از نام فیلدها یا مسیرهای نقطه‌دار؛ از `req.query.q` می‌خواند) | `features.search(['name', 'email', 'profile.bio'])` |
| `.sort()` | بدون آرگومان (از `req.query.sort` می‌خواند: فیلدهای جداشده با کاما، با پیشوند اختیاری `-` یا `+` و مسیر نقطه‌دار) | URL: `?sort=-price,rating,+createdAt,author.name` |
| `.limitFields(input)` | رشته اختیاری `string` (فیلدهای انتخابی یا حذفی با `-` جداشده با کاما؛ با `req.query.fields` ترکیب می‌شود) | `features.limitFields()`<br>`features.limitFields('name,email')`<br>`features.limitFields('-__v,-internalNotes')` |
| `.paginate()` | بدون آرگومان (از `req.query.page` و `req.query.limit` عددی می‌خواند) | URL: `?page=2&limit=20` |
| `.populate(input)` | • `string` (تک‌مسیر، جداشده با کاما، یا نقطه‌دار)<br>• `string[]` (آرایه رشته‌ها)<br>• `Object`: `{ path, select?, populate?, ref?, modelName?, collection?, from?, isArray? }`<br>• `Array<string \| Object>` (آرایه ترکیبی)<br>• همچنین `req.query.populate` را می‌خواند | `features.populate('role')`<br>`features.populate('role,profile')`<br>`features.populate('comments.author.role')`<br>`features.populate(['role', { path: 'comments', select: 'text', populate: 'author' }])` |
| `.addStage(stage)` | هر آبجکت مرحله Aggregation مانگودی‌بی (`$addFields`، `$group`، `$match`، `$unwind` و...) | `features.addStage({ $addFields: { isAdult: { $gte: ['$age', 18] } } })` |
| `.execute(options)` | آبجکت اختیاری `{ useCursor?, batchSize?, allowDiskUse?, maxTimeMS?, readConcern?, collation?, debug? }` | `await features.execute({ allowDiskUse: true, collation: { locale: 'fa' } })` |
| `ApiFeatures.configure(config)` | آبجکت جزئی از `securityConfig` (ادغام عمقی `accessLevels`) | `ApiFeatures.configure({ forbiddenFields: ['password', 'pin'] })` |

---

### 🛠️ مرجع کامل متدها

تمامی متدهای ساخت پایپ‌لاین `this` برمی‌گردانند و قابلیت زنجیره‌سازی (Chaining) دارند.

#### 1. متد `filter()`
پارامترهای کوئری URL را به مرحله امن `$match` در MongoDB تبدیل می‌کند.

**فرمت‌های پشتیبانی‌شده در URL:**
- **تطابق دقیق:** `GET /users?status=active` ← `{ status: 'active' }`
- **اپراتورهای کروشه‌ای:** `GET /users?age[gte]=18&age[lt]=30` ← `{ age: { $gte: 18, $lt: 30 } }`
- **آبجکت‌های تو در تو (پارسر `qs` اکسپرس):** `req.query = { age: { gte: '18', lt: '30' } }` ← `{ age: { $gte: 18, $lt: 30 } }`
- **مقادیر جداشده با کاما (`$in`):** `GET /users?status=active,pending` ← `{ status: { $in: ['active', 'pending'] } }`
- **`$in` و `$nin` تک‌مقداری:** `GET /users?status[in]=active` ← `{ status: { $in: ['active'] } }` (تبدیل خودکار به آرایه برای جلوگیری از خطای MongoDB)
- **اپراتور `regex` (با محافظت ReDoS):** `GET /users?name[regex]=^ali`
- **اپراتورهای `exists` و `size`:** `GET /users?deletedAt[exists]=false&tags[size]=3`
- **بولین و `null`:** `GET /users?active=true&deletedAt=null`

**تبدیل نوع هوشمند بر اساس Schema (جدید در نسخه ۲):**
متد `filter()` نوع هر فیلد را از اسکیمای Mongoose شما می‌خواند:
- فیلدهای `ObjectId`: رشته‌های معتبر ۲۴ کاراکتری به `Types.ObjectId` تبدیل می‌شوند (حتی اگر نام فیلد به `Id` ختم نشود، مثل `author` یا `role`).
- فیلدهای `String`: رشته‌های عددی مثل کد پستی (`"12345"`) یا کد محصول به صورت رشته باقی می‌مانند و اشتباهاً عدد نمی‌شوند.
- فیلدهای `Number`، `Boolean` و `Date`: به نوع دقیق خود تبدیل می‌شوند.
- فیلدهای داینامیک/ناشناخته: با حالت fallback امن عمل می‌کند و شماره‌های با صفر اول (مثل `"09123456789"`) و شناسه‌های عددی بیش از ۱۵ رقم را به صورت رشته حفظ می‌کند تا دقت آن‌ها از بین نرود.

---

#### 2. متد `addManualFilters(filters)`
فیلترهای اجباری سمت بک‌اند را تزریق می‌کند که کلاینت هیچ راهی برای دور زدن آن‌ها ندارد.

- چه **قبل** و چه **بعد** از `filter()` صدا زده شود به درستی اعمال می‌شود.
- نمونه‌های `Date`، `RegExp` و `ObjectId` را بدون دست‌کاری حفظ می‌کند.
- کلیدهای منطقی کوتاه (`and` ← `$and`، `or` ← `$or`، `nor` ← `$nor`) را نرمال‌سازی می‌کند.
- چون این فیلترها از سمت سرور تزریق می‌شوند، محدودیت `forbiddenFields` روی آن‌ها اعمال نمی‌شود (در حالی که کوئری کلاینت همچنان کاملاً فیلتر می‌شود).

```javascript
features
  .filter()
  .addManualFilters({
    isDeleted: false,
    tenantId: req.user.tenantId,
    createdAt: { $gte: new Date('2026-01-01') },
    or: [{ visibility: 'public' }, { owner: req.user._id }],
  });
```

---

#### 3. متد `search(fields)`
در صورت وجود پارامتر `q` در URL، یک جستجوی `$regex` بدون حساسیت به حروف کوچک و بزرگ روی فیلدهای مشخص‌شده انجام می‌دهد.

- تمام کاراکترهای خاص Regex را Escape می‌کند تا امکان تزریق Regex وجود نداشته باشد.
- فیلدهای موجود در `forbiddenFields` (از جمله مسیرهای تو در تو) به صورت خودکار نادیده گرفته می‌شوند.

```javascript
// GET /users?q=ali.reza
features.search(['firstName', 'lastName', 'email']);
```

---

#### 4. متد `sort()`
مرحله `$sort` را از روی `req.query.sort` می‌سازد.

- علامت `-` برای مرتب‌سازی نزولی (`-1`) و بدون علامت یا `+` برای صعودی (`1`).
- پشتیبانی از چند فیلد با کاما و مسیرهای نقطه‌دار (`profile.score`).
- **امنیت:** مرتب‌سازی روی هر فیلدی که در `forbiddenFields` باشد (حتی به صورت تو در تو مثل `author.password`) مسدود است.

```javascript
// GET /users?sort=-createdAt,name
features.sort();
```

---

#### 5. متد `limitFields(input)`
کنترل فیلدهای خروجی (`$project`) به همراه حذف قطعی `forbiddenFields` (`$unset`).

- **انتخاب فیلدها:** `GET /users?fields=name,email`
- **حذف فیلدها:** `GET /users?fields=-phone,-address`
- **ترکیب تنظیمات توسعه‌دهنده با کلاینت (نسخه ۲):**
  - می‌توانید بنویسید `features.limitFields('-__v')` و کلاینت هم بزند `?fields=name,email`؛ بدون هیچ خطایی با هم ترکیب می‌شوند.
  - اما اگر خود کلاینت انتخاب و حذف را قاطی کند (`?fields=name,-email`)، خطای `HandleERROR` با کد `400` برگردانده می‌شود.
- **سازگار با `populate()`:** حتی اگر `limitFields()` قبل از `populate()` صدا زده شود، به صورت خودکار `$project` و `$unset` بعد از `$lookup` قرار می‌گیرند تا شناسه‌های رابطه قبل از join حذف نشوند.

---

#### 6. متد `paginate()`
مراحل `$skip` و `$limit` را بر اساس `page` و `limit` اضافه می‌کند.

- مقادیر پیش‌فرض: `page = 1` و `limit = 10`.
- سقف `limit` هرگز از `accessLevels[userRole].maxLimit` فراتر نمی‌رود.
- مقادیر غیرعددی برای `page` یا `limit` خطای `400` می‌دهند.
- با فراخوانی این متد، خروجی `execute()` شامل آبجکت آماده `pagination` خواهد بود:

```javascript
{
  total: 125,
  page: 2,
  limit: 20,
  totalPages: 7,
  hasNextPage: true,
  hasPrevPage: true
}
```

---

#### 7. متد `populate(input)`
عملکرد `.populate()` مانگوس را داخل Aggregation Pipeline با `$lookup`، `$unwind` و `$map`/`$mergeObjects` پیاده‌سازی می‌کند.

**روش‌های استفاده:**
```javascript
// ۱. رشته جداشده با کاما
features.populate('role,profile');

// ۲. مسیر نقطه‌دار برای روابط تو در تو
features.populate('comments.author.role');

// ۳. آبجکت و آرایه به سبک Mongoose (با select و populate چندسطحی)
features.populate([
  { path: 'role', select: 'title permissions' },
  { path: 'profile', select: '-internalNotes' },
  {
    path: 'comments',
    select: 'text createdAt author',
    populate: {
      path: 'author',
      select: 'name avatar role',
      populate: { path: 'role', select: 'title' },
    },
  },
]);

// ۴. تعیین دستی ref یا نام کالکشن (اختیاری)
features.populate({
  path: 'assignee',
  ref: 'User',
  collection: 'app_users',
  isArray: false,
  select: 'name email',
});
```

همچنین پارامتر `req.query.populate` (مثل `?populate=role,comments.author`) به صورت خودکار خوانده و بدون تکرار با ورودی متد ادغام می‌شود.

**ویژگی‌های مهم نسخه ۲ در `populate`:**
- استفاده از نام واقعی کالکشن در دیتابیس (`registeredModel.collection.name`).
- **حذف همیشگی `forbiddenFields`** (مثل `password`) از تمامی داکیومنت‌های populateشده در تمام سطوح، **حتی زمانی که `select` مشخص نشده باشد**.
- بررسی دسترسی `allowedPopulate` برای نقش فعلی کاربر.
- پشتیبانی کامل از روابط سه‌سطحی و عمیق‌تر داخل آرایه‌ها، و حذف رفرنس‌های `null` (داکیومنت‌های حذف‌شده) از آرایه‌های populateشده.
- پرتاب `HandleERROR(..., 400)` در صورت نامعتبر بودن نام مدل.

---

#### 8. متد `addStage(stage)`
اضافه کردن هر مرحله دلخواه MongoDB Aggregation به پایپ‌لاین.

```javascript
features.addStage({
  $addFields: {
    fullName: { $concat: ['$firstName', ' ', '$lastName'] },
  },
});
```

---

#### 9. متد `execute(options)`
کوئری شمارش کل (`count`) و کوئری اصلی داده‌ها را به صورت **موازی (`Promise.all`)** اجرا می‌کند.

```javascript
const result = await features.execute({
  useCursor: false,       // اگر true باشد، به جای آرایه data یک Cursor برمی‌گرداند
  batchSize: 100,         // اندازه batch در حالت Cursor
  allowDiskUse: false,    // اجازه استفاده از دیسک برای عملیات سنگین
  maxTimeMS: 10000,       // محدودیت زمانی (میلی‌ثانیه) برای هر دو کوئری count و data
  readConcern: 'majority',// سطح Read Concern مانگودی‌بی
  collation: { locale: 'fa' }, // تنظیم Collation (مثلاً برای مرتب‌سازی فارسی)
  debug: false,           // اگر true باشد، پایپ‌لاین ساخته‌شده را لاگ می‌گیرد
});
```

**ساختار خروجی در حالت عادی (`useCursor: false`):**
```javascript
{
  success: true,
  count: 42,
  pagination: { // در صورت فراخوانی paginate()
    total: 42,
    page: 1,
    limit: 10,
    totalPages: 5,
    hasNextPage: true,
    hasPrevPage: false,
  },
  data: [ /* لیست داکیومنت‌ها */ ],
}
```

**ساختار خروجی در حالت Cursor (`useCursor: true`):**
```javascript
{
  success: true,
  count: 42,
  pagination: { /* ... */ },
  cursor: AggregationCursor, // قابل پیمایش با: for await (const doc of result.cursor) { ... }
}
```

---

### 🛡️ تنظیمات امنیتی

#### روش اول: فایل `security-config.js` در روت پروژه (بارگذاری خودکار)
```javascript
export const securityConfig = {
  // اپراتورهای مجاز از سمت URL کلاینت
  allowedOperators: [
    'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'nin', 'regex', 'exists', 'size', 'or', 'and'
  ],

  // فیلدهایی که در filter، sort، search، limitFields و تمام populateها مسدود هستند
  forbiddenFields: ['password', 'resetToken', 'refreshToken'],

  // حداکثر طول مجاز الگوی $regex از سمت کلاینت
  maxRegexLength: 100,

  // حداکثر تعداد مراحل مجاز در پایپ‌لاین
  maxPipelineStages: 50,

  // سطح دسترسی هر نقش
  accessLevels: {
    guest: { maxLimit: 20, allowedPopulate: [] },
    user: { maxLimit: 50, allowedPopulate: ['category', 'author'] },
    admin: { maxLimit: 1000, allowedPopulate: ['*'] },
    superAdmin: { maxLimit: 1000, allowedPopulate: ['*'] },
  },
};
```

#### روش دوم: تنظیم سراسری با کد (`ApiFeatures.configure`)
```javascript
import ApiFeatures from 'vanta-api';

ApiFeatures.configure({
  forbiddenFields: ['password', 'twoFactorSecret'],
  maxPipelineStages: 60,
  accessLevels: {
    guest: { maxLimit: 25, allowedPopulate: ['category'] },
  },
});
```

#### روش سوم: تنظیم اختصاصی برای یک روت (Per-Instance)
```javascript
const features = new ApiFeatures(Product, req.query, {
  role: req.user?.role || 'guest',
  config: {
    accessLevels: {
      guest: { maxLimit: 10, allowedPopulate: ['brand'] },
    },
  },
});
```

---

### 🔒 مکانیزم‌های امنیتی داخلی

1. **جلوگیری از NoSQL Injection:** کلیدهای شروع‌شده با `$` (مثل `$where`، `$accumulator`، `$function`) حذف می‌شوند و فقط اپراتورهای لیست `allowedOperators` پذیرفته می‌شوند.
2. **محافظت در برابر Prototype Pollution:** کلیدهای `__proto__`، `constructor` و `prototype` در تمام بخش‌های پکیج نادیده گرفته می‌شوند.
3. **محافظت کامل از فیلدهای حساس تو در تو:** اگر `'password'` در `forbiddenFields` باشد، مسیرهای `password`، `user.password`، `author.password` و `comments.author.password` در `filter()`، `sort()`، `search()` و `limitFields()` مسدود و در `populate()` حذف می‌شوند.
4. **محافظت در برابر ReDoS:** کوئری‌های `$regex` از نظر حداکثر طول (`maxRegexLength`)، معتبر بودن سینتکس و الگوهای مخرب (مثل `(a+)+`) بررسی می‌شوند و متد `search()` کاراکترهای خاص را Escape می‌کند.
5. **محافظت در برابر حملات سنگین روی دیتابیس:** اعمال `maxPipelineStages` و `maxTimeMS` روی هر دو کوئری شمارش و دریافت داده.
6. **مخفی‌سازی خطاهای داخلی در Production:** میدلور `catchError` در حالت `NODE_ENV=production` جزئیات خطاهای غیرعملیاتی `500` را به کاربر نمایش نمی‌دهد.

---

### 🧰 ابزارهای کمکی Express

#### `catchAsync(fn)`
کنترلرهای Express را پوشش می‌دهد و هم خطاهای `async` و هم خطاهای سنکرون را به `next(err)` ارسال می‌کند.

```javascript
import { catchAsync } from 'vanta-api';

app.get('/items', catchAsync(async (req, res) => {
  const data = await getItems();
  res.json({ success: true, data });
}));
```

#### `HandleERROR(message, statusCode)`
کلاس خطای عملیاتی با فیلدهای `statusCode`، `status` (`'fail'` برای 4xx و `'error'` برای 5xx) و `isOperational = true`.

```javascript
import { HandleERROR } from 'vanta-api';

if (!user) {
  throw new HandleERROR('کاربر یافت نشد', 404);
}
```

#### `catchError(err, req, res, next)`
میدلور مدیریت خطای سراسری Express که پاسخ `{ success: false, message }` برمی‌گرداند و در محیط `production` پیام خطاهای غیرعملیاتی ۵۰۰ را با `"Internal server error"` جایگزین می‌کند.

```javascript
import { catchError } from 'vanta-api';

app.use(catchError);
```

---

### 🧪 نمونه کامل واقعی

```javascript
import express from 'express';
import ApiFeatures, { catchAsync, catchError } from 'vanta-api';
import Post from './models/Post.js';

const app = express();

app.get('/api/posts', catchAsync(async (req, res) => {
  const features = new ApiFeatures(Post, req.query, {
    role: req.user?.role || 'guest',
  })
    .filter()
    .addManualFilters({ isPublished: true })
    .search(['title', 'summary', 'tags'])
    .sort()
    .paginate()
    .populate([
      { path: 'author', select: 'name avatar' },
      { path: 'comments', populate: { path: 'author', select: 'name' } },
    ])
    .limitFields('-__v');

  const { count, pagination, data } = await features.execute({
    allowDiskUse: true,
    maxTimeMS: 8000,
    collation: { locale: 'fa' },
  });

  res.status(200).json({
    success: true,
    count,
    pagination,
    data,
  });
}));

app.use(catchError);
```

---

### 🔄 راهنمای ارتقا از نسخه ۱ به ۲

- **تغییر پیش‌فرض `guest.allowedPopulate` از `["*"]` به `[]`:** برای امنیت پیش‌فرض، کاربران مهمان دیگر اجازه populate همه روابط را ندارند. اگر نیاز دارید مهمان بتواند رابطه‌ای را populate کند، آن را در `security-config.js` یا با `ApiFeatures.configure(...)` مجاز کنید.
- **خطای `400` برای مدل نامعتبر در `populate`:** به جای کرش ۵۰۰، یک `HandleERROR` با کد `400` پرتاب می‌شود.
- **یکسان‌سازی `maxPipelineStages` روی `50`:** در تمام فایل‌های پیش‌فرض و `execute()` هماهنگ شد.
- **افزودن `pagination` در خروجی `execute()`:** در صورت استفاده از `.paginate()`، آبجکت `pagination` در کنار `count` و `data` برگردانده می‌شود.
- **رفع مشکل لود `security-config.js` در ویندوز:** اگر قبلاً روی ویندوز فایل کانفیگ شما بی‌صدا نادیده گرفته می‌شد، در نسخه ۲ به درستی بارگذاری می‌شود.
