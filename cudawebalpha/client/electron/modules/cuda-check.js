/**
 * NVIDIA driver / CUDA capability detection, and guided driver install.
 *
 * What cudaweb actually needs
 * --------------------------
 * The NVIDIA **driver**. Not the CUDA Toolkit.
 *
 * PyTorch's cu129 wheels bundle their own CUDA runtime, so a machine with a
 * recent driver runs cudaweb without nvcc, without CUDA_HOME, and without the
 * 3-4 GB toolkit installed. The toolkit only matters if someone later builds
 * flash-attn from source, which is opt-in.
 *
 * Getting this wrong in either direction is expensive: telling users to
 * install the toolkit wastes gigabytes, and letting them proceed on an ancient
 * driver produces a CUDA error deep inside the first training run.
 *
 * Driver floor
 * ------------
 * CUDA has minor-version compatibility inside a major version: a build against
 * 12.9 runs on any driver that supports 12.x, i.e. r525+. Blackwell (RTX 50xx,
 * sm_120) is the exception - it needs r570+ because the architecture did not
 * exist before then.
 */

const { execFile } = require("child_process");
const { promisify } = require("util");
const path = require("path");
const fs = require("fs");
const os = require("os");

const execFileAsync = promisify(execFile);

// Hard minimum for the CUDA 12.x runtime we ship.
const MIN_DRIVER = 525;
// Recommended, and required for Blackwell.
const RECOMMENDED_DRIVER = 570;
// Compute capability below which there is no usable tensor-core path.
const MIN_COMPUTE_CAPABILITY = 7.5;

const NVIDIA_DOWNLOAD_PAGE = "https://www.nvidia.com/Download/index.aspx";

/**
 * Locate nvidia-smi.
 *
 * Getting this wrong is how cudaweb told people with a working card that they
 * had no driver, so every known location is tried before concluding anything:
 *
 *   Sysnative - the un-redirected view of System32. A 32-bit process on 64-bit
 *               Windows has System32 rewritten to SysWOW64 by the File System
 *               Redirector, and nvidia-smi.exe lives only in the real
 *               System32. That is precisely the bug the old NSIS probe had: it
 *               reported "no NVIDIA driver" on every 64-bit machine and then
 *               offered to continue without a GPU.
 *   System32  - correct for a 64-bit process, which Electron is.
 *   NVSMI     - where older driver packages put it.
 *   PATH      - last resort.
 */
function nvidiaSmiCandidates() {
  if (process.platform !== "win32") return ["nvidia-smi"];

  const win = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const programFiles =
    process.env.ProgramW6432 || process.env.ProgramFiles || "C:\\Program Files";

  return [
    path.join(win, "Sysnative", "nvidia-smi.exe"),
    path.join(win, "System32", "nvidia-smi.exe"),
    path.join(programFiles, "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe"),
    "nvidia-smi",
  ];
}

function nvidiaSmiPath() {
  for (const candidate of nvidiaSmiCandidates()) {
    // The bare name has no directory to test; let execFile resolve it on PATH.
    if (!candidate.includes(path.sep)) return candidate;
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {
      /* unreadable path - try the next candidate */
    }
  }
  return "nvidia-smi";
}

/**
 * Is an NVIDIA display driver installed?
 *
 * nvcuda.dll ships with the driver, not with the CUDA Toolkit, so it is the
 * cheapest positive evidence available - no process spawn, so nothing to time
 * out. Used only to contradict a failed nvidia-smi probe, never to claim a
 * usable GPU on its own: the file says a driver exists, not that a card is
 * present or new enough.
 */
function driverLibraryPresent() {
  if (process.platform !== "win32") return false;
  const win = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  for (const dir of ["Sysnative", "System32"]) {
    try {
      if (fs.existsSync(path.join(win, dir, "nvcuda.dll"))) return true;
    } catch (_) {
      /* unreadable - try the next */
    }
  }
  return false;
}

/**
 * Probe the driver and GPUs.
 *
 * Never throws - a machine with no NVIDIA hardware is a supported
 * configuration (it can still drive a remote cudawebDC cluster), so "no GPU"
 * is a result, not an error.
 *
 * @returns {Promise<Object>} detection result
 */
async function detectCuda() {
  const result = {
    hasDriver: false,
    driverVersion: null,
    driverMajor: 0,
    cudaVersion: null,
    gpus: [],
    // verdict: 'ok' | 'unknown' | 'no-driver' | 'driver-too-old' | 'gpu-too-old'
    //          | 'no-gpu'. 'unknown' means the probe was inconclusive rather
    //          than negative, and must never drive a warning at the user.
    verdict: "no-driver",
    canTrainLocally: false,
    message: "",
    downloadUrl: NVIDIA_DOWNLOAD_PAGE,
  };

  // Probed twice before concluding anything. The first launch after an install
  // competes with the installer's own disk activity and with the driver
  // service starting up, and a timeout there is indistinguishable from "no
  // GPU" - which is how a machine with a working card gets told it has none
  // and offered the "continue without" prompt. The second attempt is given
  // considerably longer.
  const probe = (timeout) =>
    execFileAsync(
      nvidiaSmiPath(),
      [
        "--query-gpu=name,driver_version,memory.total,compute_cap",
        "--format=csv,noheader,nounits",
      ],
      { timeout, windowsHide: true }
    );

  let stdout;
  try {
    const res = await probe(8000);
    stdout = res.stdout;
  } catch (first) {
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const res = await probe(20000);
      stdout = res.stdout;
      console.log("[CUDA] nvidia-smi succeeded on retry after:", first.message);
    } catch (err) {
      result.probeError = err.message;

      // A failed probe is not proof there is no driver.
      //
      // nvcuda.dll is installed by the NVIDIA display driver itself, so its
      // presence contradicts "no driver" no matter what nvidia-smi did. The
      // first launch after an install is exactly when the probe is least
      // reliable - bootstrap is downloading and installing the Python runtime,
      // the disk is saturated, and nvidia-smi can miss an 8-second window on a
      // machine whose GPU is perfectly fine. Declaring "no driver" there is
      // how a working card gets told local fine-tuning is unavailable.
      if (driverLibraryPresent()) {
        result.verdict = "unknown";
        result.hasDriver = true;
        result.message =
          "An NVIDIA driver is installed, but querying it did not complete in " +
          "time. This is usually first-run disk contention; it will be " +
          "re-checked on the next launch.";
        return result;
      }

      result.verdict = "no-driver";
      result.message =
        "No NVIDIA driver detected. cudaweb can connect to a cudawebDC cluster, " +
        "but local fine-tuning and local inference need an NVIDIA GPU with a " +
        "current driver.";
      return result;
    }
  }

  for (const line of String(stdout).trim().split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length < 2) continue;
    const [name, driverVersion, memTotalMb, computeCap] = parts;
    result.hasDriver = true;
    result.driverVersion = driverVersion;
    result.driverMajor = parseInt(String(driverVersion).split(".")[0], 10) || 0;
    result.gpus.push({
      name,
      vramTotal: (parseFloat(memTotalMb) || 0) * 1024 * 1024,
      computeCapability: parseFloat(computeCap) || 0,
    });
  }

  if (result.gpus.length === 0) {
    result.verdict = "no-gpu";
    result.message =
      "An NVIDIA driver is installed but no GPU is visible. If this is a " +
      "laptop with switchable graphics, check that the NVIDIA GPU is enabled.";
    return result;
  }

  // Driver's maximum supported CUDA API level - useful context in the UI.
  try {
    const { stdout: smiHeader } = await execFileAsync(nvidiaSmiPath(), [], {
      timeout: 8000,
      windowsHide: true,
    });
    const m = smiHeader.match(/CUDA Version:\s*([\d.]+)/);
    if (m) result.cudaVersion = m[1];
  } catch (_) {
    // Non-fatal; the query above already succeeded.
  }

  const best = Math.max(...result.gpus.map((g) => g.computeCapability));
  const isBlackwell = best >= 10.0;

  if (result.driverMajor < MIN_DRIVER) {
    result.verdict = "driver-too-old";
    result.message =
      `NVIDIA driver ${result.driverVersion} is below the minimum ${MIN_DRIVER} ` +
      `required by the CUDA runtime cudaweb ships. Update the driver to continue.`;
  } else if (isBlackwell && result.driverMajor < RECOMMENDED_DRIVER) {
    result.verdict = "driver-too-old";
    result.message =
      `This GPU is Blackwell-class (compute ${best}), which needs driver ` +
      `${RECOMMENDED_DRIVER} or newer. You have ${result.driverVersion}.`;
  } else if (best < MIN_COMPUTE_CAPABILITY) {
    result.verdict = "gpu-too-old";
    result.message =
      `GPU compute capability ${best} is below the ${MIN_COMPUTE_CAPABILITY} ` +
      `minimum. This card predates the tensor-core path cudaweb relies on.`;
  } else {
    result.verdict = "ok";
    result.canTrainLocally = true;
    const vramGb =
      result.gpus.reduce((a, g) => a + g.vramTotal, 0) / 1024 ** 3;
    result.message =
      `${result.gpus.length} NVIDIA GPU(s), driver ${result.driverVersion}, ` +
      `${vramGb.toFixed(1)} GB VRAM.`;
    if (result.driverMajor < RECOMMENDED_DRIVER) {
      result.message +=
        ` Driver ${RECOMMENDED_DRIVER}+ is recommended but not required for this card.`;
    }
  }

  return result;
}

/**
 * Open NVIDIA's driver download page.
 *
 * Deliberately NOT a silent background install. A display driver install
 * needs elevation, can blank the screen partway through, sometimes requires a
 * reboot, and can leave a machine without video if it goes wrong. Downloading
 * a multi-hundred-MB executable and running it unattended on someone's
 * workstation is not a reasonable thing for an app to do on its own - the user
 * runs NVIDIA's installer, having seen what it is.
 */
async function openDriverDownload() {
  const { shell } = require("electron");
  await shell.openExternal(NVIDIA_DOWNLOAD_PAGE);
  return { opened: true, url: NVIDIA_DOWNLOAD_PAGE };
}

/**
 * One-line summary for logs and the system-info panel.
 */
function summarize(detection) {
  if (!detection.hasDriver) return "no NVIDIA driver";
  const names = detection.gpus.map((g) => g.name).join(", ");
  return `${names} (driver ${detection.driverVersion}, verdict ${detection.verdict})`;
}


// ---------------------------------------------------------------------------
// Driver download
// ---------------------------------------------------------------------------

const https = require("https");
const { spawn } = require("child_process");

// NVIDIA's public driver services.
//
// DriverManualLookup wants three ids: psid (product series), pfid (the
// specific product) and osID. The previous revision hardcoded
// psid=127&pfid=1005&osID=135 and described it as "the GeForce line". It is
// not - those identify one particular notebook card on Windows 11, so a
// desktop card, an RTX A-series workstation card, or a Windows 10 machine was
// offered a driver built for something else. lookupValueSearch publishes the
// real tables, so the ids are resolved from the GPU this machine actually has.
const NVIDIA_SERVICE =
  "https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/" +
  "AjaxDriverService.php";
const NVIDIA_LOOKUP_VALUES = "https://www.nvidia.com/Download/API/lookupValueSearch.aspx";

// Used only when the hardware-specific lookup cannot be resolved: the current
// GeForce Game Ready build for Windows 11 64-bit.
const FALLBACK_IDS = { psid: 127, pfid: 1005, osID: 135 };

function driverLookupUrl({ psid, pfid, osID }) {
  return (
    `${NVIDIA_SERVICE}?func=DriverManualLookup` +
    `&psid=${psid}&pfid=${pfid}&osID=${osID}` +
    "&languageCode=1033&isWHQL=1&dch=1&sort1=0&numberOfResults=1"
  );
}

function httpsGetText(url, timeoutMs = 20000, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("too many redirects"));
    const req = https.get(
      url,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json, text/xml" } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(httpsGetText(res.headers.location, timeoutMs, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`lookup returned HTTP ${res.statusCode}`));
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve(body));
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`lookup timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
  });
}

async function httpsGetJson(url, timeoutMs = 20000) {
  const body = await httpsGetText(url, timeoutMs);
  try {
    return JSON.parse(body);
  } catch (err) {
    throw new Error(`lookup returned invalid JSON: ${err.message}`);
  }
}

/**
 * Parse a lookupValueSearch document.
 *
 * Entries are <LookupValue ...><Name>..</Name><Value>..</Value>, with the
 * attributes in no fixed order, ParentID present on some tables only, and the
 * elements spread across lines - so this reads each element rather than
 * assuming a single-line layout.
 */
function parseLookupValues(xml) {
  const out = [];
  const re = /<LookupValue\b([^>]*)>([\s\S]*?)<\/LookupValue>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const name = (inner.match(/<Name>([\s\S]*?)<\/Name>/) || [])[1];
    const value = (inner.match(/<Value>([\s\S]*?)<\/Value>/) || [])[1];
    if (!name || !value) continue;
    const parent = (attrs.match(/ParentID="(\d+)"/) || [])[1];
    out.push({
      name: name.trim(),
      value: parseInt(value, 10),
      parentId: parent ? parseInt(parent, 10) : null,
    });
  }
  return out;
}

/** Windows build 22000 is the 11 boundary; below it the OS is 10. */
function windowsOsName() {
  const release = os.release() || "";
  const build = parseInt(release.split(".")[2], 10) || 0;
  const sixtyFour = process.arch === "x64" || process.arch === "arm64";
  if (build >= 22000) return "Windows 11";
  return sixtyFour ? "Windows 10 64-bit" : "Windows 10 32-bit";
}

async function resolveOsId() {
  const wanted = windowsOsName();
  const values = parseLookupValues(await httpsGetText(`${NVIDIA_LOOKUP_VALUES}?TypeID=4`));
  const hit = values.find((v) => v.name.toLowerCase() === wanted.toLowerCase());
  return hit ? hit.value : FALLBACK_IDS.osID;
}

/**
 * Resolve psid/pfid for the card actually installed.
 *
 * nvidia-smi reports "NVIDIA GeForce RTX 4050 Laptop GPU"; NVIDIA's table
 * calls the same card "GeForce RTX 4050 Laptop GPU". Exact match after
 * stripping the vendor prefix, then a token-overlap match so a small naming
 * difference degrades to a near neighbour in the same series rather than to a
 * completely unrelated card.
 */
async function resolveProductIds(gpuName) {
  if (!gpuName) return null;

  // Both sides get the same treatment. NVIDIA's own table is inconsistent
  // about the vendor prefix - "GeForce RTX 4050 Laptop GPU" but "NVIDIA RTX
  // A4000" and "NVIDIA TITAN RTX" - so normalising only the probe made every
  // prefixed entry miss and fall back to a generic GeForce driver, which is
  // the wrong driver for a workstation card.
  const normalise = (value) =>
    String(value)
      .replace(/^NVIDIA\s+/i, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const cleaned = normalise(gpuName);

  const products = parseLookupValues(
    await httpsGetText(`${NVIDIA_LOOKUP_VALUES}?TypeID=3`)
  ).filter((p) => p.parentId != null);

  const exact = products.find((p) => normalise(p.name) === cleaned);
  if (exact) return { psid: exact.parentId, pfid: exact.value, product: exact.name };

  const wanted = new Set(cleaned.split(" ").filter(Boolean));
  let best = null;
  let bestScore = 0;
  for (const p of products) {
    const tokens = normalise(p.name).split(" ").filter(Boolean);
    let score = 0;
    for (const t of tokens) if (wanted.has(t)) score += 1;
    // Penalise entries carrying tokens the card does not have, so a plain
    // "RTX 4050" does not lose to "RTX 4050 Ti Max-Q".
    score -= Math.abs(tokens.length - wanted.size) * 0.25;
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }

  // Two shared tokens is the floor: "geforce rtx" alone matches half the
  // catalogue, and a confident wrong answer is worse than admitting the card
  // was not found and using the generic query.
  if (best && bestScore >= 2) {
    return { psid: best.parentId, pfid: best.value, product: best.name };
  }
  return null;
}

/**
 * The current driver for this machine's GPU and OS.
 *
 * @param {Object} [detection] result from detectCuda(); its GPU name drives
 *        the lookup. Without it, or when the card cannot be identified, this
 *        falls back to the generic GeForce/Windows 11 query rather than
 *        failing - a slightly-generic driver offer beats no way forward.
 * @returns {Promise<{version:string, url:string, name:string, releaseDate:string, matchedProduct:string|null}>}
 */
async function getLatestDriverInfo(detection = null) {
  const gpuName =
    detection && detection.gpus && detection.gpus[0] && detection.gpus[0].name;

  let ids = { ...FALLBACK_IDS };
  let matchedProduct = null;

  try {
    const [product, osID] = await Promise.all([
      resolveProductIds(gpuName).catch(() => null),
      resolveOsId().catch(() => FALLBACK_IDS.osID),
    ]);
    if (product) {
      ids = { psid: product.psid, pfid: product.pfid, osID };
      matchedProduct = product.product;
    } else {
      ids = { ...FALLBACK_IDS, osID };
    }
  } catch (_) {
    // Keep the fallback ids.
  }

  const data = await httpsGetJson(driverLookupUrl(ids));
  const entry =
    (data && data.IDS && data.IDS[0] && data.IDS[0].downloadInfo) || null;
  if (!entry || !entry.DownloadURL) {
    throw new Error("NVIDIA lookup returned no download for this GPU and OS");
  }
  return {
    version: entry.Version,
    url: entry.DownloadURL,
    name: decodeURIComponent(entry.Name || "NVIDIA Driver"),
    releaseDate: entry.ReleaseDateTime || "",
    matchedProduct,
  };
}

/**
 * Download the driver installer to the temp directory.
 *
 * Roughly 700 MB - 1 GB, so onProgress is called with
 * {received, total, percent} for a real progress bar. Resolves with the
 * downloaded path; the caller decides whether to run it.
 */
function downloadDriver(info, onProgress, signal) {
  const dest = path.join(os.tmpdir(), `cudaweb-nvidia-${info.version}.exe`);

  return new Promise((resolve, reject) => {
    // Already fetched and non-trivially sized - reuse it rather than pulling
    // another gigabyte.
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100 * 1024 * 1024) {
      return resolve({ path: dest, cached: true, version: info.version });
    }

    const partial = `${dest}.part`;
    const file = fs.createWriteStream(partial);
    let received = 0;

    const cleanup = () => {
      file.close(() => fs.existsSync(partial) && fs.unlinkSync(partial));
    };

    const get = (url, redirects = 0) => {
      if (redirects > 5) {
        cleanup();
        return reject(new Error("too many redirects fetching the driver"));
      }
      const req = https.get(url, { headers: { "User-Agent": "Mozilla/5.0" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return get(res.headers.location, redirects + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          cleanup();
          return reject(new Error(`download returned HTTP ${res.statusCode}`));
        }

        const total = parseInt(res.headers["content-length"] || "0", 10);
        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress) {
            onProgress({
              received,
              total,
              percent: total ? (received / total) * 100 : 0,
            });
          }
        });
        res.pipe(file);
        file.on("finish", () =>
          file.close(() => {
            fs.renameSync(partial, dest);
            resolve({ path: dest, cached: false, version: info.version });
          })
        );
      });

      req.on("error", (err) => {
        cleanup();
        reject(err);
      });

      if (signal) {
        signal.addEventListener("abort", () => {
          req.destroy();
          cleanup();
          reject(new Error("download cancelled"));
        }, { once: true });
      }
    };

    get(info.url);
  });
}

/**
 * Launch NVIDIA's installer.
 *
 * Deliberately NOT silent (`/s`). A display-driver install can blank the
 * screen, wants elevation, and frequently asks for a reboot; doing that
 * unattended behind a user's back risks leaving a machine with no video. We
 * hand them NVIDIA's own installer with its own UI and consent prompts, and
 * detach so cudaweb closing does not kill it mid-install.
 */
function runDriverInstaller(installerPath) {
  if (!fs.existsSync(installerPath)) {
    throw new Error(`installer not found at ${installerPath}`);
  }
  const child = spawn(installerPath, [], { detached: true, stdio: "ignore" });
  child.unref();
  return { launched: true, path: installerPath };
}

/**
 * End-to-end: look up, download, launch. Progress is reported through
 * onProgress so the renderer can show a bar.
 */
async function fetchAndRunLatestDriver(onProgress, signal, detection = null) {
  // detection carries the GPU name, which is what selects the right driver
  // package - notebook vs desktop vs workstation are different downloads.
  const info = await getLatestDriverInfo(detection);
  if (onProgress) onProgress({ phase: "found", ...info });

  const dl = await downloadDriver(info, (p) => {
    if (onProgress) onProgress({ phase: "downloading", ...p });
  }, signal);

  if (onProgress) onProgress({ phase: "launching", path: dl.path });
  const run = runDriverInstaller(dl.path);
  return { ...info, ...dl, ...run };
}

module.exports = {
  detectCuda,
  openDriverDownload,
  getLatestDriverInfo,
  downloadDriver,
  runDriverInstaller,
  fetchAndRunLatestDriver,
  summarize,
  MIN_DRIVER,
  RECOMMENDED_DRIVER,
  MIN_COMPUTE_CAPABILITY,
  NVIDIA_DOWNLOAD_PAGE,
};
