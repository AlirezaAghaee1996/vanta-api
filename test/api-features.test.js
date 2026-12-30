import { jest } from "@jest/globals";
import ApiFeatures, {
  HandleERROR,
  catchAsync,
  catchError,
} from "../index.js";

class FakeObjectId {
  constructor(id) {
    this.id = String(id);
  }
  toString() {
    return this.id;
  }
  static isValid(id) {
    return typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
  }
}

function createSchema(paths = {}) {
  return {
    paths,
    path(name) {
      return paths[name] || null;
    },
  };
}

function createMockModels() {
  const roleSchema = createSchema({
    _id: { instance: "ObjectId" },
    title: { instance: "String" },
    password: { instance: "String" },
  });

  const profileSchema = createSchema({
    _id: { instance: "ObjectId" },
    bio: { instance: "String" },
  });

  const likeSchema = createSchema({
    _id: { instance: "ObjectId" },
    user: { instance: "ObjectId", options: { ref: "User" } },
  });

  const commentSchema = createSchema({
    _id: { instance: "ObjectId" },
    text: { instance: "String" },
    author: { instance: "ObjectId", options: { ref: "User" } },
    likes: {
      instance: "Array",
      caster: { instance: "ObjectId", options: { ref: "Like" } },
      options: { type: [{ ref: "Like" }] },
    },
  });

  const userSchema = createSchema({
    _id: { instance: "ObjectId" },
    name: { instance: "String" },
    email: { instance: "String" },
    password: { instance: "String" },
    zipCode: { instance: "String" },
    age: { instance: "Number" },
    active: { instance: "Boolean" },
    createdAt: { instance: "Date" },
    author: { instance: "ObjectId", options: { ref: "User" } },
    role: { instance: "ObjectId", options: { ref: "Role" } },
    profile: { instance: "ObjectId", options: { ref: "Profile" } },
    comments: {
      instance: "Array",
      caster: { instance: "ObjectId", options: { ref: "Comment" } },
      options: { type: [{ ref: "Comment" }] },
    },
  });

  const models = {};

  const makeModel = (modelName, schema, collectionName) => {
    const model = {
      modelName,
      schema,
      collection: { name: collectionName },
      base: { Types: { ObjectId: FakeObjectId } },
      db: { models },
      aggregate: jest.fn(),
    };
    models[modelName] = model;
    return model;
  };

  const Role = makeModel("Role", roleSchema, "app_roles");
  const Profile = makeModel("Profile", profileSchema, "profiles");
  const Like = makeModel("Like", likeSchema, "likes");
  const Comment = makeModel("Comment", commentSchema, "comments");
  const User = makeModel("User", userSchema, "users");

  return { User, Role, Profile, Comment, Like };
}

function createSilentLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function createMockAggregateChain(result) {
  const chain = {
    option: jest.fn().mockReturnThis(),
    collation: jest.fn().mockReturnThis(),
    allowDiskUse: jest.fn().mockReturnThis(),
    readConcern: jest.fn().mockReturnThis(),
    cursor: jest.fn().mockReturnValue({ _isCursor: true }),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

describe("Vanta API v2 - ApiFeatures", () => {
  let User;
  let logger;

  beforeEach(() => {
    ({ User } = createMockModels());
    logger = createSilentLogger();
  });

  describe("filter() and addManualFilters()", () => {
    test("parses bracket operators, schema-aware types, and preserves string codes", () => {
      const id = "507f1f77bcf86cd799439011";
      const features = new ApiFeatures(
        User,
        {
          "age[gte]": "18",
          "age[lt]": "30",
          zipCode: "12345",
          phone: "09123456789",
          active: "true",
          author: id,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        { role: "admin", logger },
      ).filter();

      const match = features.pipeline[0].$match;
      expect(match.age).toEqual({ $gte: 18, $lt: 30 });
      expect(match.zipCode).toBe("12345");
      expect(match.phone).toBe("09123456789");
      expect(match.active).toBe(true);
      expect(match.author).toBeInstanceOf(FakeObjectId);
      expect(match.author.toString()).toBe(id);
      expect(match.createdAt).toBeInstanceOf(Date);
    });

    test("wraps single value for $in and $nin into an array", () => {
      const features = new ApiFeatures(
        User,
        { "name[in]": "alice", "email[nin]": "a@b.com" },
        { role: "admin", logger },
      ).filter();

      expect(features.pipeline[0].$match).toEqual({
        name: { $in: ["alice"] },
        email: { $nin: ["a@b.com"] },
      });
    });

    test("preserves Date and RegExp in addManualFilters and works after filter()", () => {
      const now = new Date("2026-06-01T00:00:00.000Z");
      const rx = /^admin/i;

      const features = new ApiFeatures(
        User,
        { name: "ali" },
        { role: "admin", logger },
      )
        .filter()
        .addManualFilters({
          createdAt: { $gte: now },
          email: rx,
          password: "hashed-internal-check",
        });

      const match = features.pipeline[0].$match;
      expect(match.name).toBe("ali");
      expect(match.createdAt.$gte).toBe(now);
      expect(match.email).toBe(rx);
      expect(match.password).toBe("hashed-internal-check");
    });

    test("strips top-level and nested forbiddenFields from client query", () => {
      const features = new ApiFeatures(
        User,
        {
          password: "secret",
          "profile.password": "secret2",
          name: "john",
        },
        { role: "admin", logger },
      ).filter();

      expect(features.pipeline[0].$match).toEqual({ name: "john" });
    });

    test("rejects unsafe ReDoS or overly long regex patterns", () => {
      expect(() =>
        new ApiFeatures(
          User,
          { "name[regex]": "(a+)+$" },
          { role: "admin", logger },
        ).filter(),
      ).toThrow(HandleERROR);

      expect(() =>
        new ApiFeatures(
          User,
          { "name[regex]": "a".repeat(120) },
          { role: "admin", logger },
        ).filter(),
      ).toThrow(HandleERROR);
    });
  });

  describe("search() and sort()", () => {
    test("search escapes regex metacharacters and skips forbidden fields", () => {
      const features = new ApiFeatures(
        User,
        { q: "john.doe+1" },
        { role: "admin", logger },
      ).search(["name", "password", "user.password"]);

      expect(features.pipeline).toEqual([
        {
          $match: {
            $or: [{ name: { $regex: "john\\.doe\\+1", $options: "i" } }],
          },
        },
      ]);
    });

    test("sort blocks forbiddenFields including nested paths", () => {
      const features = new ApiFeatures(
        User,
        { sort: "-age,password,author.password,name" },
        { role: "admin", logger },
      ).sort();

      expect(features.pipeline).toEqual([{ $sort: { age: -1, name: 1 } }]);
    });
  });

  describe("limitFields()", () => {
    test("allows developer exclusion combined with client inclusion", () => {
      const features = new ApiFeatures(
        User,
        { fields: "name,email,password,author.password" },
        { role: "admin", logger },
      ).limitFields("-__v");

      expect(features.pipeline).toEqual([
        { $project: { name: 1, email: 1 } },
        { $unset: ["password"] },
      ]);
    });

    test("throws 400 when client mixes include and exclude", () => {
      expect(() =>
        new ApiFeatures(
          User,
          { fields: "name,-email" },
          { role: "admin", logger },
        ).limitFields(),
      ).toThrow(HandleERROR);
    });
  });

  describe("populate()", () => {
    test("splits comma-separated string input and uses real collection name", () => {
      const features = new ApiFeatures(
        User,
        {},
        { role: "admin", logger },
      ).populate("role,profile");

      const lookups = features.pipeline.filter((s) => "$lookup" in s);
      expect(lookups).toHaveLength(2);
      expect(lookups[0].$lookup.from).toBe("app_roles");
      expect(lookups[1].$lookup.from).toBe("profiles");

      // Always strips forbiddenFields even when select is omitted
      const unsets = features.pipeline.filter((s) => "$unset" in s);
      expect(unsets).toContainEqual({ $unset: ["role.password"] });
      expect(unsets).toContainEqual({ $unset: ["profile.password"] });
    });

    test("does not leak query.populate into nested string populate", () => {
      const features = new ApiFeatures(
        User,
        { populate: "profile" },
        { role: "admin", logger },
      ).populate([{ path: "comments", populate: "author" }]);

      const lookups = features.pipeline.filter((s) => "$lookup" in s);
      const localFields = lookups.map((s) => s.$lookup.localField);
      expect(localFields).toEqual(["comments", "comments.author", "profile"]);
    });

    test("handles deep 3-level nested populate inside arrays without dotted keys in $mergeObjects", () => {
      const features = new ApiFeatures(
        User,
        {},
        { role: "admin", logger },
      ).populate([
        {
          path: "comments",
          populate: {
            path: "author",
            populate: { path: "role", select: "title" },
          },
        },
      ]);

      const serialized = JSON.stringify(features.pipeline);
      expect(serialized).not.toContain('"author.role":');
      expect(serialized).toContain('"role":');
    });

    test("defers limitFields $project after populate when called before populate", () => {
      const features = new ApiFeatures(
        User,
        { fields: "name,role" },
        { role: "admin", logger },
      )
        .limitFields()
        .populate("role");

      const lookupIdx = features.pipeline.findIndex((s) => "$lookup" in s);
      const projectIdx = features.pipeline.findIndex((s) => "$project" in s);
      expect(lookupIdx).toBeGreaterThanOrEqual(0);
      expect(projectIdx).toBeGreaterThan(lookupIdx);
    });

    test("blocks populate for guest role by default", () => {
      const features = new ApiFeatures(
        User,
        { populate: "role" },
        { role: "guest", logger },
      ).populate();

      expect(features.pipeline).toEqual([]);
    });

    test("throws HandleERROR 400 when populate model does not exist", () => {
      expect(() =>
        new ApiFeatures(User, {}, { role: "admin", logger }).populate(
          "nonExistentModel",
        ),
      ).toThrow(HandleERROR);
    });
  });

  describe("paginate(), addStage(), and execute()", () => {
    test("runs count and data in parallel and returns pagination metadata", async () => {
      const countChain = createMockAggregateChain([{ total: 25 }]);
      const dataChain = createMockAggregateChain([{ name: "Alice" }]);

      User.aggregate
        .mockReturnValueOnce(countChain)
        .mockReturnValueOnce(dataChain);

      const features = new ApiFeatures(
        User,
        { page: "2", limit: "10" },
        { role: "user", logger },
      )
        .filter()
        .addStage({ $addFields: { computed: true } })
        .paginate();

      const res = await features.execute({
        allowDiskUse: true,
        collation: { locale: "fa" },
        maxTimeMS: 5000,
      });

      expect(res).toEqual({
        success: true,
        count: 25,
        pagination: {
          total: 25,
          page: 2,
          limit: 10,
          totalPages: 3,
          hasNextPage: true,
          hasPrevPage: true,
        },
        data: [{ name: "Alice" }],
      });

      expect(countChain.option).toHaveBeenCalledWith({ maxTimeMS: 5000 });
      expect(dataChain.option).toHaveBeenCalledWith({ maxTimeMS: 5000 });
      expect(dataChain.collation).toHaveBeenCalledWith({ locale: "fa" });
    });

    test("supports per-instance config override and cursor mode", async () => {
      const countChain = createMockAggregateChain([{ total: 3 }]);
      const dataChain = createMockAggregateChain([]);

      User.aggregate
        .mockReturnValueOnce(countChain)
        .mockReturnValueOnce(dataChain);

      const features = new ApiFeatures(
        User,
        { limit: "500" },
        {
          role: "guest",
          config: { accessLevels: { guest: { maxLimit: 15 } } },
          logger,
        },
      ).paginate();

      expect(features.pipeline).toEqual([{ $skip: 0 }, { $limit: 15 }]);

      const res = await features.execute({ useCursor: true, batchSize: 50 });
      expect(res.success).toBe(true);
      expect(res.count).toBe(3);
      expect(res.cursor).toEqual({ _isCursor: true });
      expect(dataChain.cursor).toHaveBeenCalledWith({ batchSize: 50 });
    });
  });

  describe("Express helpers", () => {
    test("catchAsync catches both async rejections and sync throws", async () => {
      const next = jest.fn();

      const syncHandler = catchAsync(() => {
        throw new Error("sync boom");
      });
      syncHandler({}, {}, next);
      await new Promise((r) => setImmediate(r));
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: "sync boom" }));

      const next2 = jest.fn();
      const asyncHandler = catchAsync(async () => {
        throw new Error("async boom");
      });
      asyncHandler({}, {}, next2);
      await new Promise((r) => setImmediate(r));
      expect(next2).toHaveBeenCalledWith(expect.objectContaining({ message: "async boom" }));
    });

    test("catchError hides non-operational 500 messages in production", () => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";

      const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };

      catchError(new Error("MongoServerError: secret detail"), {}, res, () => {});
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        message: "Internal server error",
      });

      const res2 = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      catchError(new HandleERROR("Bad input", 400), {}, res2, () => {});
      expect(res2.status).toHaveBeenCalledWith(400);
      expect(res2.json).toHaveBeenCalledWith({
        success: false,
        message: "Bad input",
      });

      process.env.NODE_ENV = prevEnv;
    });
  });
});
