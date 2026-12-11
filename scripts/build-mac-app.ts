import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { APP_ICON_SVG } from '../src/web/icon.ts';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_NODE_VERSION = 'v24.11.1';

export type MacArch = 'arm64' | 'x64';

export interface BuildMacAppOptions {
  arch: MacArch;
  out: string;
  nodeBin: string | undefined;
  downloadNode: string | undefined;
  devLocalNode: boolean;
  zip: boolean;
  allowNonportableZip: boolean;
  version: string;
  zipName: string | undefined;
  help: boolean;
}

interface RolldownModule {
  rolldown: (opts: Record<string, unknown>) => Promise<{
    write: (opts: Record<string, unknown>) => Promise<unknown>;
    close: () => Promise<void>;
  }>;
}

export function parseCliArgs(argv: readonly string[]): BuildMacAppOptions {
  const opts: BuildMacAppOptions = {
    arch: process.arch === 'x64' ? 'x64' : 'arm64',
    out: join(ROOT_DIR, 'dist', 'mac'),
    nodeBin: undefined,
    downloadNode: undefined,
    devLocalNode: false,
    zip: false,
    allowNonportableZip: false,
    version: '0.1.0',
    zipName: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--arch') {
      const val = argv[++i];
      if (val !== 'arm64' && val !== 'x64') throw new Error(`不支持的架构：${String(val)}`);
      opts.arch = val;
    } else if (arg === '--out') {
      const val = argv[++i];
      if (!val) throw new Error('--out 缺少目录参数');
      opts.out = resolve(val);
    } else if (arg === '--node-bin') {
      const val = argv[++i];
      if (!val) throw new Error('--node-bin 缺少路径参数');
      opts.nodeBin = resolve(val);
    } else if (arg === '--download-node') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        opts.downloadNode = next.startsWith('v') ? next : `v${next}`;
        i += 1;
      } else {
        opts.downloadNode = DEFAULT_NODE_VERSION;
      }
    } else if (arg === '--dev-local-node') {
      opts.devLocalNode = true;
    } else if (arg === '--zip') {
      opts.zip = true;
    } else if (arg === '--allow-nonportable-zip') {
      opts.allowNonportableZip = true;
    } else if (arg === '--version') {
      const val = argv[++i];
      if (!val) throw new Error('--version 缺少版本号参数');
      const cleaned = val.replace(/^v/, '').trim();
      if (!/^[0-9A-Za-z._-]+$/.test(cleaned)) {
        throw new Error(`版本号不合法：${val}`);
      }
      opts.version = cleaned;
    } else if (arg === '--zip-name') {
      const val = argv[++i];
      if (!val || val.includes('/') || val.includes('\\')) {
        throw new Error(`--zip-name 只能是文件名：${String(val)}`);
      }
      opts.zipName = val;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    } else {
      throw new Error(`未知参数：${String(arg)}`);
    }
  }
  return opts;
}

export function validateBuildOptions(opts: BuildMacAppOptions): void {
  if (!opts.nodeBin && !opts.downloadNode && !opts.devLocalNode) {
    throw new Error(
      '请指定 Node 运行时来源之一：--download-node [version]、--node-bin <path> 或 --dev-local-node',
    );
  }
  if (opts.zip && opts.devLocalNode && !opts.allowNonportableZip) {
    throw new Error(
      '禁止用 --dev-local-node 打出用于分发给其他电脑的 --zip 包（本机 Homebrew Node 不可跨机运行）。请改用 --download-node --zip。',
    );
  }
}

async function loadRolldown(): Promise<RolldownModule> {
  const direct = join(ROOT_DIR, 'node_modules', 'rolldown', 'dist', 'index.mjs');
  if (existsSync(direct)) {
    return (await import(pathToFileURL(direct).href)) as RolldownModule;
  }
  const pnpmDir = join(ROOT_DIR, 'node_modules', '.pnpm');
  const entry = readdirSync(pnpmDir).find((d) => d.startsWith('rolldown@'));
  if (!entry) {
    throw new Error('未在 node_modules 中找到 rolldown，请先执行 pnpm install');
  }
  return (await import(
    pathToFileURL(join(pnpmDir, entry, 'node_modules', 'rolldown', 'dist', 'index.mjs')).href
  )) as RolldownModule;
}

function findPnpmPackageDir(prefix: string): string | undefined {
  const pnpmDir = join(ROOT_DIR, 'node_modules', '.pnpm');
  const entries = readdirSync(pnpmDir)
    .filter((d) => d.startsWith(prefix))
    .sort();
  return entries[0] ? join(pnpmDir, entries[0]) : undefined;
}

function checkNodePortability(nodeBinPath: string): void {
  if (process.platform !== 'darwin') return;
  const output = execFileSync('otool', ['-L', nodeBinPath], { encoding: 'utf8' });
  const badDeps = output
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/opt/homebrew/') || l.startsWith('/usr/local/'));
  if (badDeps.length > 0) {
    throw new Error(
      `传入的 Node 二进制包含非系统动态库依赖，无法复制到未装开发环境的 Mac 上运行：\n${badDeps.join('\n')}\n请改用 --download-node 或官方独立版 nodejs.org 二进制。`,
    );
  }
}

async function ensureOfficialNodeBinary(version: string, arch: MacArch): Promise<string> {
  const cacheDir = join(ROOT_DIR, '.cache', 'node-dist', `${version}-darwin-${arch}`);
  const cachedBin = join(cacheDir, 'node');
  if (existsSync(cachedBin)) {
    checkNodePortability(cachedBin);
    return cachedBin;
  }

  mkdirSync(cacheDir, { recursive: true });
  const archiveName = `node-${version}-darwin-${arch}.tar.gz`;
  const baseUrl = `https://nodejs.org/dist/${version}`;
  const sumsRes = await fetch(`${baseUrl}/SHASUMS256.txt`);
  if (!sumsRes.ok) {
    throw new Error(`下载 Node 校验清单失败：HTTP ${String(sumsRes.status)}`);
  }
  const sumsText = await sumsRes.text();
  const sumLine = sumsText.split('\n').find((line) => line.trim().endsWith(`  ${archiveName}`));
  if (!sumLine) {
    throw new Error(`SHASUMS256.txt 中未找到 ${archiveName}`);
  }
  const expectedSha = sumLine.trim().split(/\s+/)[0];

  console.log(`正在下载官方 Node ${version} (darwin-${arch})...`);
  const tarRes = await fetch(`${baseUrl}/${archiveName}`);
  if (!tarRes.ok) {
    throw new Error(`下载 ${archiveName} 失败：HTTP ${String(tarRes.status)}`);
  }
  const tarBuf = Buffer.from(await tarRes.arrayBuffer());
  const actualSha = createHash('sha256').update(tarBuf).digest('hex');
  if (actualSha !== expectedSha) {
    throw new Error(
      `Node 安装包 SHA-256 校验不匹配（期望 ${String(expectedSha)}，实际 ${actualSha}）`,
    );
  }

  const tarPath = join(cacheDir, archiveName);
  writeFileSync(tarPath, tarBuf);
  execFileSync('tar', [
    '-xzf',
    tarPath,
    '-C',
    cacheDir,
    '--strip-components=2',
    `node-${version}-darwin-${arch}/bin/node`,
  ]);
  rmSync(tarPath, { force: true });
  chmodSync(cachedBin, 0o755);
  checkNodePortability(cachedBin);
  return cachedBin;
}

function copyMinimalSharp(nmDir: string, arch: MacArch): void {
  const sharpPkg = findPnpmPackageDir('sharp@');
  const colourPkg = findPnpmPackageDir('@img+colour@');
  const sharpNativePkg = findPnpmPackageDir(`@img+sharp-darwin-${arch}@`);
  const libvipsPkg = findPnpmPackageDir(`@img+sharp-libvips-darwin-${arch}@`);
  const detectLibcPkg = findPnpmPackageDir('detect-libc@');
  const semverPkg = findPnpmPackageDir('semver@');

  if (!sharpPkg || !sharpNativePkg || !libvipsPkg) {
    throw new Error(
      `node_modules 中缺少 darwin-${arch} 的 sharp 原生依赖（可在安装对应平台包后重试）`,
    );
  }

  const copies: [string, string][] = [
    [join(sharpPkg, 'node_modules', 'sharp'), 'sharp'],
    ...(colourPkg
      ? [[join(colourPkg, 'node_modules', '@img', 'colour'), '@img/colour'] as [string, string]]
      : []),
    [
      join(sharpNativePkg, 'node_modules', '@img', `sharp-darwin-${arch}`),
      `@img/sharp-darwin-${arch}`,
    ],
    [
      join(libvipsPkg, 'node_modules', '@img', `sharp-libvips-darwin-${arch}`),
      `@img/sharp-libvips-darwin-${arch}`,
    ],
    ...(detectLibcPkg
      ? [[join(detectLibcPkg, 'node_modules', 'detect-libc'), 'detect-libc'] as [string, string]]
      : []),
    ...(semverPkg
      ? [[join(semverPkg, 'node_modules', 'semver'), 'semver'] as [string, string]]
      : []),
  ];

  for (const [src, relDst] of copies) {
    const dst = join(nmDir, relDst);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true, dereference: true });
  }
}

export const ICNS_ENTRIES: readonly { osType: string; size: number }[] = [
  { osType: 'icp4', size: 16 },
  { osType: 'icp5', size: 32 },
  { osType: 'icp6', size: 64 },
  { osType: 'ic07', size: 128 },
  { osType: 'ic08', size: 256 },
  { osType: 'ic09', size: 512 },
  { osType: 'ic10', size: 1024 },
  { osType: 'ic11', size: 32 },
  { osType: 'ic12', size: 64 },
  { osType: 'ic13', size: 256 },
  { osType: 'ic14', size: 512 },
];

/** 将一组 PNG 按 macOS `.icns` 二进制格式封装为多分辨率图标文件。 */
export function packIcns(chunks: readonly { osType: string; png: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  let totalSize = 8;
  for (const { osType, png } of chunks) {
    if (!/^[A-Za-z0-9]{4}$/.test(osType)) {
      throw new Error(`非法 ICNS OSType：${osType}`);
    }
    const header = Buffer.alloc(8);
    header.write(osType, 0, 4, 'ascii');
    header.writeUInt32BE(8 + png.byteLength, 4);
    parts.push(header, png);
    totalSize += 8 + png.byteLength;
  }
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalSize, 4);
  return Buffer.concat([fileHeader, ...parts], totalSize);
}

/** 使用现有 sharp 将矢量 SVG 渲染并打包为完整 macOS `AppIcon.icns`。 */
export async function buildAppIconIcns(svg = APP_ICON_SVG): Promise<Buffer> {
  const uniqueSizes = [...new Set(ICNS_ENTRIES.map((e) => e.size))];
  const svgBuf = Buffer.from(svg, 'utf8');
  const rendered = new Map<number, Buffer>();
  await Promise.all(
    uniqueSizes.map(async (size) => {
      const png = await sharp(svgBuf).resize(size, size).png().toBuffer();
      rendered.set(size, png);
    }),
  );
  return packIcns(
    ICNS_ENTRIES.map(({ osType, size }) => {
      const png = rendered.get(size);
      if (!png) throw new Error(`缺少 ${String(size)}px 图标 PNG`);
      return { osType, png };
    }),
  );
}

export function buildInfoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>教学设计助手</string>
  <key>CFBundleDisplayName</key><string>教学设计助手</string>
  <key>CFBundleIdentifier</key><string>local.teaching-design.app</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>teaching-design-launcher</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`;
}

export function buildLauncherScript(devFallbackNodePath?: string): string {
  const fallbackLine = devFallbackNodePath
    ? `  NODE_BIN="${devFallbackNodePath}"`
    : `  NODE_BIN="$(command -v node || true)"`;
  return `#!/bin/sh
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_BUNDLE="$(cd "$SCRIPT_DIR/../.." && pwd)"
APP_DIR="$APP_BUNDLE/Contents/Resources/app"
NODE_BIN="$APP_BUNDLE/Contents/Resources/bin/node"

if [ ! -x "$NODE_BIN" ]; then
${fallbackLine}
fi

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  /usr/bin/osascript -e 'display alert "缺少运行组件" message "未找到内置 Node 运行时，请重新下载完整安装包。" as critical' >/dev/null 2>&1 || true
  exit 1
fi

export TD_ASSETS_DIR="$APP_DIR/assets"
export TD_APP_BUNDLE_PATH="$APP_BUNDLE"

FOREGROUND=0
COUNT=$#
I=0
while [ "$I" -lt "$COUNT" ]; do
  ARG="$1"
  shift
  if [ "$ARG" = "--foreground" ]; then
    FOREGROUND=1
  else
    set -- "$@" "$ARG"
  fi
  I=$((I + 1))
done

if [ "$FOREGROUND" -eq 1 ]; then
  exec "$NODE_BIN" "$APP_DIR/core.min.mjs" "$@"
fi

LOG_DIR="$HOME/.config/teaching-design"
mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR" 2>/dev/null || true
LOG_FILE="$LOG_DIR/launcher.log"
: > "$LOG_FILE"

nohup "$NODE_BIN" "$APP_DIR/core.min.mjs" "$@" >"$LOG_FILE" 2>&1 </dev/null &
SERVER_PID=$!

TRIES=0
while [ "$TRIES" -lt 60 ]; do
  if /usr/bin/grep -q "^LISTENING " "$LOG_FILE" 2>/dev/null; then
    exit 0
  fi
  if ! /bin/kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  /bin/sleep 0.1
  TRIES=$((TRIES + 1))
done

/usr/bin/osascript -e 'display alert "教学设计助手启动失败" message "请打开 ~/.config/teaching-design/launcher.log 查看原因。" as critical' >/dev/null 2>&1 || true
exit 1
`;
}

export function buildUninstallerScript(): string {
  return `#!/bin/sh
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="$HOME/.config/teaching-design"
WORKSPACE_DIR="$HOME/Documents/教学设计"
CUSTOM_APP_PATH=""
AUTO_YES=0
NO_GUI=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes) AUTO_YES=1; shift ;;
    --no-gui) NO_GUI=1; shift ;;
    --config-dir) CONFIG_DIR="$2"; shift 2 ;;
    --app-path) CUSTOM_APP_PATH="$2"; shift 2 ;;
    *) shift ;;
  esac
done

if [ "$AUTO_YES" -ne 1 ] && [ "$NO_GUI" -ne 1 ]; then
  CONFIRM=$(/usr/bin/osascript -e 'button returned of (display dialog "确定要卸载“教学设计助手”吗？\\n\\n将会执行：\\n1. 停止后台服务进程\\n2. 删除配置与已保存的 API 密钥（~/.config/teaching-design）\\n3. 将应用程序移至废纸篓\\n\\n你生成的教案与 PPT（~/Documents/教学设计）会完整保留。" buttons {"取消", "确认卸载"} default button "取消" with icon caution)' 2>/dev/null || echo "取消")
  if [ "$CONFIRM" != "确认卸载" ]; then
    exit 0
  fi
fi

# 1. 停止正在运行的后台服务
RUNTIME_FILE="$CONFIG_DIR/runtime.json"
if [ -f "$RUNTIME_FILE" ]; then
  PID=$(/usr/bin/sed -n 's/.*"pid":[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' "$RUNTIME_FILE" | /usr/bin/head -n 1)
  if [ -n "$PID" ]; then
    /bin/kill -TERM "$PID" 2>/dev/null || true
    /bin/sleep 0.4
    /bin/kill -KILL "$PID" 2>/dev/null || true
  fi
fi

# 2. 删除配置目录与密钥
if [ -d "$CONFIG_DIR" ]; then
  /bin/rm -rf "$CONFIG_DIR"
fi

# 3. 清理应用程序本体
remove_app() {
  TARGET="$1"
  if [ -n "$TARGET" ] && [ -d "$TARGET" ]; then
    if [ "$NO_GUI" -eq 1 ]; then
      /bin/rm -rf "$TARGET"
    else
      /usr/bin/osascript -e "tell application \\"Finder\\" to delete POSIX file \\"$TARGET\\"" >/dev/null 2>&1 || /bin/rm -rf "$TARGET"
    fi
  fi
}

if [ -n "$CUSTOM_APP_PATH" ]; then
  remove_app "$CUSTOM_APP_PATH"
else
  remove_app "/Applications/教学设计助手.app"
  remove_app "$SCRIPT_DIR/教学设计助手.app"
fi

if [ "$NO_GUI" -ne 1 ]; then
  /usr/bin/osascript -e "display dialog \\"已完成卸载清理。\\n\\n教案与 PPT 文件仍保留在：$WORKSPACE_DIR\\" buttons {\\"好\\"} default button \\"好\\"" >/dev/null 2>&1 || true
fi
`;
}

export function buildReadmeText(): string {
  return [
    '教学设计助手 · macOS 使用与卸载说明',
    '====================================',
    '',
    '一、首次打开',
    '1. 可直接双击打开「教学设计助手.app」（也可以先把它拖入“应用程序”文件夹）。',
    '2. 若系统提示“无法验证开发者”，请在 Finder 中按住 Control 键点击「教学设计助手.app」→ 选择“打开”，或在“系统设置 → 隐私与安全性”中点击“仍要打开”。',
    '3. 打开浏览器页面后，点击右上角“API 与目录设置”，填写你自己的 OpenAI 兼容模型地址、模型名和 API 密钥，点击“测试连接”通过后即可使用。',
    '',
    '二、文件保存位置',
    '- 配置文件与密钥（仅本机 0600 权限）：~/.config/teaching-design/',
    '- 生成的教案（.docx）与 PPT（.pptx）：默认保存在 ~/Documents/教学设计/（可在设置中修改）',
    '',
    '三、彻底卸载',
    '- 方式 1：在软件右上角“API 与目录设置”底部点击“卸载教学设计助手”。',
    '- 方式 2：双击本文件夹中的「卸载教学设计助手.command」（若系统拦截，右键 → 打开），将自动停止后台服务、清除配置与密钥，并把应用移至废纸篓；你生成的教案和 PPT 会保留。',
    '',
  ].join('\n');
}

function helpText(): string {
  return [
    '用法：node scripts/build-mac-app.ts [选项]',
    '',
    '选项：',
    '  --arch <arm64|x64>         目标 macOS 架构（默认当前架构）',
    `  --download-node [version]  下载并校验官方独立版 Node（默认 ${DEFAULT_NODE_VERSION}）`,
    '  --node-bin <path>          指定已下载的官方独立版 macOS node 二进制',
    '  --dev-local-node           仅限本机开发冒烟测试，使用当前机器的 node',
    '  --version <semver>         写入 Info.plist 的版本号（默认 0.1.0）',
    '  --out <dir>                输出目录（默认 dist/mac）',
    '  --zip                      打成可发送的 .zip 压缩包',
    '  --zip-name <file.zip>      自定义 zip 文件名（默认 teaching-design-macos-<arch>.zip）',
  ].join('\n');
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(helpText());
    return;
  }
  validateBuildOptions(opts);

  let bundledNodeSource: string | undefined;
  if (opts.downloadNode) {
    bundledNodeSource = await ensureOfficialNodeBinary(opts.downloadNode, opts.arch);
  } else if (opts.nodeBin) {
    if (!existsSync(opts.nodeBin)) throw new Error(`找不到 Node 二进制：${opts.nodeBin}`);
    checkNodePortability(opts.nodeBin);
    bundledNodeSource = opts.nodeBin;
  } else if (opts.devLocalNode) {
    console.warn('警告：当前使用 --dev-local-node（仅限本机测试），未嵌入独立 Node 二进制。');
  }

  const folderName = `教学设计助手-macOS-${opts.arch}`;
  const distFolder = join(opts.out, folderName);
  const appBundle = join(distFolder, '教学设计助手.app');
  const contentsDir = join(appBundle, 'Contents');
  const macosDir = join(contentsDir, 'MacOS');
  const resAppDir = join(contentsDir, 'Resources', 'app');

  rmSync(distFolder, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resAppDir, { recursive: true });

  const { rolldown } = await loadRolldown();
  const bundle = await rolldown({
    input: join(ROOT_DIR, 'src', 'web', 'app-entry.ts'),
    platform: 'node',
    external: ['sharp'],
  });
  await bundle.write({
    file: join(resAppDir, 'core.min.mjs'),
    format: 'esm',
    codeSplitting: false,
    minify: true,
  });
  await bundle.close();

  const assetsDir = join(resAppDir, 'assets');
  cpSync(join(ROOT_DIR, 'methods'), join(assetsDir, 'methods'), { recursive: true });
  cpSync(join(ROOT_DIR, 'templates'), join(assetsDir, 'templates'), { recursive: true });
  const promptsSrc = join(ROOT_DIR, 'src', 'prompts');
  const promptsDst = join(assetsDir, 'prompts');
  cpSync(promptsSrc, promptsDst, {
    recursive: true,
    filter: (src) => statSync(src).isDirectory() || src.endsWith('.md'),
  });

  copyMinimalSharp(join(resAppDir, 'node_modules'), opts.arch);

  if (bundledNodeSource) {
    const binDir = join(contentsDir, 'Resources', 'bin');
    mkdirSync(binDir, { recursive: true });
    const dstNode = join(binDir, 'node');
    cpSync(bundledNodeSource, dstNode, { dereference: true });
    chmodSync(dstNode, 0o755);
  }

  writeFileSync(join(contentsDir, 'Resources', 'AppIcon.icns'), await buildAppIconIcns());
  writeFileSync(join(contentsDir, 'Info.plist'), buildInfoPlist(opts.version), 'utf8');
  const launcherPath = join(macosDir, 'teaching-design-launcher');
  writeFileSync(
    launcherPath,
    buildLauncherScript(opts.devLocalNode ? process.execPath : undefined),
    'utf8',
  );
  chmodSync(launcherPath, 0o755);

  const uninstallerPath = join(distFolder, '卸载教学设计助手.command');
  writeFileSync(uninstallerPath, buildUninstallerScript(), 'utf8');
  chmodSync(uninstallerPath, 0o755);

  writeFileSync(join(distFolder, '使用与卸载说明.txt'), buildReadmeText(), 'utf8');

  if (opts.zip) {
    const zipFileName = opts.zipName ?? `teaching-design-macos-${opts.arch}.zip`;
    const zipPath = join(opts.out, zipFileName);
    rmSync(zipPath, { force: true });
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', distFolder, zipPath]);
    const zipMb = (statSync(zipPath).size / 1024 / 1024).toFixed(2);
    console.log(`已生成压缩包：${zipPath}（${zipMb} MB）`);
  }

  console.log(`打包完成：${distFolder}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
