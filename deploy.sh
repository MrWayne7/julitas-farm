#!/bin/bash
set -e
cd "$(dirname "$0")"
git add -A
git commit -m "${1:-Actualización Julitas Farm}" || true
git push
npx wrangler@latest pages deploy --commit-dirty=true
