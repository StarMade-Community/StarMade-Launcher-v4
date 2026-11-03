import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Mock electron and its dependencies before importing the module under test
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => path.join(os.tmpdir(), 'test-user-data')) },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  shell: { openPath: vi.fn(), openExternal: vi.fn() },
}));

vi.mock('adm-zip', () => ({
  default: vi.fn(),
}));

vi.mock('tar-stream', () => ({
  default: { extract: vi.fn() },
}));

import {
  safeExtractPath,
  safeLinkTarget,
  isRealPathInside,
  isAllowedDownloadUrl,
  getAdoptiumAsset,
  getRequiredJavaVersion,
  getJvmArgsForJava,
  parseJavaVersion,
  parseJavaBitness,
  getSystemJavaSearchPaths,
  versionProbePath,
  ensureJava,
  requiresX64Java,
  JAVA_21_ARGS,
  JAVA_25_ARGS,
  JAVA_8_ARGS,
  isJavaVersion,
} from '@/electron/java.ts';

describe('getRequiredJavaVersion', () => {
  describe('legacy versions → Java 8', () => {
    it('returns 8 for version 0.203.175 (legacy build)', () => {
      expect(getRequiredJavaVersion('0.203.175')).toBe(8);
    });

    it('returns 8 for version 0.200.0', () => {
      expect(getRequiredJavaVersion('0.200.0')).toBe(8);
    });

    it('returns 8 for version 0.299.999 (just below 0.300)', () => {
      expect(getRequiredJavaVersion('0.299.999')).toBe(8);
    });

    it('returns 8 for a single-component version string', () => {
      expect(getRequiredJavaVersion('0')).toBe(8);
    });

    it('returns 8 for an empty version string', () => {
      expect(getRequiredJavaVersion('')).toBe(8);
    });

    it('returns 8 for a non-numeric version string', () => {
      expect(getRequiredJavaVersion('invalid')).toBe(8);
    });

    it('returns 8 for version "legacy"', () => {
      expect(getRequiredJavaVersion('legacy')).toBe(8);
    });
  });

  describe('new-era versions → Java 21', () => {
    it('returns 21 for version 0.300.0 (first version requiring Java 21)', () => {
      expect(getRequiredJavaVersion('0.300.0')).toBe(21);
    });

    it('returns 21 for version 0.302.101', () => {
      expect(getRequiredJavaVersion('0.302.101')).toBe(21);
    });

    it('returns 21 for version 0.399.0', () => {
      expect(getRequiredJavaVersion('0.399.0')).toBe(21);
    });

    it('returns 21 for version 0.400.307 (last legacy-scheme pre build)', () => {
      expect(getRequiredJavaVersion('0.400.307')).toBe(21);
    });
  });

  describe('current version scheme (0.4.x counter, introduced 2026-08)', () => {
    it('returns 21 for version 0.4.0', () => {
      expect(getRequiredJavaVersion('0.4.0')).toBe(21);
    });

    it('returns 21 for version 0.4.1', () => {
      expect(getRequiredJavaVersion('0.4.1')).toBe(21);
    });

    it('returns 21 for version 0.4.5 (last Java 21 build)', () => {
      expect(getRequiredJavaVersion('0.4.5')).toBe(21);
    });

    it('returns 21 for a two-component 0.5 (read as the legacy decimal 0.5)', () => {
      expect(getRequiredJavaVersion('0.5')).toBe(21);
    });
  });

  describe('versions >= 0.4.6 → Java 25', () => {
    it('returns 25 for version 0.4.6 (first version requiring Java 25)', () => {
      expect(getRequiredJavaVersion('0.4.6')).toBe(25);
    });

    it('returns 25 for version 0.4.12 (patch beyond 6)', () => {
      expect(getRequiredJavaVersion('0.4.12')).toBe(25);
    });

    it('returns 25 for a pre-release patch suffix (0.4.6-rc1)', () => {
      expect(getRequiredJavaVersion('0.4.6-rc1')).toBe(25);
    });

    it('returns 25 for version 0.5.0 (minor beyond 4)', () => {
      expect(getRequiredJavaVersion('0.5.0')).toBe(25);
    });

    it('returns 25 for a future two-digit minor (0.10.0)', () => {
      expect(getRequiredJavaVersion('0.10.0')).toBe(25);
    });

    it('returns 25 for major >= 1 (1.0.0, 1.5.3, 2.0.0)', () => {
      expect(getRequiredJavaVersion('1.0.0')).toBe(25);
      expect(getRequiredJavaVersion('1.5.3')).toBe(25);
      expect(getRequiredJavaVersion('2.0.0')).toBe(25);
    });
  });

  describe('legacy decimal versions are compared as fractions', () => {
    it('returns 8 for version 0.17 (2014-era build)', () => {
      expect(getRequiredJavaVersion('0.17')).toBe(8);
    });

    it('returns 8 for version 0.1801 (decimal 0.1801, not minor 1801)', () => {
      expect(getRequiredJavaVersion('0.1801')).toBe(8);
    });

    it('returns 8 for version 0.19624', () => {
      expect(getRequiredJavaVersion('0.19624')).toBe(8);
    });

    it('returns 8 for version 0.163', () => {
      expect(getRequiredJavaVersion('0.163')).toBe(8);
    });
  });
});

describe('getJvmArgsForJava', () => {
  it('returns JAVA_21_ARGS for Java 21', () => {
    expect(getJvmArgsForJava(21)).toEqual(JAVA_21_ARGS);
    expect(getJvmArgsForJava(21)).toContain('--add-opens=java.base/java.lang=ALL-UNNAMED');
    expect(getJvmArgsForJava(21)).toContain('--add-opens=java.base/java.util=ALL-UNNAMED');
    expect(getJvmArgsForJava(21)).toContain('--add-opens=java.base/java.io=ALL-UNNAMED');
  });

  it('returns JAVA_8_ARGS (empty array) for Java 8', () => {
    expect(getJvmArgsForJava(8)).toEqual(JAVA_8_ARGS);
    expect(getJvmArgsForJava(8)).toHaveLength(0);
  });

  it('returns JAVA_25_ARGS for Java 25 — the Java 21 opens plus compact object headers', () => {
    expect(getJvmArgsForJava(25)).toEqual(JAVA_25_ARGS);
    expect(getJvmArgsForJava(25)).toEqual(expect.arrayContaining(JAVA_21_ARGS));
    expect(getJvmArgsForJava(25)).toContain('-XX:+UseCompactObjectHeaders');
    expect(getJvmArgsForJava(25)).not.toContain('-XX:+UseZGC');
  });
});

describe('isJavaVersion', () => {
  it('accepts the supported versions', () => {
    expect([8, 21, 25].every(isJavaVersion)).toBe(true);
  });

  it('rejects anything else (IPC arguments reach a path and a URL)', () => {
    for (const bad of [17, '21', 0, null, undefined, '../evil', {}]) {
      expect(isJavaVersion(bad)).toBe(false);
    }
  });
});

describe('parseJavaVersion', () => {
  it('parses Java 8 version string (1.8.x format)', () => {
    expect(parseJavaVersion('openjdk version "1.8.0_362"')).toBe(8);
  });

  it('parses Java 11 version string', () => {
    expect(parseJavaVersion('openjdk version "11.0.18" 2023-01-17')).toBe(11);
  });

  it('parses Java 17 version string', () => {
    expect(parseJavaVersion('java version "17.0.6"')).toBe(17);
  });

  it('parses Java 21 version string', () => {
    expect(parseJavaVersion('openjdk version "21.0.0"')).toBe(21);
  });

  it('returns null for a string without a quoted version', () => {
    expect(parseJavaVersion('something without version')).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(parseJavaVersion('')).toBeNull();
  });

  it('parses multi-line java -version output (uses first match)', () => {
    const output = `openjdk version "17.0.6" 2023-01-17\nOpenJDK Runtime Environment`;
    expect(parseJavaVersion(output)).toBe(17);
  });
});

describe('parseJavaBitness', () => {
  it('detects 64-bit from OpenJDK 64-Bit Server VM line', () => {
    const output = [
      'openjdk version "21.0.0" 2023-09-19',
      'OpenJDK Runtime Environment Temurin-21.0.0+35 (build 21.0.0+35)',
      'OpenJDK 64-Bit Server VM Temurin-21.0.0+35 (build 21.0.0+35, mixed mode, sharing)',
    ].join('\n');
    expect(parseJavaBitness(output)).toBe(64);
  });

  it('detects 64-bit from Java HotSpot(TM) 64-Bit Server VM line', () => {
    const output = [
      'java version "1.8.0_362"',
      'Java(TM) SE Runtime Environment (build 1.8.0_362-b09)',
      'Java HotSpot(TM) 64-Bit Server VM (build 25.362-b09, mixed mode)',
    ].join('\n');
    expect(parseJavaBitness(output)).toBe(64);
  });

  it('detects 32-bit from a Client VM line (no "64-Bit")', () => {
    const output = [
      'java version "1.8.0_362"',
      'Java(TM) SE Runtime Environment (build 1.8.0_362-b09)',
      'Java HotSpot(TM) Client VM (build 25.362-b09, mixed mode)',
    ].join('\n');
    expect(parseJavaBitness(output)).toBe(32);
  });

  it('detects 32-bit from an OpenJDK Server VM line without "64-Bit"', () => {
    const output = [
      'openjdk version "1.8.0_362"',
      'OpenJDK Runtime Environment (build 1.8.0_362-b09)',
      'OpenJDK Server VM (build 25.362-b09, mixed mode)',
    ].join('\n');
    expect(parseJavaBitness(output)).toBe(32);
  });

  it('returns null when there is no VM description line', () => {
    expect(parseJavaBitness('openjdk version "21.0.0"')).toBeNull();
  });

  it('returns null for an empty string', () => {
    expect(parseJavaBitness('')).toBeNull();
  });
});

describe('getSystemJavaSearchPaths', () => {
  // Expectations are derived with the same path module the implementation uses, so
  // assertions hold whether the test runs on Windows or the Linux CI runner (where
  // path.join uses forward slashes).
  const joinN = (...parts: string[]) => path.normalize(path.join(...parts));

  it('includes common vendor dirs beyond Adoptium on Windows (Corretto/Microsoft/Zulu)', () => {
    const programFiles = 'C:\\Program Files';
    const env = {
      ProgramFiles: programFiles,
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    } as unknown as NodeJS.ProcessEnv;
    const paths = getSystemJavaSearchPaths(env, 'win32');
    expect(paths).toContain(joinN(programFiles, 'Amazon Corretto'));
    expect(paths).toContain(joinN(programFiles, 'Microsoft'));
    expect(paths).toContain(joinN(programFiles, 'Zulu'));
    expect(paths).toContain(joinN(programFiles, 'Eclipse Adoptium'));
  });

  it('covers per-user (LOCALAPPDATA) installs on Windows', () => {
    const localAppData = 'C:\\Users\\me\\AppData\\Local';
    const env = {
      ProgramFiles: 'C:\\Program Files',
      LOCALAPPDATA: localAppData,
    } as unknown as NodeJS.ProcessEnv;
    const paths = getSystemJavaSearchPaths(env, 'win32');
    expect(paths).toContain(joinN(localAppData, 'Programs', 'Eclipse Adoptium'));
  });

  it('derives Windows roots from env rather than a hardcoded C: drive', () => {
    const programFiles = 'D:\\Apps';
    const env = {
      ProgramFiles: programFiles,
      'ProgramFiles(x86)': 'D:\\Apps86',
    } as unknown as NodeJS.ProcessEnv;
    const paths = getSystemJavaSearchPaths(env, 'win32');
    expect(paths).toContain(joinN(programFiles, 'Amazon Corretto'));
    expect(paths.some(p => p.includes('C:\\') || p.includes('C:/'))).toBe(false);
  });

  it('includes JAVA_HOME so it is probed directly', () => {
    const env = { JAVA_HOME: '/opt/my-jdk' } as unknown as NodeJS.ProcessEnv;
    const paths = getSystemJavaSearchPaths(env, 'linux');
    expect(paths).toContain(path.normalize('/opt/my-jdk'));
  });

  it('returns the standard macOS/Linux roots', () => {
    expect(getSystemJavaSearchPaths({} as NodeJS.ProcessEnv, 'darwin'))
      .toContain(path.normalize('/Library/Java/JavaVirtualMachines'));
    expect(getSystemJavaSearchPaths({} as NodeJS.ProcessEnv, 'linux'))
      .toContain(path.normalize('/usr/lib/jvm'));
  });

  it('de-duplicates repeated roots', () => {
    const env = { JAVA_HOME: '/usr/lib/jvm' } as unknown as NodeJS.ProcessEnv;
    const paths = getSystemJavaSearchPaths(env, 'linux');
    expect(paths.filter(p => p === path.normalize('/usr/lib/jvm'))).toHaveLength(1);
  });
});

describe('versionProbePath', () => {
  it('returns a non-javaw path unchanged', () => {
    expect(versionProbePath('/opt/jdk/bin/java')).toBe('/opt/jdk/bin/java');
  });

  // The javaw → java.exe redirect is Windows-only; assert it where we run on Windows.
  if (process.platform === 'win32') {
    it('redirects javaw.exe to a sibling java.exe when present', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-test-'));
      try {
        fs.writeFileSync(path.join(dir, 'javaw.exe'), '');
        fs.writeFileSync(path.join(dir, 'java.exe'), '');
        expect(versionProbePath(path.join(dir, 'javaw.exe'))).toBe(path.join(dir, 'java.exe'));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('falls back to javaw.exe when no sibling java.exe exists', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-test-'));
      try {
        const javaw = path.join(dir, 'javaw.exe');
        fs.writeFileSync(javaw, '');
        expect(versionProbePath(javaw)).toBe(javaw);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('ensureJava', () => {
  const launcherDir = '/launcher';
  const ok = (version: number, arch: 64 | 32 | null = 64) =>
    async (p: string) => ({ version, path: p, arch });

  it('keeps a valid preferred path without resolving or downloading', async () => {
    const resolve = vi.fn();
    const download = vi.fn();
    const result = await ensureJava(21, launcherDir, { preferredPath: '/my/java' }, {
      exists: () => true,
      check: ok(21),
      resolve: resolve as never,
      download: download as never,
    });
    expect(result).toEqual({ path: '/my/java', downloaded: false, usedPreferred: true });
    expect(resolve).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('ignores a preferred path of the wrong major version and resolves instead', async () => {
    const download = vi.fn();
    const result = await ensureJava(21, launcherDir, { preferredPath: '/old/java8' }, {
      exists: () => true,
      check: ok(8),
      resolve: (async () => '/resolved/java21') as never,
      download: download as never,
    });
    expect(result).toEqual({ path: '/resolved/java21', downloaded: false, usedPreferred: false });
    expect(download).not.toHaveBeenCalled();
  });

  it('rejects a 32-bit preferred path and resolves instead', async () => {
    const result = await ensureJava(21, launcherDir, { preferredPath: '/x86/java' }, {
      exists: () => true,
      check: ok(21, 32),
      resolve: (async () => '/resolved/java21') as never,
      download: (async () => '/dl') as never,
    });
    expect(result.usedPreferred).toBe(false);
    expect(result.path).toBe('/resolved/java21');
  });

  it('downloads only when nothing is resolvable', async () => {
    const download = vi.fn(async () => '/downloaded/java21');
    const result = await ensureJava(21, launcherDir, {}, {
      exists: () => false,
      check: (async () => null) as never,
      resolve: (async () => null) as never,
      download: download as never,
    });
    expect(result).toEqual({ path: '/downloaded/java21', downloaded: true, usedPreferred: false });
    expect(download).toHaveBeenCalledOnce();
  });

  it('rejects a non-x64 preferred path and forces x64 resolve/download when required', async () => {
    const resolve = vi.fn(async () => null);
    const download = vi.fn(async () => '/downloaded/jre21-x64');
    const result = await ensureJava(21, launcherDir, { preferredPath: '/arm/java', forceX64: true }, {
      exists: () => true,
      check: ok(21),
      isX64: async () => false,
      resolve: resolve as never,
      download: download as never,
    });
    expect(result).toEqual({ path: '/downloaded/jre21-x64', downloaded: true, usedPreferred: false });
    expect(resolve).toHaveBeenCalledWith(21, launcherDir, true);
    expect(download).toHaveBeenCalledWith(21, launcherDir, undefined, true);
  });
});

describe('requiresX64Java', () => {
  it('is true only for LWJGL 2 installs on macOS', () => {
    const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-legacy-'));
    fs.mkdirSync(path.join(legacy, 'lib'));
    fs.writeFileSync(path.join(legacy, 'lib', 'lwjgl.jar'), '');
    const nf = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-nf-'));
    expect(requiresX64Java(legacy, 'darwin')).toBe(true);
    expect(requiresX64Java(nf, 'darwin')).toBe(false);
    expect(requiresX64Java(legacy, 'win32')).toBe(false);
  });
});

describe('safeExtractPath', () => {
  const target = path.join(os.tmpdir(), 'jre21');

  it('resolves normal entries inside the target', () => {
    expect(safeExtractPath(target, 'bin/java')).toBe(path.join(target, 'bin', 'java'));
  });

  it('rejects traversal entries', () => {
    expect(safeExtractPath(target, '../evil')).toBeNull();
    expect(safeExtractPath(target, 'bin/../../../evil')).toBeNull();
    expect(safeExtractPath(target, path.join(path.parse(target).root, 'abs', 'evil'))).toBeNull();
  });

  it('rejects sibling dirs that share the target prefix', () => {
    expect(safeExtractPath(target, '../jre21-evil/x')).toBeNull();
  });
});

describe('safeLinkTarget', () => {
  const target = path.join(os.tmpdir(), 'jre25');
  const entry = path.join(target, 'jdk-25.0.5+8-jre', 'legal', 'jdk.nio.mapmode', 'ASSEMBLY_EXCEPTION');

  it('allows symlinks that climb out of their own dir but stay inside the target', () => {
    expect(safeLinkTarget(target, entry, '../java.base/ASSEMBLY_EXCEPTION', false))
      .toBe(path.join(target, 'jdk-25.0.5+8-jre', 'legal', 'java.base', 'ASSEMBLY_EXCEPTION'));
  });

  it('rejects symlinks that escape the target', () => {
    expect(safeLinkTarget(target, entry, '../../../../evil', false)).toBeNull();
    expect(safeLinkTarget(target, entry, path.join(path.parse(target).root, 'etc', 'passwd'), false)).toBeNull();
  });

  it('resolves hard links from the archive root', () => {
    expect(safeLinkTarget(target, entry, 'jdk-25.0.5+8-jre/bin/java', true))
      .toBe(path.join(target, 'jdk-25.0.5+8-jre', 'bin', 'java'));
    expect(safeLinkTarget(target, entry, '../evil', true)).toBeNull();
  });
});

describe('isRealPathInside', () => {
  it('follows existing symlinks when checking containment', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jre-realpath-'));
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'legal', 'java.base'), { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'escape'));
    try {
      expect(isRealPathInside(root, path.join(root, 'legal', 'java.base'))).toBe(true);
      expect(isRealPathInside(root, path.join(root, 'legal', 'not-yet', 'deeper'))).toBe(true);
      expect(isRealPathInside(root, path.join(root, 'escape'))).toBe(false);
      expect(isRealPathInside(root, path.join(root, 'escape', 'new-dir'))).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('getAdoptiumAsset', () => {
  const mockFetch = (body: unknown, ok = true) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body })));
  };
  afterEach(() => vi.unstubAllGlobals());

  it('returns the archive package link and checksum, not the installer', async () => {
    mockFetch([{
      binary: {
        installer: { link: 'https://example.test/jre.msi', checksum: 'aaa' },
        package:   { link: 'https://example.test/jre.zip', checksum: 'BBB' },
      },
    }]);
    await expect(getAdoptiumAsset(21)).resolves.toEqual({
      link: 'https://example.test/jre.zip',
      checksum: 'BBB',
    });
  });

  it('throws when the API omits a checksum', async () => {
    mockFetch([{ binary: { package: { link: 'https://example.test/jre.zip' } } }]);
    await expect(getAdoptiumAsset(21)).rejects.toThrow(/no JRE package/);
  });

  it('throws on a non-OK response', async () => {
    mockFetch([], false);
    await expect(getAdoptiumAsset(21)).rejects.toThrow(/HTTP 503/);
  });
});

describe('isAllowedDownloadUrl', () => {
  it('allows the Adoptium redirect chain', () => {
    for (const url of [
      'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jre/hotspot/normal/eclipse',
      'https://github.com/adoptium/temurin21-binaries/releases/download/x/jre.zip',
      'https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=x',
      'https://objects.githubusercontent.com/legacy-asset-host/1',
    ]) {
      expect(isAllowedDownloadUrl(url)).toBe(true);
    }
  });

  it('rejects lookalike hosts that merely end with an allowed name', () => {
    expect(isAllowedDownloadUrl('https://evilgithub.com/x')).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com.evil.test/x')).toBe(false);
    expect(isAllowedDownloadUrl('https://notadoptium.net/x')).toBe(false);
  });

  it('rejects non-https and unparseable URLs', () => {
    expect(isAllowedDownloadUrl('http://github.com/x')).toBe(false);
    expect(isAllowedDownloadUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedDownloadUrl('not a url')).toBe(false);
  });
});
