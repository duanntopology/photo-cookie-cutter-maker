#!/bin/bash
# Double-click to open the Photo cookie cutter maker in your browser.
cd "$(dirname "$0")" || exit 1
PORT=8108
if ! curl -s -o /dev/null "http://localhost:$PORT/"; then
  mkdir -p test/out
  nohup python3 -u serve.py "$PORT" > test/out/server.log 2>&1 &
  sleep 1
fi
open "http://localhost:$PORT/"
