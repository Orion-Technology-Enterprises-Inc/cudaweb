#!/usr/bin/env node
/**
 * Refresh the vendored llama.cpp GGUF converter in python/vendor/llama_cpp.
 *
 * cudaweb ships convert_hf_to_gguf.py and its conversion/ package so that GGUF
 * export works on a clean machine with no llama.cpp checkout and no network.
 * This script is how that copy is updated; nothing at runtime downloads it.
 *
 *   node scripts/vendor-llama-cpp-converter.mjs            # latest master
 *   node scripts/vendor-llama-cpp-converter.mjs <commit>   # a specific commit
 *
 * It verifies every file against the size GitHub reports, and refuses to leave a
 * half-written vendor directory behind: it stages into a temp dir and swaps.
 */

import { mkdir, rm, writeFile, rename, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "ggml-org/llama.cpp";
const CONCURRENCY = 10;

const here = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(here, "..");
const vendorDir = path.join(clientRoot, "python", "vendor", "llama_cpp");
const stagingDir = `${vendorDir}.staging`;

const ua = { "User-Agent": "cudaweb-vendor-script" };

async function api(url) {
  const res = await fetch(url, { headers: { ...ua, Accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}

async function raw(sha, filePath) {
  const url = `https://raw.githubusercontent.com/${REPO}/${sha}/${filePath}`;
  const res = await fetch(url, { headers: ua });
  if (!res.ok) throw new Error(`fetch ${res.status} for ${filePath}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Run tasks with a bounded number in flight, so 90 files do not open 90 sockets. */
async function pool(items, worker) {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      await worker(item);
    }
  });
  await Promise.all(runners);
}

async function main() {
  let sha = process.argv[2];
  if (!sha) {
    sha = (await api(`https://api.github.com/repos/${REPO}/commits/master`)).sha;
    console.log(`No commit given, using current master: ${sha}`);
  }

  const ggufPyproject = (await raw(sha, "gguf-py/pyproject.toml")).toString("utf8");
  const ggufVersion = ggufPyproject.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? "unknown";

  const listing = await api(
    `https://api.github.com/repos/${REPO}/contents/conversion?ref=${sha}`
  );
  const files = listing.filter((entry) => entry.type === "file");
  if (!files.length) throw new Error("conversion/ listed no files - has the layout changed?");

  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(path.join(stagingDir, "conversion"), { recursive: true });

  const entry = await raw(sha, "convert_hf_to_gguf.py");
  await writeFile(path.join(stagingDir, "convert_hf_to_gguf.py"), entry);

  await pool(files, async (file) => {
    const body = await raw(sha, `conversion/${file.name}`);
    if (body.length !== file.size) {
      throw new Error(`conversion/${file.name}: got ${body.length} bytes, expected ${file.size}`);
    }
    await writeFile(path.join(stagingDir, "conversion", file.name), body);
  });

  // gguf-py from the same commit, not the released `gguf` wheel.
  //
  // The converter and the library ship together and move together: master's
  // convert_hf_to_gguf.py references MODEL_ARCH members that the PyPI release
  // of the same version number does not have yet. Against the installed wheel
  // that surfaces as "Failed to load model module <arch>" warnings and a
  // handful of architectures silently missing from the supported list. The
  // converter puts its own gguf-py at the front of sys.path, so vendoring it
  // here makes the pair self-consistent regardless of the pinned wheel.
  const ggufListing = await api(
    `https://api.github.com/repos/${REPO}/contents/gguf-py/gguf?ref=${sha}`
  );
  const ggufFiles = ggufListing.filter((entry) => entry.type === "file");
  await mkdir(path.join(stagingDir, "gguf-py", "gguf"), { recursive: true });
  await pool(ggufFiles, async (file) => {
    const body = await raw(sha, `gguf-py/gguf/${file.name}`);
    if (body.length !== file.size) {
      throw new Error(`gguf-py/gguf/${file.name}: got ${body.length} bytes, expected ${file.size}`);
    }
    await writeFile(path.join(stagingDir, "gguf-py", "gguf", file.name), body);
  });
  await writeFile(
    path.join(stagingDir, "gguf-py", "pyproject.toml"),
    Buffer.from(ggufPyproject, "utf8")
  );

  await writeFile(
    path.join(stagingDir, "LICENSE.llama.cpp.txt"),
    await raw(sha, "LICENSE")
  );
  await writeFile(
    path.join(stagingDir, "VENDORED.txt"),
    `convert_hf_to_gguf.py and conversion/ are vendored verbatim from llama.cpp.

  repository: https://github.com/${REPO}
  commit:     ${sha}
  gguf-py:    ${ggufVersion} (vendored alongside, from the same commit)
  files:      convert_hf_to_gguf.py, conversion/, gguf-py/
  license:    MIT, see LICENSE.llama.cpp.txt

Why they are here: cudaweb used to expect the user to have cloned llama.cpp by
hand. Nothing in the installer created that clone, so GGUF export failed on
every clean machine with "llama.cpp converter not found". Shipping the converter
makes the export work offline, out of the box.

gguf-py is vendored too, not taken from the gguf wheel in requirements.txt. The
converter and the library move together, and master's converter reaches for
MODEL_ARCH members a same-numbered PyPI release does not have yet; the mismatch
shows up as "Failed to load model module <arch>" and a few architectures quietly
missing. convert_hf_to_gguf.py puts this directory ahead of site-packages, so
the pair here is always self-consistent.

Do not edit these files. To move to a newer llama.cpp:

  node scripts/vendor-llama-cpp-converter.mjs <commit-sha>
`
  );

  if (existsSync(vendorDir)) await rm(vendorDir, { recursive: true, force: true });
  await rename(stagingDir, vendorDir);

  const bytes = (await stat(path.join(vendorDir, "convert_hf_to_gguf.py"))).size;
  console.log(
    `Vendored llama.cpp ${sha.slice(0, 12)}: convert_hf_to_gguf.py (${bytes} bytes) ` +
      `+ ${files.length} conversion/ modules -> ${path.relative(clientRoot, vendorDir)}`
  );
}

main().catch(async (err) => {
  await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  console.error(`vendor-llama-cpp-converter failed: ${err.message}`);
  process.exit(1);
});
