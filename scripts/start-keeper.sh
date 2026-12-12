#!/bin/bash
# FidesOrigin Quarantine Keeper 启动脚本
# 用法: ./start-keeper.sh [start|stop|status|logs]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# [AUDIT FIX 2026-12-09] PID 文件不再默认放 /tmp：/tmp 是全局可写目录，
# 任何本地用户都能预先占位或替换该文件，而 stop() 会照着它 kill —— PID 复用时
# 可能杀掉无关进程。改为仓库内的私有目录（0700），仍可用 FIDES_KEEPER_PIDFILE 覆盖。
RUN_DIR="${FIDES_KEEPER_RUN_DIR:-$REPO_ROOT/.run}"
PIDFILE="${FIDES_KEEPER_PIDFILE:-$RUN_DIR/fidesorigin-keeper.pid}"
# [AUDIT FIX 2026-12-09] 日志文件同理：nohup 的重定向 > "$LOGFILE" 会跟随符号链接，
# 在 /tmp 下可被本地用户预先指到 ~/.ssh/authorized_keys 之类目标。默认改到同一私有目录，
# 仍可用 FIDES_KEEPER_LOGFILE 覆盖（覆盖后不再自动 chmod）。
LOGFILE="${FIDES_KEEPER_LOGFILE:-$RUN_DIR/fidesorigin-keeper.log}"
# [P1-9 Fix] SCRIPT_DIR 本身就是 scripts/，原路径 "$SCRIPT_DIR/../scripts/quarantine-keeper.js"
# 绕了一圈但仍可用；这里直接指向脚本本体，并从仓库根启动，
# 保证 keeper 的 .env / 相对路径解析与文档一致。
KEEPER_SCRIPT="$SCRIPT_DIR/quarantine-keeper.js"

# [AUDIT FIX 2026-12-09] 读 PID 并校验它是正整数。旧实现直接 $(cat "$PIDFILE") 未加引号
# 展开：文件被写坏成 "1 2" 时 kill -0 会误判「已在运行」；内容为 "-1" 时 stop() 的
# kill 会向当前用户的所有进程发信号。
read_pid() {
  PID=""
  [ -f "$PIDFILE" ] || return 1
  PID="$(cat "$PIDFILE" 2>/dev/null || true)"
  case "$PID" in
    ''|*[!0-9]*) PID=""; return 1 ;;
  esac
  [ "$PID" -gt 0 ] 2>/dev/null || { PID=""; return 1; }
  return 0
}

check_node() {
  if ! command -v node &> /dev/null; then
    echo "❌ Node.js not found"
    exit 1
  fi
}

start() {
  check_node
  if read_pid && kill -0 "$PID" 2>/dev/null; then
    echo "⚠️ Keeper already running (PID: $PID)"
    exit 0
  fi

  # [AUDIT FIX 2026-12-09] PID / 日志目录必须先建好；建不出来就 fail-closed。
  # 旧实现写的是 mkdir -p ... || true：失败被吞掉，随后 echo $! > "$PIDFILE" 写不进去，
  # 而脚本没有 set -e，于是照样打印「✅ Keeper started」—— 假成功。
  if ! mkdir -p "$(dirname "$PIDFILE")" "$(dirname "$LOGFILE")" 2>/dev/null; then
    echo "❌ Cannot create run directory: $(dirname "$PIDFILE") / $(dirname "$LOGFILE")" >&2
    exit 1
  fi
  # 只收紧我们自己 RUN_DIR 下的目录；用户显式覆盖到 /var/log 之类路径时不去动它的权限。
  for d in "$(dirname "$PIDFILE")" "$(dirname "$LOGFILE")"; do
    case "$d" in
      "$RUN_DIR"|"$RUN_DIR"/*) chmod 700 "$d" 2>/dev/null || true ;;
    esac
  done

  echo "🚀 Starting FidesOrigin Quarantine Keeper..."
  echo "   Script: $KEEPER_SCRIPT"
  echo "   Log: $LOGFILE"

  cd "$REPO_ROOT" || exit 1
  nohup node "$KEEPER_SCRIPT" > "$LOGFILE" 2>&1 &
  KEEPER_PID=$!
  if ! echo "$KEEPER_PID" > "$PIDFILE"; then
    echo "❌ Failed to write PID file: $PIDFILE" >&2
    kill "$KEEPER_PID" 2>/dev/null || true
    exit 1
  fi
  echo "✅ Keeper started (PID: $KEEPER_PID)"
  echo "   View logs: tail -f $LOGFILE"
}

stop() {
  if read_pid; then
    # [AUDIT FIX 2026-12-09] 只 kill 确认是本 keeper 的进程：PID 复用时
    # 旧实现会把无关进程杀掉。校验 /proc/<pid>/cmdline 含 keeper 脚本名。
    if kill -0 "$PID" 2>/dev/null && tr "\0" " " < "/proc/$PID/cmdline" 2>/dev/null | grep -q "quarantine-keeper"; then
      echo "🛑 Stopping Keeper (PID: $PID)..."
      kill "$PID"
      rm -f "$PIDFILE"
      echo "✅ Keeper stopped"
    else
      echo "⚠️ Keeper not running"
      rm -f "$PIDFILE"
    fi
  else
    echo "⚠️ No valid PID file found"
    rm -f "$PIDFILE" 2>/dev/null || true
  fi
}

status() {
  if read_pid && kill -0 "$PID" 2>/dev/null; then
    echo "✅ Keeper running (PID: $PID)"
    echo "📊 Recent activity:"
    tail -n 20 "$LOGFILE" 2>/dev/null || echo "   No logs yet"
  else
    echo "❌ Keeper not running"
    # [AUDIT FIX 2026-12-09] 旧实现打印后返回 0，导致 crontab.example:5 里
    # start-keeper.sh status || start-keeper.sh start 的 || 分支永不执行 ——
    # keeper 崩溃后看门狗永远不会把它拉起来。status 必须以非 0 退出。
    exit 1
  fi
}

logs() {
  if [ -f "$LOGFILE" ]; then
    tail -f "$LOGFILE"
  else
    echo "❌ Log file not found: $LOGFILE"
    # [AUDIT FIX 2026-12-09] 与 status() 一致：没找到日志也是失败，不返回 0。
    exit 1
  fi
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  logs) logs ;;
  restart) stop; sleep 2; start ;;
  *) echo "Usage: $0 [start|stop|status|logs|restart]" ;;
esac
