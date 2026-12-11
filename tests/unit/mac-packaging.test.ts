import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildAppIconIcns,
  buildInfoPlist,
  buildLauncherScript,
  buildUninstallerScript,
  DEFAULT_NODE_VERSION,
  ICNS_ENTRIES,
  parseCliArgs,
  validateBuildOptions,
} from '../../scripts/build-mac-app.ts';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL_SCRIPT = join(ROOT_DIR, 'scripts', 'install-mac.sh');
const UNINSTALL_SCRIPT = join(ROOT_DIR, 'scripts', 'uninstall-mac.sh');

function shSyntaxCheck(scriptText: string, name: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'td-sh-check-'));
  const file = join(dir, name);
  writeFileSync(file, scriptText, 'utf8');
  execFileSync('sh', ['-n', file]);
}

function hostMacArch(): 'arm64' | 'x64' {
  const raw = execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim();
  if (raw === 'arm64') return 'arm64';
  try {
    const translated = execFileSync('/usr/sbin/sysctl', ['-in', 'sysctl.proc_translated'], {
      encoding: 'utf8',
    }).trim();
    if (translated === '1') return 'arm64';
  } catch {
    // ignore
  }
  return 'x64';
}

describe('macOS 打包参数与生成脚本契约', () => {
  it('parseCliArgs 与 validateBuildOptions 校验参数并拦截非便携打包组合', () => {
    expect(() => {
      validateBuildOptions(parseCliArgs([]));
    }).toThrow('Node 运行时来源');
    expect(() => {
      validateBuildOptions(parseCliArgs(['--dev-local-node', '--zip']));
    }).toThrow('禁止用 --dev-local-node');

    const allowedNonPortable = parseCliArgs([
      '--dev-local-node',
      '--zip',
      '--allow-nonportable-zip',
      '--version',
      'v1.2.3',
    ]);
    expect(() => {
      validateBuildOptions(allowedNonPortable);
    }).not.toThrow();
    expect(allowedNonPortable.version).toBe('1.2.3');

    const dl = parseCliArgs(['--download-node', '--arch', 'x64', '--zip']);
    expect(() => {
      validateBuildOptions(dl);
    }).not.toThrow();
    expect(dl.downloadNode).toBe(DEFAULT_NODE_VERSION);
    expect(dl.arch).toBe('x64');

    expect(() => parseCliArgs(['--zip-name', '../evil.zip'])).toThrow('只能是文件名');
    expect(() => parseCliArgs(['--arch', 'riscv64'])).toThrow('不支持的架构');
  });

  it('生成的 Info.plist、launcher 与 uninstaller 均合法且通过 sh -n 语法检查', () => {
    const plist = buildInfoPlist('0.9.1');
    expect(plist).toContain('<string>0.9.1</string>');
    expect(plist).toContain(
      '<key>CFBundleExecutable</key><string>teaching-design-launcher</string>',
    );
    expect(plist).toContain('<key>CFBundleIconFile</key><string>AppIcon</string>');

    shSyntaxCheck(buildLauncherScript(), 'launcher.sh');
    shSyntaxCheck(buildLauncherScript('/opt/homebrew/bin/node'), 'launcher-dev.sh');
    shSyntaxCheck(buildUninstallerScript(), 'uninstaller.command');
  });

  it('buildAppIconIcns 生成合法的 macOS 多分辨率 AppIcon.icns', async () => {
    const icns = await buildAppIconIcns();
    expect(icns.subarray(0, 4).toString('ascii')).toBe('icns');
    expect(icns.readUInt32BE(4)).toBe(icns.byteLength);

    const osTypes: string[] = [];
    let offset = 8;
    while (offset < icns.byteLength) {
      const osType = icns.subarray(offset, offset + 4).toString('ascii');
      const chunkLen = icns.readUInt32BE(offset + 4);
      expect(chunkLen).toBeGreaterThan(16);
      expect(icns.subarray(offset + 8, offset + 12).toString('hex')).toBe('89504e47');
      osTypes.push(osType);
      offset += chunkLen;
    }
    expect(offset).toBe(icns.byteLength);
    expect(osTypes).toEqual(ICNS_ENTRIES.map((e) => e.osType));

    if (process.platform === 'darwin') {
      const dir = mkdtempSync(join(tmpdir(), 'td-icns-check-'));
      const icnsPath = join(dir, 'AppIcon.icns');
      const iconsetDir = join(dir, 'AppIcon.iconset');
      writeFileSync(icnsPath, icns);
      execFileSync('/usr/bin/iconutil', ['-c', 'iconset', icnsPath, '-o', iconsetDir]);
      expect(existsSync(join(iconsetDir, 'icon_512x512@2x.png'))).toBe(true);
      expect(existsSync(join(iconsetDir, 'icon_16x16.png'))).toBe(true);
    }
  });
});

describe('macOS 安装与卸载脚本沙箱运行', () => {
  it('uninstall-mac.sh 清理配置与 .app，默认保留教案目录，--delete-workspace 时删除', () => {
    const root = mkdtempSync(join(tmpdir(), 'td-uninstall-sandbox-'));
    const cfgDir = join(root, 'config');
    const wsDir = join(root, 'workspace');
    const appDir = join(root, '教学设计助手.app');
    mkdirSync(cfgDir, { recursive: true });
    mkdirSync(wsDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(cfgDir, 'config.json'), '{"llm":{"apiKey":"sk-keep"}}');
    writeFileSync(join(wsDir, 'lesson.txt'), 'kept');

    execFileSync('sh', [
      UNINSTALL_SCRIPT,
      '--config-dir',
      cfgDir,
      '--app-path',
      appDir,
      '--workspace-dir',
      wsDir,
    ]);

    expect(existsSync(cfgDir)).toBe(false);
    expect(existsSync(appDir)).toBe(false);
    expect(existsSync(join(wsDir, 'lesson.txt'))).toBe(true);

    mkdirSync(cfgDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    execFileSync('sh', [
      UNINSTALL_SCRIPT,
      '--delete-workspace',
      '--config-dir',
      cfgDir,
      '--app-path',
      appDir,
      '--workspace-dir',
      wsDir,
    ]);
    expect(existsSync(wsDir)).toBe(false);
  });

  it.skipIf(process.platform !== 'darwin')(
    'install-mac.sh 本地 ZIP 校验安装、升级保留配置并拦截错误 SHA-256',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'td-install-sandbox-'));
      const arch = hostMacArch();
      const zipName = `teaching-design-macos-${arch}.zip`;
      const payloadDir = join(root, `教学设计助手-macOS-${arch}`);
      const fakeApp = join(payloadDir, '教学设计助手.app', 'Contents', 'MacOS');
      mkdirSync(fakeApp, { recursive: true });
      writeFileSync(join(fakeApp, 'teaching-design-launcher'), '#!/bin/sh\nexit 0\n');

      const zipPath = join(root, zipName);
      execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', payloadDir, zipPath]);
      const sha = execFileSync('/usr/bin/shasum', ['-a', '256', zipPath], { encoding: 'utf8' })
        .trim()
        .split(/\s+/)[0]!;
      const sumsPath = join(root, 'SHA256SUMS.txt');
      writeFileSync(sumsPath, `${sha}  ${zipName}\n`);

      const installDir = join(root, 'Applications');
      const cfgDir = join(root, 'cfg');
      mkdirSync(cfgDir, { recursive: true });
      writeFileSync(join(cfgDir, 'config.json'), '{"llm":{"apiKey":"sk-preserve"}}');

      execFileSync('sh', [INSTALL_SCRIPT], {
        env: {
          ...process.env,
          TD_LOCAL_ZIP: zipPath,
          TD_LOCAL_SHA256: sumsPath,
          TD_INSTALL_DIR: installDir,
          TD_CONFIG_DIR: cfgDir,
          TD_NO_OPEN: '1',
        },
      });

      expect(existsSync(join(installDir, '教学设计助手.app'))).toBe(true);
      expect(existsSync(join(cfgDir, 'config.json'))).toBe(true);

      const badSumsPath = join(root, 'BAD_SHA256SUMS.txt');
      writeFileSync(badSumsPath, `${'0'.repeat(64)}  ${zipName}\n`);
      expect(() =>
        execFileSync('sh', [INSTALL_SCRIPT], {
          env: {
            ...process.env,
            TD_LOCAL_ZIP: zipPath,
            TD_LOCAL_SHA256: badSumsPath,
            TD_INSTALL_DIR: installDir,
            TD_CONFIG_DIR: cfgDir,
            TD_NO_OPEN: '1',
          },
          stdio: 'pipe',
        }),
      ).toThrow();
    },
  );
});
