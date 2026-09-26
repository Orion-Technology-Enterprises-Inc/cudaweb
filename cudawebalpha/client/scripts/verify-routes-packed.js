/**
 * Every route Next compiled must actually be inside app.asar.
 *
 * WHY THIS EXISTS
 * ---------------
 * `build.files` carried `"!**\/{test,tests,__tests__,spec,__mocks__}\/**"`, meant
 * to strip test suites out of node_modules. It matches ANY directory of those
 * names, anywhere - including this application's own route at
 * `app/api/llm/providers/test`, which compiles to
 * `.next/server/app/api/llm/providers/test/route.js`.
 *
 * So the endpoint API Manager calls to check a connection was absent from every
 * packaged build. It worked perfectly in development and answered 404 to every
 * user, and nothing in the build said a word about it: the build succeeded, the
 * app started, and one feature was simply gone.
 *
 * Next writes `app-paths-manifest.json` listing every route it built and the
 * file each lives in. Comparing that against what was packed turns a silent
 * omission into a failed build - the only place it can be caught cheaply. By
 * the time it is a bug report it looks like a broken feature, not a missing
 * file.
 */

const fs = require("fs");

/**
 * Paths inside an asar, read from its own header.
 *
 * The header is parsed here rather than shelling out to the `asar` CLI,
 * because asar is a transitive dependency of electron-builder and not one this
 * package declares - a verification step that disappears when a package
 * manager hoists differently is not a verification step. The format is fixed
 * and small: four little-endian uint32s, the last of which is the length of a
 * JSON directory tree.
 */
function asarEntries(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  try {
    const sizes = Buffer.alloc(16);
    fs.readSync(fd, sizes, 0, 16, 0);
    const headerLength = sizes.readUInt32LE(12);

    const header = Buffer.alloc(headerLength);
    fs.readSync(fd, header, 0, headerLength, 16);
    const tree = JSON.parse(header.toString("utf8"));

    const entries = new Set();
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files || {})) {
        const full = prefix ? `${prefix}/${name}` : name;
        if (child && child.files) walk(child, full);
        else entries.add(full);
      }
    };
    walk(tree, "");
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * @returns {{checked: number, missing: string[]}}
 */
function verifyRoutesPacked(asarPath, manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entries = asarEntries(asarPath);

  const missing = [];
  for (const [route, relative] of Object.entries(manifest)) {
    const wanted = ".next/server/" + String(relative).split("\\").join("/");
    if (!entries.has(wanted)) missing.push(route + "  ->  " + wanted);
  }
  return { checked: Object.keys(manifest).length, missing };
}

module.exports = { verifyRoutesPacked };

if (require.main === module) {
  const [asarPath, manifestPath] = process.argv.slice(2);
  if (!asarPath || !manifestPath) {
    console.error("usage: verify-routes-packed.js <app.asar> <app-paths-manifest.json>");
    process.exit(2);
  }
  const { checked, missing } = verifyRoutesPacked(asarPath, manifestPath);
  if (missing.length) {
    console.error(`[verify-routes] ${missing.length} of ${checked} routes are NOT in app.asar:`);
    for (const line of missing) console.error(`  ${line}`);
    process.exit(1);
  }
  console.log(`[verify-routes] all ${checked} routes present in app.asar`);
}
