#!/bin/sh
set -eu

if [ "$(uname -s)" != "Darwin" ]; then
  echo "错误：此安装脚本仅支持 macOS。" >&2
  exit 1
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  arm64) ARCH="arm64" ;;
  x86_64)
    if [ "$(/usr/sbin/sysctl -in sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
      ARCH="arm64"
    else
      ARCH="x64"
    fi
    ;;
  *)
    echo "错误：暂不支持的 CPU 架构：$RAW_ARCH" >&2
    exit 1
    ;;
esac

REPO="${TD_REPO:-YogzZ/teaching-design}"
VERSION="${TD_VERSION:-latest}"
CONFIG_DIR="${TD_CONFIG_DIR:-$HOME/.config/teaching-design}"
NO_OPEN="${TD_NO_OPEN:-0}"
ASSET_NAME="teaching-design-macos-${ARCH}.zip"

if [ -n "${TD_INSTALL_DIR:-}" ]; then
  INSTALL_DIR="$TD_INSTALL_DIR"
  mkdir -p "$INSTALL_DIR"
elif [ -w "/Applications" ]; then
  INSTALL_DIR="/Applications"
else
  INSTALL_DIR="$HOME/Applications"
  mkdir -p "$INSTALL_DIR"
  echo "提示：/Applications 无写入权限，将安装到 $INSTALL_DIR"
fi

TMP_DIR="$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/td-install.XXXXXX")"
cleanup() {
  /bin/rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

ZIP_PATH="$TMP_DIR/$ASSET_NAME"
SUMS_PATH="$TMP_DIR/SHA256SUMS.txt"

if [ -n "${TD_LOCAL_ZIP:-}" ]; then
  if [ ! -f "$TD_LOCAL_ZIP" ]; then
    echo "错误：找不到本地安装包：$TD_LOCAL_ZIP" >&2
    exit 1
  fi
  /bin/cp "$TD_LOCAL_ZIP" "$ZIP_PATH"
  if [ -n "${TD_LOCAL_SHA256:-}" ]; then
    /bin/cp "$TD_LOCAL_SHA256" "$SUMS_PATH"
  fi
else
  if [ "$VERSION" = "latest" ]; then
    BASE_URL="https://github.com/${REPO}/releases/latest/download"
  else
    BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  fi
  echo "正在下载教学设计助手（macOS ${ARCH}）..."
  /usr/bin/curl -fsSL --retry 3 "${BASE_URL}/${ASSET_NAME}" -o "$ZIP_PATH"
  /usr/bin/curl -fsSL --retry 3 "${BASE_URL}/SHA256SUMS.txt" -o "$SUMS_PATH"
fi

if [ -f "$SUMS_PATH" ]; then
  EXPECTED_SHA="$(/usr/bin/awk -v name="$ASSET_NAME" '{ f=$2; sub(/^\.\//, "", f); if (f == name) { print $1; exit } }' "$SUMS_PATH")"
  if [ -z "$EXPECTED_SHA" ]; then
    echo "错误：SHA256SUMS.txt 中未找到 ${ASSET_NAME} 的校验值。" >&2
    exit 1
  fi
  ACTUAL_SHA="$(/usr/bin/shasum -a 256 "$ZIP_PATH" | /usr/bin/awk '{ print $1 }')"
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    echo "错误：安装包 SHA-256 校验失败，已中止安装。" >&2
    echo "期望：$EXPECTED_SHA" >&2
    echo "实际：$ACTUAL_SHA" >&2
    exit 1
  fi
  echo "校验通过（SHA-256 匹配）。"
fi

# 升级前平滑停止正在运行的旧版后台服务（保留 config.json 与教案目录）
RUNTIME_FILE="$CONFIG_DIR/runtime.json"
if [ -f "$RUNTIME_FILE" ]; then
  OLD_PID="$(/usr/bin/sed -n 's/.*"pid":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$RUNTIME_FILE" | /usr/bin/head -n 1)"
  if [ -n "$OLD_PID" ]; then
    /bin/kill -TERM "$OLD_PID" 2>/dev/null || true
    /bin/sleep 0.4
    /bin/kill -KILL "$OLD_PID" 2>/dev/null || true
  fi
  /bin/rm -f "$RUNTIME_FILE"
fi

EXTRACT_DIR="$TMP_DIR/extracted"
mkdir -p "$EXTRACT_DIR"
/usr/bin/ditto -x -k "$ZIP_PATH" "$EXTRACT_DIR"

SRC_APP="$(/usr/bin/find "$EXTRACT_DIR" -maxdepth 3 -name '教学设计助手.app' -type d | /usr/bin/head -n 1)"
if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  echo "错误：压缩包中未找到 教学设计助手.app。" >&2
  exit 1
fi

DEST_APP="$INSTALL_DIR/教学设计助手.app"
/bin/rm -rf "$DEST_APP"
/usr/bin/ditto "$SRC_APP" "$DEST_APP"
/usr/bin/xattr -dr com.apple.quarantine "$DEST_APP" 2>/dev/null || true
/usr/bin/touch "$DEST_APP" 2>/dev/null || true
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$DEST_APP" >/dev/null 2>&1 || true
fi

echo ""
echo "安装完成：$DEST_APP"
echo "如需卸载，可执行："
echo "  curl -fsSL https://raw.githubusercontent.com/${REPO}/main/scripts/uninstall-mac.sh | sh"

if [ "$NO_OPEN" != "1" ]; then
  /usr/bin/open "$DEST_APP"
fi
