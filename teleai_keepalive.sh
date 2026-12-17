#!/bin/bash
# TeleAI Safari 保活脚本（macOS）
# 1. 用 caffeinate 防止系统空闲/休眠
# 2. 确保 Safari 运行，并保持 agent.teleai.com.cn 标签页存在
# 3. 可配合 launchd KeepAlive 实现崩溃自动重启
#
# 环境变量（可在 plist 的 EnvironmentVariables 中覆盖）：
#   TELEAI_URL          默认 https://agent.teleai.com.cn/teleagent
#   CHECK_INTERVAL      检查间隔秒数，默认 60
#   KEEP_DISPLAY_AWAKE  为 1 时同时阻止显示器休眠，默认 0（只阻止系统休眠）
#   DISABLE_CAFFEINATE  为 1 时关闭防休眠，仅做进程/标签页保活

set -u

LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/onesign-teleai-keepalive.log"
LOCK_DIR="/tmp/onesign-teleai-keepalive.d"
TELEAI_URL="${TELEAI_URL:-https://agent.teleai.com.cn/teleagent}"
CHECK_INTERVAL="${CHECK_INTERVAL:-60}"

log() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >>"$LOG_FILE"
}

mkdir -p "$LOG_DIR" || exit 1

# 防止同一脚本重复运行
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    log "已有保活进程运行，退出"
    exit 0
fi

log "TeleAI 保活脚本启动 pid=$$ url=$TELEAI_URL interval=${CHECK_INTERVAL}s"

CAFFEINATE_PID=""
cleanup() {
    log "收到退出信号，清理 caffeinate 与锁"
    [ -n "$CAFFEINATE_PID" ] && kill "$CAFFEINATE_PID" 2>/dev/null
    rmdir "$LOCK_DIR" 2>/dev/null
    exit 0
}
trap cleanup INT TERM HUP

if [ "${DISABLE_CAFFEINATE:-0}" != "1" ]; then
    CAFFEINATE_FLAGS=(-i -m -s)
    if [ "${KEEP_DISPLAY_AWAKE:-0}" = "1" ]; then
        CAFFEINATE_FLAGS+=(-d)
    fi
    # caffeinate 不带 -t 时持续生效，直到被 kill
    caffeinate "${CAFFEINATE_FLAGS[@]}" &
    CAFFEINATE_PID=$!
    log "已启动 caffeinate pid=$CAFFEINATE_PID flags=${CAFFEINATE_FLAGS[*]}"
else
    log "caffeinate 已关闭（DISABLE_CAFFEINATE=1）"
fi

ensure_safari_running() {
    if ! pgrep -x Safari >/dev/null 2>&1; then
        log "Safari 未运行，正在启动"
        open -a Safari >>"$LOG_FILE" 2>&1
        sleep 5
    fi
}

ensure_teleai_tab_open() {
    osascript - "$TELEAI_URL" >>"$LOG_FILE" 2>&1 <<'APPLESCRIPT'
on run argv
    set targetUrl to item 1 of argv
    tell application "Safari"
        set found to false
        repeat with w in windows
            try
                repeat with t in tabs of w
                    try
                        if (URL of t) starts with "https://agent.teleai.com.cn" then
                            set found to true
                            exit repeat
                        end if
                    end try
                end repeat
            end try
            if found then exit repeat
        end repeat
        if not found then
            if (count of windows) = 0 then
                make new document with properties {URL:targetUrl}
            else
                make new tab at end of tabs of window 1 with properties {URL:targetUrl}
            end if
        end if
    end tell
end run
APPLESCRIPT
}

while true; do
    ensure_safari_running
    ensure_teleai_tab_open
    sleep "$CHECK_INTERVAL"
done
