import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import ApiFeatures, { HandleERROR } from "../index.js";

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

let mongoServer;
let Role;
let Profile;
let Like;
let Comment;
let User;
let seeded = {};

describe("Vanta API v2 - Real MongoDB Integration & Security Tests", () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());

    // Custom collection name 'app_roles' + forbidden 'password' field to test security
    const roleSchema = new mongoose.Schema(
      {
        title: String,
        level: Number,
        password: String,
      },
      { collection: "app_roles" },
    );

    const profileSchema = new mongoose.Schema({
      bio: String,
      internalNotes: String,
      password: String,
    });

    const likeSchema = new mongoose.Schema({
      label: String,
    });

    const commentSchema = new mongoose.Schema({
      text: String,
      author: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      likes: [{ type: mongoose.Schema.Types.ObjectId, ref: "Like" }],
    });

    const userSchema = new mongoose.Schema({
      name: String,
      email: String,
      password: String,
      zipCode: String,
      phone: String,
      age: Number,
      active: Boolean,
      isDeleted: Boolean,
      tags: [String],
      createdAt: Date,
      role: { type: mongoose.Schema.Types.ObjectId, ref: "Role" },
      profile: { type: mongoose.Schema.Types.ObjectId, ref: "Profile" },
      comments: [{ type: mongoose.Schema.Types.ObjectId, ref: "Comment" }],
    });

    Role = mongoose.models.Role || mongoose.model("Role", roleSchema);
    Profile =
      mongoose.models.Profile || mongoose.model("Profile", profileSchema);
    Like = mongoose.models.Like || mongoose.model("Like", likeSchema);
    Comment =
      mongoose.models.Comment || mongoose.model("Comment", commentSchema);
    User = mongoose.models.User || mongoose.model("User", userSchema);

    // Seed data
    const adminRole = await Role.create({
      title: "Admin",
      level: 10,
      password: "role-secret-password",
    });
    const memberRole = await Role.create({
      title: "Member",
      level: 1,
      password: "member-secret-password",
    });

    const p1 = await Profile.create({
      bio: "Backend engineer",
      internalNotes: "VIP",
      password: "profile-secret-password",
    });
    const p2 = await Profile.create({
      bio: "Frontend developer",
      internalNotes: "Standard",
      password: "profile-secret-2",
    });

    const like1 = await Like.create({ label: "thumbs_up" });
    const danglingLikeId = new mongoose.Types.ObjectId(); // non-existent doc

    const uBob = await User.create({
      name: "Bob",
      email: "bob@example.com",
      password: "bob-hashed-password",
      zipCode: "99999",
      phone: "09120000002",
      age: 35,
      active: false,
      isDeleted: false,
      tags: ["react", "css"],
      createdAt: new Date("2025-05-01T00:00:00.000Z"),
      role: memberRole._id,
      profile: p2._id,
      comments: [],
    });

    const c1 = await Comment.create({
      text: "Great API!",
      author: uBob._id,
      likes: [like1._id, danglingLikeId],
    });

    const uAli = await User.create({
      name: "Ali.R",
      email: "ali@example.com",
      password: "ali-hashed-password",
      zipCode: "12345",
      phone: "09123456789",
      age: 25,
      active: true,
      isDeleted: false,
      tags: ["node", "mongo", "api"],
      createdAt: new Date("2026-01-15T00:00:00.000Z"),
      role: adminRole._id,
      profile: p1._id,
      comments: [c1._id],
    });

    const uDeleted = await User.create({
      name: "Deleted User",
      email: "deleted@example.com",
      password: "deleted-password",
      zipCode: "00000",
      phone: "09129999999",
      age: 45,
      active: false,
      isDeleted: true,
      tags: [],
      createdAt: new Date("2024-01-01T00:00:00.000Z"),
      role: memberRole._id,
      profile: p2._id,
      comments: [],
    });

    seeded = { adminRole, memberRole, p1, p2, like1, c1, uAli, uBob, uDeleted };
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  test("filter() executes schema-aware ObjectId, String, Number, Date, $in, $size, and $regex on real MongoDB", async () => {
    const res = await new ApiFeatures(
      User,
      {
        role: seeded.adminRole._id.toString(),
        zipCode: "12345",
        phone: "09123456789",
        "age[gte]": "20",
        "age[lte]": "30",
        "tags[size]": "3",
        "name[in]": "Ali.R",
      },
      { role: "admin", logger: silentLogger },
    )
      .filter()
      .limitFields()
      .execute();

    expect(res.success).toBe(true);
    expect(res.count).toBe(1);
    expect(res.data).toHaveLength(1);
    expect(res.data[0].name).toBe("Ali.R");
    expect(res.data[0].password).toBeUndefined();
  });

  test("addManualFilters() cannot be overridden by client and preserves Date/RegExp/$or", async () => {
    // Client tries to request isDeleted=true, but backend enforces isDeleted=false
    const res = await new ApiFeatures(
      User,
      { isDeleted: "true" },
      { role: "admin", logger: silentLogger },
    )
      .filter()
      .addManualFilters({
        isDeleted: false,
        createdAt: { $gte: new Date("2025-01-01T00:00:00.000Z") },
        email: /@example\.com$/i,
        or: [{ active: true }, { age: { $gte: 30 } }],
      })
      .sort()
      .execute();

    expect(res.count).toBe(2);
    const names = res.data.map((u) => u.name).sort();
    expect(names).toEqual(["Ali.R", "Bob"]);
  });

  test("search(), sort(), paginate(), and collation work end-to-end on real MongoDB", async () => {
    const searchRes = await new ApiFeatures(
      User,
      { q: "ali.r" },
      { role: "admin", logger: silentLogger },
    )
      .search(["name", "email"])
      .limitFields()
      .execute();

    expect(searchRes.count).toBe(1);
    expect(searchRes.data[0].email).toBe("ali@example.com");

    const pageRes = await new ApiFeatures(
      User,
      { sort: "-age", page: "1", limit: "2" },
      { role: "admin", logger: silentLogger },
    )
      .filter()
      .sort()
      .paginate()
      .limitFields("name,age")
      .execute({ collation: { locale: "en", strength: 2 } });

    expect(pageRes.count).toBe(3);
    expect(pageRes.pagination).toEqual({
      total: 3,
      page: 1,
      limit: 2,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });
    expect(pageRes.data.map((u) => u.age)).toEqual([45, 35]);
    expect(pageRes.data[0].password).toBeUndefined();
  });

  test("useCursor: true streams real documents from MongoDB", async () => {
    const res = await new ApiFeatures(
      User,
      { sort: "age" },
      { role: "admin", logger: silentLogger },
    )
      .filter()
      .addManualFilters({ isDeleted: false })
      .sort()
      .limitFields("name")
      .execute({ useCursor: true, batchSize: 1 });

    expect(res.count).toBe(2);
    const streamed = [];
    for await (const doc of res.cursor) {
      streamed.push(doc.name);
    }
    expect(streamed).toEqual(["Ali.R", "Bob"]);
  });

  test("populate() resolves custom collection, deep 3-level array nesting, filters dangling refs, and strips forbiddenFields everywhere", async () => {
    const res = await new ApiFeatures(
      User,
      { name: "Ali.R" },
      { role: "admin", logger: silentLogger },
    )
      .filter()
      .limitFields("name,role,profile,comments")
      .populate([
        { path: "role" }, // NO select — must still strip role.password!
        { path: "profile", select: "-internalNotes" },
        {
          path: "comments",
          populate: [
            {
              path: "author",
              populate: { path: "role" }, // 3-level nested inside array!
            },
            { path: "likes" },
          ],
        },
      ])
      .execute();

    expect(res.count).toBe(1);
    const user = res.data[0];

    // Root user forbidden field stripped
    expect(user.password).toBeUndefined();

    // Custom collection 'app_roles' populated & password stripped even without select
    expect(user.role.title).toBe("Admin");
    expect(user.role.password).toBeUndefined();

    // Exclude select on profile worked & password stripped
    expect(user.profile.bio).toBe("Backend engineer");
    expect(user.profile.internalNotes).toBeUndefined();
    expect(user.profile.password).toBeUndefined();

    // Deep 3-level nested populate inside array: comments -> author -> role
    expect(user.comments).toHaveLength(1);
    expect(user.comments[0].text).toBe("Great API!");
    expect(user.comments[0].author.name).toBe("Bob");
    expect(user.comments[0].author.password).toBeUndefined();
    expect(user.comments[0].author.role.title).toBe("Member");
    expect(user.comments[0].author.role.password).toBeUndefined();

    // Dangling deleted Like ref filtered out cleanly (no nulls)
    expect(user.comments[0].likes).toHaveLength(1);
    expect(user.comments[0].likes[0].label).toBe("thumbs_up");
  });

  test("security: blocks NoSQL injection, ReDoS, guest populate, and forbidden sort/filter", async () => {
    // 1. $where and password filter are stripped; guest cannot populate
    const res = await new ApiFeatures(
      User,
      {
        $where: "this.age > 0",
        password: "ali-hashed-password",
        "role.password": "role-secret-password",
        sort: "password",
        populate: "role",
        fields: "name,password",
      },
      { role: "guest", logger: silentLogger },
    )
      .filter()
      .sort()
      .populate()
      .limitFields()
      .execute();

    expect(res.count).toBe(3);
    for (const doc of res.data) {
      expect(doc.password).toBeUndefined();
      // Guest populate was blocked so role was not expanded into an object
      expect(doc.role).toBeUndefined();
    }

    // 2. ReDoS regex rejected before ever hitting MongoDB
    expect(() =>
      new ApiFeatures(
        User,
        { "name[regex]": "(a+)+$" },
        { role: "guest", logger: silentLogger },
      ).filter(),
    ).toThrow(HandleERROR);
  });
});
