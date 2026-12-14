#!/bin/sh
# Test media for the mock setup, in .dev/ (git-ignored; ALLMIND_DEV_DIR picks another folder). Needs ffmpeg.
# Ports (defaults match a real setup): ALLMIND_DEV_PORT 8080, MOCK_OBS_PORT 4455, MOCK_CDP_PORT 9222, MOCK_CHZZK_PORT 9333.
# FIXTURES_CONFIG_ONLY=1 writes only config.json (no media, no ffmpeg).
#   .dev/frames/  v00..v29.jpg + idle.jpg   (mock 영도/program pictures, MOCK_FRAMES)
#   .dev/music/   a few songs in subfolders, one with cover art
#   .dev/sounds/  short soundboard clips
#   .dev/config.json  Allmind config pointing at the mock OBS/Chzzk
set -e
cd "$(dirname "$0")/../.."
# Node needs a native path (Git Bash on Windows: C:/… from pwd -W, not /c/…)
D=${ALLMIND_DEV_DIR:-.dev}; mkdir -p $D/frames $D/music/Lofi $D/music/Game $D/sounds $D/data
DEV_ABS=$(cd "$D" && { pwd -W 2>/dev/null || pwd; })
WEB=${ALLMIND_DEV_PORT:-8080}; OBSP=${MOCK_OBS_PORT:-4455}; CDP=${MOCK_CDP_PORT:-9222}; CHZZK=${MOCK_CHZZK_PORT:-9333}
f() { ffmpeg -v error -y "$@"; }
[ -n "$FIXTURES_CONFIG_ONLY" ] || {
[ -f $D/frames/idle.jpg ] || {
  f -f lavfi -i testsrc2=s=1280x720:r=30:d=1 -q:v 4 -start_number 0 $D/frames/v%02d.jpg
  f -f lavfi -i color=0x111111:s=1280x720:d=1 -frames:v 1 $D/frames/idle.jpg
}
[ -f "$D/music/Lofi/night drive.mp3" ] || {
  f -f lavfi -i sine=f=330:d=40 -f lavfi -i color=red:s=300x300:d=1 -map 0 -map 1 -c:a libmp3lame -c:v mjpeg -disposition:v attached_pic -frames:v 1 "$D/music/Lofi/night drive.mp3"
  f -f lavfi -i sine=f=392:d=40 -c:a libmp3lame "$D/music/Lofi/rainy cafe.mp3"
  f -f lavfi -i sine=f=262:d=40 -c:a flac "$D/music/Game/boss theme.flac"
  f -f lavfi -i sine=f=523:d=20 -c:a libvorbis "$D/music/opening jingle.ogg"
}
[ -f "$D/sounds/박수.mp3" ] || for n in 박수 웃음소리 빵빠레 띠용 드럼롤 "실패 효과음"; do
  f -f lavfi -i "sine=f=$((400 + ${#n} * 60)):d=1.2" -c:a libmp3lame "$D/sounds/$n.mp3"
done
}
[ -f $D/config.json ] || cat > $D/config.json <<JSON
{
  "obs": { "password": "hunter2", "url": "ws://127.0.0.1:$OBSP", "path": "" },
  "bgm": { "folder": "$DEV_ABS/music" },
  "soundboard": { "folder": "$DEV_ABS/sounds" },
  "chzzk": { "apiBase": "http://127.0.0.1:$CHZZK", "gameApiBase": "http://127.0.0.1:$CHZZK", "chatServer": "ws://127.0.0.1:$CHZZK/chat", "pollSeconds": 5, "channelId": "0123456789abcdef0123456789abcdef" },
  "app": { "startObs": false, "openWindowOnStart": false },
  "update": { "apiBase": "http://127.0.0.1:$CHZZK" },
  "google": { "clientId": "mock-google-id", "clientSecret": "mock-google-secret", "authUrl": "http://127.0.0.1:$CHZZK/g/auth", "tokenUrl": "http://127.0.0.1:$CHZZK/g/token", "revokeUrl": "http://127.0.0.1:$CHZZK/g/revoke", "apiBase": "http://127.0.0.1:$CHZZK/g", "uploadBase": "http://127.0.0.1:$CHZZK/g/upload" },
  "chzzkOpen": { "clientId": "mock-chzzk-id", "clientSecret": "mock-chzzk-secret", "authUrl": "http://127.0.0.1:$CHZZK/c/account-interlock", "apiBase": "http://127.0.0.1:$CHZZK/c" },
  "sources": { "donation": "영도", "bgm": "BGM Player", "alert": "도네 알림" },
  "xylem": { "packUrl": "http://127.0.0.1:$CHZZK/xylem-pack/" },
  "vts": { "enabled": true, "host": "127.0.0.1:${MOCK_VTS_PORT:-8001}" },
  "interact": { "debugPort": $CDP },
  "server": { "port": $WEB }
}
JSON
echo "fixtures ready in $D/"
