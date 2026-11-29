// Copies static assets into the standalone server bundle after `next build`
// (Next.js leaves these to a CDN by default). Cross-platform; no shell `cp`.
import { cpSync, existsSync } from "node:fs";

const out = ".next/standalone";
if (!existsSync(out)) {
  console.error("No .next/standalone output found — run `next build` first.");
  process.exit(1);
}
cpSync(".next/static", `${out}/.next/static`, { recursive: true });
if (existsSync("public")) cpSync("public", `${out}/public`, { recursive: true });
console.log("Standalone bundle ready: node .next/standalone/server.js");
