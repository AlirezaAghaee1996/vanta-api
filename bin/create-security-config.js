// bin/create-security-config.js
import { existsSync, writeFileSync } from "fs";
import { join } from "path";

const configPath = join(
  process.env.INIT_CWD || process.cwd(),
  "security-config.js",
);

if (!existsSync(configPath)) {
  const defaultConfig = `// Vanta API v2 Security Configuration
export const securityConfig = {
  allowedOperators: [
    "eq", "ne", "gt", "gte", "lt", "lte", "in", "nin", "regex", "exists", "size", "or", "and"
  ],
  forbiddenFields: ["password"],
  maxRegexLength: 100,
  maxPipelineStages: 50,
  accessLevels: {
    guest: { maxLimit: 50, allowedPopulate: [] },
    user: { maxLimit: 100, allowedPopulate: ["*"] },
    admin: { maxLimit: 1000, allowedPopulate: ["*"] },
    superAdmin: { maxLimit: 1000, allowedPopulate: ["*"] }
  }
};
`;

  writeFileSync(configPath, defaultConfig);
  console.log(
    "Default security-config.js created in your project root. You can customize it as needed.",
  );
} else {
  console.log("security-config.js already exists. Using custom configuration.");
}
