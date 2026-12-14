#!/bin/sh
cd "$(dirname "$0")/../.."
D=${ALLMIND_DEV_DIR:-.dev}
for p in $D/server.pid $D/mock.pid $D/vts.pid; do [ -f $p ] && kill $(cat $p) 2>/dev/null; rm -f $p; done
sleep 0.5; true
