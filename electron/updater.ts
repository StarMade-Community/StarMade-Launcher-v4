/**
 * Launcher self-update via ASAR swap.
 *
 * Strategy (works on all platforms without code signing):
 *  1. Query GitHub Releases API for the latest version tag.
 *  2. Compare against the running app version.
 *  3. If newer: download the `app.asar` asset from the release into
 *     the resources directory as `app_update.asar`.
 *  4. On next launch (or via app.relaunch()), the startup code detects
 *     `app_update.asar` and swaps it into place before loading.
 *
 * For the initial launch swap, see `applyPendingUpdate()` which should
 * be called very early in the main process before the app is ready.
 *
 * Fallback: if anything goes wrong, open the GitHub releases page in
 * the user's browser.
 */

import { app, shell } from 'electron';
import { spawn } from 'child_process';
import https from 'https';
import http  from 'http';
// Use original-fs to bypass Electron's ASAR interception.
// Electron patches the standard `fs` module to transparently treat `.asar`
// files as virtual directories, which breaks our ability to read/write/copy
// raw `.asar` files (e.g. downloading `app_update.asar` and swapping it
// into place).  `original-fs` is the un-patched Node.js fs module.
import fs    from 'original-fs';
import path  from 'path';

// ─── Constants ────────────────────────────────────────────────────────────────

const GITHUB_RELEASES_API =
  'https://api.github.com/repos/StarMade-Community/StarMade-Launcher-v4/releases/latest';

const GITHUB_ALL_RELEASES_API =
  'https://api.github.com/repos/StarMade-Community/StarMade-Launcher-v4/releases';

const GITHUB_RELEASES_PAGE =
  'https://github.com/StarMade-Community/StarMade-Launcher-v4/releases/latest';

const TIMEOUT_MS = 30_000;

const ASAR_ASSET_NAME = 'app.asar';
const UPDATE_FILE_NAME = 'app_update.asar';
/** Staged filename for the Windows portable .exe update (see installUpdateWindows). */
const UPDATE_EXE_NAME  = 'app_update.exe';
/** Staged filename for the Linux AppImage update (see installUpdateAppImage). */
const UPDATE_APPIMAGE_NAME = 'app_update.AppImage';

/**
 * Persistent directory for storing the downloaded update between launches.
 * The portable .exe extracts to a new temp directory each time, so we
 * cannot rely on the resources dir being the same across restarts.
 */
function getUpdateStageDir(): string {
  return app.getPath('userData');
}

/**
 * Path of the running `.AppImage` file, or undefined when not running as one.
 *
 * An AppImage's resources dir lives inside its squashfs mount (or, with
 * extract-and-run, a throwaway extraction) under /tmp — read-only and/or
 * discarded on exit — so the app.asar swap can never persist there.  The
 * `.AppImage` file itself must be replaced instead.
 */
function getAppImagePath(): string | undefined {
  if (process.platform !== 'linux') return undefined;
  const appImage = process.env.APPIMAGE;
  return appImage && fs.existsSync(appImage) ? appImage : undefined;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface UpdateInfo {
  available: boolean;
  latestVersion: string;
  currentVersion: string;
  releaseNotes: string;
  downloadUrl: string;
  assetUrl?: string;
  assetName?: string;
  isPreRelease?: boolean;
}

export interface DownloadProgress {
  bytesReceived: number;
  totalBytes: number;
  percent: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const parse = (s: string): { major: number; minor: number; patch: number; pre: string } => {
    const clean = s.replace(/^v/, '');
    const [corePart, ...preParts] = clean.split('-');
    const parts = corePart.split('.');
    const nums = parts.map(n => parseInt(n, 10));
    if (nums.some(isNaN)) throw new Error(`Invalid semver: "${s}"`);
    return {
      major: nums[0] ?? 0,
      minor: nums[1] ?? 0,
      patch: nums[2] ?? 0,
      pre: preParts.join('-'),
    };
  };
  const av = parse(a);
  const bv = parse(b);
  if (av.major !== bv.major) return av.major < bv.major ? -1 : 1;
  if (av.minor !== bv.minor) return av.minor < bv.minor ? -1 : 1;
  if (av.patch !== bv.patch) return av.patch < bv.patch ? -1 : 1;
  // A pre-release version has lower precedence than the same version without one.
  // e.g. 4.2.0-beta.1 < 4.2.0
  if (av.pre && !bv.pre) return -1;
  if (!av.pre && bv.pre) return 1;
  if (av.pre && bv.pre) {
    return av.pre < bv.pre ? -1 : av.pre > bv.pre ? 1 : 0;
  }
  return 0;
}

/**
 * Resolve the `resources` directory that contains `app.asar`.
 * - Windows/Linux: `<app-dir>/resources/`
 * - macOS:         `<app-bundle>/Contents/Resources/`
 */
function getResourcesDir(): string {
  if (process.platform === 'darwin') {
    // app.getAppPath() returns something like:
    //   /Applications/StarMade Launcher.app/Contents/Resources/app.asar
    // or when running from source:
    //   /path/to/project
    const appPath = app.getAppPath();
    if (appPath.includes('app.asar')) {
      return path.dirname(appPath);
    }
    return path.join(path.dirname(app.getPath('exe')), '..', 'Resources');
  }

  // Windows / Linux
  const appPath = app.getAppPath();
  if (appPath.includes('app.asar')) {
    return path.dirname(appPath);
  }
  return path.join(path.dirname(app.getPath('exe')), 'resources');
}

/**
 * Find the `app.asar` asset URL from a GitHub release's assets array.
 */
function findAsarAsset(
  assets: Array<{ name: string; browser_download_url: string }>
): { name: string; browser_download_url: string } | undefined {
  return assets.find(a => a.name === ASAR_ASSET_NAME) ?? undefined;
}

/**
 * Also look for a platform-specific installer as fallback (for the UI to show
 * "Open in Browser" if ASAR isn't available).
 */
function findPlatformAsset(
  assets: Array<{ name: string; browser_download_url: string }>
): { name: string; browser_download_url: string } | undefined {
  const plat = process.platform;
  if (plat === 'win32') return assets.find(a => /\.exe$/i.test(a.name));
  if (plat === 'linux') return assets.find(a => /\.AppImage$/i.test(a.name));
  if (plat === 'darwin') return assets.find(a => /\.dmg$/i.test(a.name));
  return undefined;
}

function httpGetStream(
  url: string,
  maxRedirects = 10
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) {
      reject(new Error('Too many redirects'));
      return;
    }

    const isHttps = url.startsWith('https');
    const lib: typeof https = isHttps ? https : (http as unknown as typeof https);

    const reqOptions = {
      timeout: TIMEOUT_MS,
      headers: {
        'User-Agent': 'StarMade-Launcher',
        Accept: 'application/octet-stream',
      },
    };

    const req = lib.get(url, reqOptions, res => {
      if (
        res.statusCode &&
        res.statusCode >= 300 &&
        res.statusCode < 400 &&
        res.headers.location
      ) {
        res.resume();
        httpGetStream(res.headers.location, maxRedirects - 1)
          .then(resolve)
          .catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
        res.resume();
        return;
      }
      resolve(res);
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout downloading ${url}`));
    });
  });
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Check GitHub releases for a newer version of the launcher.
 */
export async function checkForUpdates(
  options: { includePreReleases?: boolean } = {},
): Promise<UpdateInfo> {
  const { includePreReleases = false } = options;
  const apiUrl = includePreReleases ? GITHUB_ALL_RELEASES_API : GITHUB_RELEASES_API;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let release: Record<string, unknown>;
  try {
    const res = await fetch(apiUrl, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'StarMade-Launcher',
      },
    });
    if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);

    if (includePreReleases) {
      const releases = (await res.json()) as Array<Record<string, unknown>>;
      if (!Array.isArray(releases) || releases.length === 0) {
        throw new Error('GitHub API returned no releases');
      }
      const found = releases.find(r => !r.draft);
      if (!found) throw new Error('GitHub API returned no publishable releases');
      release = found;
    } else {
      release = (await res.json()) as Record<string, unknown>;
    }
  } finally {
    clearTimeout(timeoutId);
  }

  if (typeof release !== 'object' || release === null) {
    throw new Error('GitHub API response is not an object');
  }

  const tagName = typeof release.tag_name === 'string' ? release.tag_name : '';
  if (!tagName) throw new Error('GitHub API response missing tag_name');

  const latestVersion  = tagName.replace(/^v/, '');
  const currentVersion = app.getVersion();
  const releaseNotes   = typeof release.body === 'string' ? release.body.trim() : '';
  const isPreRelease   = release.prerelease === true;
  const available      = compareSemver(currentVersion, latestVersion) < 0;

  let assetUrl: string | undefined;
  let assetName: string | undefined;

  if (Array.isArray(release.assets)) {
    const assets = release.assets as Array<{ name: string; browser_download_url: string }>;

    if (process.platform === 'win32') {
      // Windows ships as a portable .exe.  The app.asar swap cannot work here:
      // the asar is baked inside the running (locked) .exe, and the resources
      // dir is an ephemeral temp extraction that's discarded on exit.  So we
      // update the .exe itself via installUpdateWindows().
      const exeAsset = findPlatformAsset(assets);
      if (exeAsset) {
        assetUrl  = exeAsset.browser_download_url;
        assetName = exeAsset.name;
      }
    } else if (getAppImagePath()) {
      // Linux AppImage: the asar swap can't persist (see getAppImagePath), so
      // update the .AppImage itself via installUpdateAppImage().
      const appImageAsset = findPlatformAsset(assets);
      if (appImageAsset) {
        assetUrl  = appImageAsset.browser_download_url;
        assetName = appImageAsset.name;
      }
    } else {
      // macOS / Linux: swap the platform-independent app.asar for a silent update.
      const asarAsset = findAsarAsset(assets);
      if (asarAsset) {
        assetUrl  = asarAsset.browser_download_url;
        assetName = asarAsset.name;
      } else {
        // Fallback to platform installer (user will get "Open in Browser")
        const platformAsset = findPlatformAsset(assets);
        if (platformAsset) {
          assetUrl  = platformAsset.browser_download_url;
          assetName = platformAsset.name;
        }
      }
    }
  }

  return {
    available,
    latestVersion,
    currentVersion,
    releaseNotes,
    isPreRelease,
    downloadUrl: GITHUB_RELEASES_PAGE,
    assetUrl,
    assetName,
  };
}

/**
 * Download the app.asar update asset into the resources directory as
 * `app_update.asar`, reporting progress via the supplied callback.
 *
 * @returns The absolute path to the downloaded update file.
 */
export async function downloadUpdate(
  assetUrl: string,
  assetName: string,
  onProgress: (progress: DownloadProgress) => void
): Promise<string> {
  const stageDir = getUpdateStageDir();
  const isExe      = /\.exe$/i.test(assetName);
  const isAppImage = /\.AppImage$/i.test(assetName);
  const destPath   = path.join(
    stageDir,
    isExe ? UPDATE_EXE_NAME : isAppImage ? UPDATE_APPIMAGE_NAME : UPDATE_FILE_NAME,
  );

  // Download to a .part file and only rename it into place once complete and
  // validated: applyPendingUpdate() swaps in whatever app_update.asar exists,
  // so a truncated file there (dropped connection, launcher closed mid-download)
  // would brick the launcher on the next start.
  const partPath = `${destPath}.part`;
  try { fs.unlinkSync(destPath); } catch { /* ignore */ }
  try { fs.unlinkSync(partPath); } catch { /* ignore */ }

  const res = await httpGetStream(assetUrl);

  const totalBytes = parseInt(res.headers['content-length'] ?? '0', 10) || 0;
  let bytesReceived = 0;

  await new Promise<void>((resolve, reject) => {
    const writeStream = fs.createWriteStream(partPath);

    res.on('data', (chunk: Buffer) => {
      bytesReceived += chunk.length;
      const percent = totalBytes > 0 ? Math.round((bytesReceived / totalBytes) * 100) : 0;
      onProgress({ bytesReceived, totalBytes, percent });
    });

    res.pipe(writeStream);
    writeStream.on('finish', resolve);
    writeStream.on('error', reject);
    res.on('error', reject);
    res.on('aborted', () => reject(new Error('Update download was interrupted')));
  }).catch((err) => {
    try { fs.unlinkSync(partPath); } catch { /* ignore */ }
    throw err;
  });

  if (totalBytes > 0 && bytesReceived !== totalBytes) {
    try { fs.unlinkSync(partPath); } catch { /* ignore */ }
    throw new Error(`Update download incomplete (${bytesReceived} of ${totalBytes} bytes)`);
  }

  // Validate that the downloaded file is actually an ASAR archive.
  // ASAR files start with a 4-byte LE uint32 header size. If we got
  // an HTML error page or a JSON API response instead, catch it now
  // rather than crashing on next launch.
  const fd = fs.openSync(partPath, 'r');
  let firstByte: number;
  let fileSize: number;
  let header: Buffer;
  try {
    header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    firstByte = header[0];
    fileSize = fs.fstatSync(fd).size;
  } finally {
    fs.closeSync(fd);
  }
  if (isExe) {
    // Windows PE executables start with the 'MZ' magic (0x4D 0x5A).  Reject
    // an HTML error page or JSON API response that slipped through.
    if (fileSize < 1024 || firstByte !== 0x4D /* M */) {
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      throw new Error(`Downloaded file is not a valid Windows executable (first byte: 0x${firstByte.toString(16)}, size: ${fileSize})`);
    }
  } else if (isAppImage) {
    // AppImages are ELF executables: magic 0x7F 'E' 'L' 'F'.
    if (fileSize < 1024 || header.readUInt32BE(0) !== 0x7F454C46) {
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      throw new Error(`Downloaded file is not a valid AppImage (first byte: 0x${firstByte.toString(16)}, size: ${fileSize})`);
    }
  } else {
    // ASAR header: 4 bytes pickle size, 4 bytes header-string size,
    // then another pickle containing JSON starting with '{"files"'.
    // A quick sanity check: the file must not start with '<' (HTML)
    // or '{' at byte 0 (raw JSON), and must be > 1 KB.
    if (fileSize < 1024 || firstByte === 0x3C /* < */ || firstByte === 0x7B /* { */) {
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      throw new Error(`Downloaded file is not a valid ASAR package (first byte: 0x${firstByte.toString(16)}, size: ${fileSize})`);
    }
  }

  fs.renameSync(partPath, destPath);
  return destPath;
}

/**
 * "Install" the update by restarting the app. The actual swap happens
 * at the next startup via `applyPendingUpdate()`.
 *
 * This works on ALL platforms (Windows, macOS, Linux) because we're only
 * replacing the app.asar file, not the executable itself — no code signing
 * issues.
 */
export async function installUpdate(installerPath: string): Promise<void> {
  // Verify the staged update file exists
  if (!installerPath || !fs.existsSync(installerPath)) {
    console.error('[Updater] Update file missing, opening browser fallback');
    await shell.openExternal(GITHUB_RELEASES_PAGE);
    return;
  }

  // Windows ships portable, so the ASAR swap can't work (the asar lives inside
  // the locked, in-use .exe and the resources dir is a throwaway temp folder).
  // Replace the .exe itself via a detached helper instead.
  if (process.platform === 'win32') {
    installUpdateWindows(installerPath);
    return;
  }

  if (/\.AppImage$/i.test(installerPath)) {
    await installUpdateAppImage(installerPath);
    return;
  }

  // ── macOS / Linux: swap app.asar in place ──────────────────────────────────
  // The resources dir is persistent and Unix permits replacing an open file,
  // so the copy succeeds while the app is still running.
  let swapped = false;
  try {
    const resourcesDir = getResourcesDir();
    const appAsarPath  = path.join(resourcesDir, 'app.asar');

    // Backup
    const backupPath = path.join(resourcesDir, 'app.asar.backup');
    try { fs.unlinkSync(backupPath); } catch { /* ignore */ }
    try { fs.copyFileSync(appAsarPath, backupPath); } catch { /* ignore */ }

    // Swap
    fs.copyFileSync(installerPath, appAsarPath);
    swapped = true;
    console.log('[Updater] app.asar replaced successfully');
  } catch (err) {
    console.error('[Updater] Failed to apply update in-place:', err);
    // Leave the staged file in place so applyPendingUpdate() retries next launch.
  }

  // Only remove the staged file once it has actually been applied — otherwise
  // keep it so the next-launch fallback (applyPendingUpdate) can recover.
  if (swapped) {
    try { fs.unlinkSync(installerPath); } catch { /* ignore */ }
  }

  app.relaunch();
  app.quit();

  // Fallback: if app.quit() didn't terminate (e.g. event handlers
  // prevented it), force-exit after a short delay.
  setTimeout(() => app.exit(0), 1000);
}

/**
 * Apply a Windows portable update by replacing the original `.exe`.
 *
 * The running app holds a lock on its own portable `.exe`, and the live
 * `app.asar` lives inside a temp extraction that's discarded on exit — so the
 * swap cannot be done from this process.  Instead we write a small detached
 * batch helper that:
 *   1. retries copying the downloaded `.exe` over the original portable `.exe`
 *      until the lock is released (i.e. this process has fully exited),
 *   2. relaunches the freshly-replaced `.exe`,
 *   3. cleans up the staged download and deletes itself.
 *
 * Both the staged `.exe` and the helper `.bat` live in the persistent userData
 * dir so they survive the portable temp-dir teardown.
 */
function installUpdateWindows(newExePath: string): void {
  // The user-facing portable .exe — NOT process.execPath, which points at the
  // throwaway temp extraction.  electron-builder's portable target exposes it.
  const targetExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;

  const stageDir = getUpdateStageDir();
  const batPath  = path.join(stageDir, 'sm-launcher-update.bat');

  // Poll up to ~2 minutes (120 × ~1s) for the lock to release before giving up
  // and relaunching whatever is on disk.  Paths are quoted to tolerate spaces.
  const script = [
    '@echo off',
    'setlocal',
    `set "SRC=${newExePath}"`,
    `set "DEST=${targetExe}"`,
    'set /a tries=0',
    ':retry',
    'copy /Y "%SRC%" "%DEST%" >nul 2>&1',
    'if not errorlevel 1 goto done',
    'set /a tries+=1',
    'if %tries% geq 120 goto launch',
    'ping -n 2 127.0.0.1 >nul',
    'goto retry',
    ':done',
    'del /Q "%SRC%" >nul 2>&1',
    ':launch',
    'start "" "%DEST%"',
    'del /Q "%~f0" >nul 2>&1',
    '',
  ].join('\r\n');

  try {
    fs.writeFileSync(batPath, script, 'utf8');
  } catch (err) {
    console.error('[Updater] Failed to write Windows update helper:', err);
    void shell.openExternal(GITHUB_RELEASES_PAGE);
    return;
  }

  const child = spawn('cmd.exe', ['/c', batPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  // Quit (do NOT relaunch here — the helper relaunches the replaced .exe once
  // this process exits and the lock is released).
  app.quit();
  setTimeout(() => app.exit(0), 1000);
}

/**
 * Apply a Linux AppImage update by replacing the `.AppImage` file on disk.
 *
 * The new image is copied next to the original and renamed over it.  The
 * rename is atomic and the running process keeps its already-open inode, so
 * this is safe while the launcher is running.  We then relaunch the
 * `.AppImage` file itself — NOT process.execPath, which points into the
 * current /tmp mount that disappears once this process exits.
 */
async function installUpdateAppImage(newAppImagePath: string): Promise<void> {
  const targetAppImage = getAppImagePath();
  if (!targetAppImage) {
    console.error('[Updater] Not running from an AppImage, opening browser fallback');
    await shell.openExternal(GITHUB_RELEASES_PAGE);
    return;
  }

  const tempPath = `${targetAppImage}.update`;
  try {
    fs.copyFileSync(newAppImagePath, tempPath);
    fs.chmodSync(tempPath, 0o755);
    fs.renameSync(tempPath, targetAppImage);
    console.log('[Updater] AppImage replaced successfully');
  } catch (err) {
    // Most likely the AppImage lives in a directory the user can't write to.
    console.error('[Updater] Failed to replace AppImage:', err);
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    await shell.openExternal(GITHUB_RELEASES_PAGE);
    return;
  }

  try { fs.unlinkSync(newAppImagePath); } catch { /* ignore */ }

  app.relaunch({ execPath: targetAppImage, args: process.argv.slice(1) });
  app.quit();
  setTimeout(() => app.exit(0), 1000);
}

/**
 * Apply a pending update if one exists.
 *
 * Call this VERY EARLY in the main process (before `app.on('ready')`).
 * It checks if `app_update.asar` exists in the resources directory and,
 * if so, replaces `app.asar` with it.
 *
 * The swap is done synchronously before Electron loads the app code from
 * `app.asar`, ensuring the new version is what actually runs.
 */
export function applyPendingUpdate(): boolean {
  try {
    // The update is staged in the persistent userData dir (survives
    // portable-exe temp dir rotation).  Copy it into the *current*
    // session's resources dir so Electron loads the new code.
    const stageDir  = getUpdateStageDir();
    const updatePath = path.join(stageDir, UPDATE_FILE_NAME);

    if (!fs.existsSync(updatePath)) return false;

    // An AppImage's resources dir is read-only / ephemeral, so a staged asar
    // can never be applied there (AppImages update via installUpdateAppImage).
    // Drop it rather than retrying — and relaunching — on every start.
    if (getAppImagePath()) {
      try { fs.unlinkSync(updatePath); } catch { /* ignore */ }
      return false;
    }

    console.log('[Updater] Found pending update, applying...');

    const resourcesDir = getResourcesDir();
    const appAsarPath  = path.join(resourcesDir, 'app.asar');

    // Backup current app.asar
    const backupPath = path.join(resourcesDir, 'app.asar.backup');
    try { fs.unlinkSync(backupPath); } catch { /* no previous backup */ }

    try {
      fs.copyFileSync(appAsarPath, backupPath);
    } catch (err) {
      console.error('[Updater] Failed to backup current app.asar:', err);
      // Continue anyway — the update is more important
    }

    // Replace app.asar with the update
    try {
      fs.copyFileSync(updatePath, appAsarPath);
      fs.unlinkSync(updatePath);
      console.log('[Updater] Update applied successfully');
      return true;
    } catch (err) {
      console.error('[Updater] Failed to apply update:', err);
      // Try to restore backup
      try {
        if (fs.existsSync(backupPath)) {
          fs.copyFileSync(backupPath, appAsarPath);
        }
      } catch { /* last resort failed */ }
      // Clean up the broken update file
      try { fs.unlinkSync(updatePath); } catch { /* ignore */ }
      return false;
    }
  } catch (err) {
    console.error('[Updater] applyPendingUpdate error:', err);
    return false;
  }
}

/**
 * Open the GitHub releases page in the user's default browser.
 */
export function openReleasesPage(): void {
  shell.openExternal(GITHUB_RELEASES_PAGE);
}

export { GITHUB_RELEASES_PAGE as releasesPageUrl };
