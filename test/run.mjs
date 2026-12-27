import esbuild from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const testDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(testDir, "..");
const outDir = mkdtempSync(join(tmpdir(), "obsidian-frontmatter-test-"));
const outFile = join(outDir, "main.test.mjs");

const obsidianMockPlugin = {
  name: "obsidian-mock",
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({
      path: join(testDir, "obsidian-mock.ts"),
    }));
  },
};

try {
  await esbuild.build({
    entryPoints: [join(testDir, "main.test.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile: outFile,
    absWorkingDir: rootDir,
    plugins: [obsidianMockPlugin],
  });

  const result = spawnSync(process.execPath, ["--test", outFile], {
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
