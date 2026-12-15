#!/usr/bin/env node
/**
 * Starts the exact artifact a deployment runs: Next.js's `output: "standalone"`
 * server. `next start` is deliberately not used here, because the deployed
 * process is `node .next/standalone/apps/web/server.js`; testing the same entry
 * point keeps the production CSP suite honest.
 *
 * Next does not copy `public/` or `.next/static/` into the standalone tree (a
 * container build does that step with `COPY`). We do it here before spawning,
 * which is exactly the gap the audit (F2/F3) called out.
 *
 * Usage:
 *   node scripts/start-standalone.mjs            # build, copy, start
 *   PLAYWRIGHT_SKIP_BUILD=1 node scripts/start-standalone.mjs
 *
 * Environment:
 *   PLAYWRIGHT_PROD_PORT      port to bind (default 3101)
 *   PLAYWRIGHT_PROD_HOSTNAME  host to bind (default 127.0.0.1)
 *   NEXT_PUBLIC_API_URL       build-time API origin (must be set before build)
 *   PLAYWRIGHT_SKIP_BUILD     "1" to reuse an existing build
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const webDir = join(repoRoot, "apps/web");
const standaloneRoot = join(webDir, ".next/standalone");
const serverEntry = join(standaloneRoot, "apps/web/server.js");
const port = process.env.PLAYWRIGHT_PROD_PORT ?? "3101";
const hostname = process.env.PLAYWRIGHT_PROD_HOSTNAME ?? "127.0.0.1";

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      ...options,
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`${command} exited with signal ${signal}`));
        return;
      }
      resolvePromise(code ?? 1);
    });
  });
}

async function build() {
  if (process.env.PLAYWRIGHT_SKIP_BUILD === "1") {
    console.log("[standalone] PLAYWRIGHT_SKIP_BUILD=1 — reusing existing build");
    return;
  }
  console.log("[standalone] building the web app");
  const code = await run(
    "npm",
    ["--workspace", "@clutchd/web", "run", "build"],
    { cwd: repoRoot },
  );
  if (code !== 0) {
    throw new Error(`next build failed with exit code ${code}`);
  }
}

async function copyRuntimeAssets() {
  if (!existsSync(serverEntry)) {
    throw new Error(
      `standalone server not found at ${serverEntry}. ` +
        "Ensure apps/web/next.config.ts sets output: \"standalone\" and the build succeeded.",
    );
  }

  const standaloneWeb = dirname(serverEntry);

  // `next build` emits static chunks beside the app, not inside the standalone
  // tree. Without this copy every /_next/static request 404s.
  const staticTarget = join(standaloneWeb, ".next/static");
  await rm(staticTarget, { recursive: true, force: true });
  await cp(join(webDir, ".next/static"), staticTarget, { recursive: true });

  // `public/` is served from the process working directory at runtime.
  const publicSource = join(webDir, "public");
  const publicTarget = join(standaloneWeb, "public");
  if (existsSync(publicSource)) {
    await rm(publicTarget, { recursive: true, force: true });
    await cp(publicSource, publicTarget, { recursive: true });
  }

  console.log("[standalone] copied .next/static and public into the standalone tree");
}

async function main() {
  await build();
  await copyRuntimeAssets();

  console.log(`[standalone] starting ${serverEntry} on ${hostname}:${port}`);
  const child = spawn(process.execPath, [serverEntry], {
    cwd: dirname(serverEntry),
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: port,
      HOSTNAME: hostname,
    },
  });

  const forward = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => forward(signal));
  }
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

main().catch((error) => {
  console.error(
    `[standalone] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
