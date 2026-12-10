#!/bin/sh
set -eu

CONFIG_DIR="${TD_CONFIG_DIR:-$HOME/.config/teaching-design}"
WORKSPACE_DIR="${TD_WORKSPACE_DIR:-$HOME/Documents/教学设计}"
APP_PATH="${TD_APP_PATH:-}"
DELETE_WORKSPACE="${TD_DELETE_WORKSPACE:-0}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --delete-workspace)
      DELETE_WORKSPACE=1
      shift
      ;;
    --config-dir)
      CONFIG_DIR="$2"
      shift 2
      ;;
    --app-path)
      APP_PATH="$2"
      shift 2
      ;;
    --workspace-dir)
      WORKSPACE_DIR="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

# 1. 停止正在运行的后台服务
RUNTIME_FILE="$CONFIG_DIR/runtime.json"
if [ -f "$RUNTIME_FILE" ]; then
  PID="$(/usr/bin/sed -n 's/.*"pid":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$RUNTIME_FILE" | /usr/bin/head -n 1)"
  if [ -n "$PID" ]; then
    /bin/kill -TERM "$PID" 2>/dev/null || true
    /bin/sleep 0.4
    /bin/kill -KILL "$PID" 2>/dev/null || true
  fi
fi

# 2. 删除本地配置与已保存的 API 密钥
if [ -d "$CONFIG_DIR" ]; then
  /bin/rm -rf "$CONFIG_DIR"
  echo "已清理配置与密钥：$CONFIG_DIR"
fi

# 3. 删除已安装的应用程序
remove_app() {
  TARGET="$1"
  if [ -n "$TARGET" ] && [ -d "$TARGET" ]; then
    /bin/rm -rf "$TARGET"
    echo "已移除应用：$TARGET"
  fi
}

if [ -n "$APP_PATH" ]; then
  remove_app "$APP_PATH"
else
  remove_app "/Applications/教学设计助手.app"
  remove_app "$HOME/Applications/教学设计助手.app"
fi

# 4. 默认保留教案与 PPT 产出目录，除非显式指定 --delete-workspace
if [ "$DELETE_WORKSPACE" = "1" ]; then
  if [ -d "$WORKSPACE_DIR" ]; then
    /bin/rm -rf "$WORKSPACE_DIR"
    echo "已删除教案目录：$WORKSPACE_DIR"
  fi
else
  echo "已保留你生成的教案与 PPT：$WORKSPACE_DIR"
fi

echo "教学设计助手卸载完成。"
