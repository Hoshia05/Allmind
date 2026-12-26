#!/bin/sh
# Start the mock OBS/Chzzk + Allmind from source, in the background.
#   sh tools/dev/up.sh [MOCK_ENV=value …]     e.g.  sh tools/dev/up.sh MOCK_YT_PUBLIC=1
# Dashboard: http://127.0.0.1:8080   Logs: .dev/mock.log, .dev/server.log   Stop: sh tools/dev/down.sh
# A second stack beside the first (parallel sessions, test-overlay-e2e): give it its own folder and ports, e.g.
#   ALLMIND_DEV_DIR=.dev-b ALLMIND_DEV_PORT=8180 MOCK_OBS_PORT=4555 MOCK_CDP_PORT=9322 MOCK_CHZZK_PORT=9433 sh tools/dev/up.sh
#   (the same variables go to down.sh). MOCK_VTS_PORT moves the fake VTube Studio; the config in that folder is written by fixtures.sh.
# Works on Linux and on Windows (Git Bash). ALLMIND_DEV=1 keeps a source run on Windows from opening windows,
# adding a tray icon, copying a launcher to %LOCALAPPDATA%\Allmind or checking the firewall; every file stays in .dev/.
# No ffmpeg on PATH? Pass its folder: FFMPEG_DIR="/c/path/to/ffmpeg/bin" sh tools/dev/up.sh
cd "$(dirname "$0")/../.."
D=${ALLMIND_DEV_DIR:-.dev}
WEB=${ALLMIND_DEV_PORT:-8080}
MOCK=${MOCK_CHZZK_PORT:-9333}
[ -n "$FFMPEG_DIR" ] && PATH="$FFMPEG_DIR:$PATH" && export PATH
if ! node -e "const net=require('net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(Number(process.argv[1]),'127.0.0.1',()=>s.close(()=>process.exit(0)));" "$WEB"; then
  echo "error: port $WEB is already in use" >&2
  exit 1
fi
if ! node -e "const net=require('net');const s=net.createServer();s.once('error',()=>process.exit(1));s.listen(Number(process.argv[1]),'127.0.0.1',()=>s.close(()=>process.exit(0)));" "$MOCK"; then
  echo "error: mock port $MOCK is already in use" >&2
  exit 1
fi
[ -f $D/config.json ] || sh tools/dev/fixtures.sh || exit 1
sh tools/dev/down.sh
mkdir -p $D/rec $D/drive $D/updates $D/obs-logs
export ALLMIND_DEV=1 ALLMIND_UPDATES_DIR=$D/updates ALLMIND_OBS_LOG_DIR=$D/obs-logs
# no frames yet (config-only fixtures): the mock draws its own pictures
FRAMES=; [ -f $D/frames/idle.jpg ] && FRAMES=$D/frames
env MOCK_FRAMES=$FRAMES MOCK_OBS_PASSWORD=hunter2 MOCK_REC_DIR=$D/rec MOCK_DRIVE_DIR=$D/drive MOCK_CHZZK_PORT=$MOCK "$@" node tools/mock-obs.js > $D/mock.log 2>&1 & echo $! > $D/mock.pid
MPID=$(cat "$D/mock.pid")
[ "$MOCK_VTS" = 0 ] || { node tools/mock-vts.js > $D/vts.log 2>&1 & echo $! > $D/vts.pid; }
MOCK_READY=0
for i in $(seq 1 40); do
  if ! kill -0 "$MPID" 2>/dev/null; then
    echo "error: mock exited before binding port $MOCK" >&2
    cat "$D/mock.log" >&2
    sh tools/dev/down.sh
    exit 1
  fi
  if node -e "const net=require('net');const s=net.createConnection({host:'127.0.0.1',port:Number(process.argv[1])});s.once('connect',()=>{s.destroy();process.exit(0);});s.once('error',()=>process.exit(1));s.setTimeout(500,()=>{s.destroy();process.exit(1);});" "$MOCK"; then
    if kill -0 "$MPID" 2>/dev/null; then MOCK_READY=1; break; fi
  fi
  sleep 0.25
done
if [ "$MOCK_READY" -ne 1 ]; then
  echo "error: mock did not bind port $MOCK in time" >&2
  cat "$D/mock.log" >&2
  sh tools/dev/down.sh
  exit 1
fi
ALLMIND_CONFIG=$D/config.json ALLMIND_DATA=$D/data node src/server.js > $D/server.log 2>&1 & echo $! > $D/server.pid
SPID=$(cat "$D/server.pid")
READY=0
for i in $(seq 1 40); do
  if ! kill -0 "$MPID" 2>/dev/null; then
    echo "error: mock exited while waiting for server on port $WEB" >&2
    cat "$D/mock.log" >&2
    sh tools/dev/down.sh
    exit 1
  fi
  if ! kill -0 "$SPID" 2>/dev/null; then
    echo "error: server exited before binding port $WEB" >&2
    cat "$D/server.log" >&2
    sh tools/dev/down.sh
    exit 1
  fi
  if node -e "const http=require('http');const req=http.get('http://127.0.0.1:'+process.argv[1]+'/api/ping',r=>process.exit(r.statusCode===200?0:1));req.on('error',()=>process.exit(1));req.setTimeout(500,()=>{req.destroy();process.exit(1);});" "$WEB"; then
    if kill -0 "$SPID" 2>/dev/null && kill -0 "$MPID" 2>/dev/null; then READY=1; break; fi
  fi
  sleep 0.25
done
if [ "$READY" -ne 1 ]; then
  echo "error: server did not bind port $WEB in time" >&2
  cat "$D/server.log" >&2
  sh tools/dev/down.sh
  exit 1
fi
echo "up: http://127.0.0.1:$WEB"
