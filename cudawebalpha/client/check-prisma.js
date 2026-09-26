const path = require("path");
const fs = require("fs");
const Module = require("module");

console.log("=== Current working directory ===");
console.log(process.cwd());

console.log("\n=== Node module lookup paths ===");
console.log(Module._nodeModulePaths(process.cwd()));

console.log("\n=== Attempting to resolve @prisma/client ===");
try {
  const prismaPath = require.resolve("@prisma/client");
  console.log("Resolved @prisma/client at:", prismaPath);
} catch (err) {
  console.error("Cannot resolve @prisma/client:", err.message);
}

console.log("\n=== Checking .prisma/client folder ===");
// Check both standard location and pnpm location
const prismaDir1 = path.join(process.cwd(), "node_modules", ".prisma", "client");
const prismaDir2 = path.join(process.cwd(), "node_modules", "@prisma", "client", ".prisma", "client");

let prismaDir = null;
if (fs.existsSync(prismaDir1)) {
  prismaDir = prismaDir1;
  console.log(".prisma/client exists at (standard):", prismaDir);
} else if (fs.existsSync(prismaDir2)) {
  prismaDir = prismaDir2;
  console.log(".prisma/client exists at (pnpm):", prismaDir);
} else {
  // Try to find it via the resolved @prisma/client path
  try {
    const prismaClientPath = require.resolve("@prisma/client");
    const prismaClientDir = path.dirname(prismaClientPath);
    const possiblePrismaDir = path.join(prismaClientDir, ".prisma", "client");
    if (fs.existsSync(possiblePrismaDir)) {
      prismaDir = possiblePrismaDir;
      console.log(".prisma/client exists at (via resolve):", prismaDir);
    }
  } catch (e) {
    // ignore
  }
}

if (prismaDir) {
  const files = fs.readdirSync(prismaDir);
  console.log("Files inside .prisma/client:", files);
  if (files.includes("default.js")) {
    console.log("default.js exists ✅");
  } else {
    console.warn("default.js MISSING ❌");
  }
} else {
  // Try to find it via the resolved @prisma/client path
  // .prisma is a sibling of @prisma, not inside @prisma/client
  // Structure: node_modules/.prisma/client (sibling of node_modules/@prisma/client)
  try {
    const prismaClientPath = require.resolve("@prisma/client");
    const prismaClientDir = path.dirname(prismaClientPath); // @prisma/client directory
    const parentDir = path.dirname(prismaClientDir); // @prisma directory
    const nodeModulesDir = path.dirname(parentDir); // node_modules directory
    const possiblePrismaDir = path.join(nodeModulesDir, ".prisma", "client");
    if (fs.existsSync(possiblePrismaDir)) {
      prismaDir = possiblePrismaDir;
      console.log(".prisma/client found via resolved path at:", prismaDir);
      const files = fs.readdirSync(prismaDir);
      console.log("Files inside .prisma/client:", files);
      if (files.includes("default.js")) {
        console.log("default.js exists ✅");
      } else {
        console.warn("default.js MISSING ❌");
      }
    } else {
      console.warn(".prisma/client folder NOT found ❌");
      console.log("Checked at:", possiblePrismaDir);
    }
  } catch (e) {
    console.warn(".prisma/client folder NOT found ❌");
    console.log("Error checking:", e.message);
  }
}

console.log("\n=== Environment variables relevant to Prisma ===");
console.log("PRISMA_CLIENT_ENGINE_TYPE:", process.env.PRISMA_CLIENT_ENGINE_TYPE);
console.log("PRISMA_QUERY_ENGINE_BINARY:", process.env.PRISMA_QUERY_ENGINE_BINARY);
console.log("NODE_PATH:", process.env.NODE_PATH);
