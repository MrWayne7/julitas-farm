#!/bin/bash
set -e
cd "$(dirname "$0")"
echo "1/4 Base de datos"
if grep -q "PEGAR_ID" wrangler.toml; then
  npx wrangler@latest d1 create julitas-farm-db >/tmp/jf-d1.txt 2>&1 || true
  cat /tmp/jf-d1.txt
  ID=$(grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' /tmp/jf-d1.txt | head -1)
  if [ -z "$ID" ]; then
    ID=$(npx wrangler@latest d1 list --json | python3 -c "import sys,json;print(next(d['uuid'] for d in json.load(sys.stdin) if d['name']=='julitas-farm-db'))")
  fi
  sed -i '' "s/PEGAR_ID/$ID/" wrangler.toml
  echo "Base de datos lista: $ID"
else
  echo "Ya estaba configurada"
fi
echo "2/4 Contraseña del panel"
read -r -s -p "Escribe la contraseña del panel y presiona Enter: " PW
echo
printf '%s' "$PW" | npx wrangler@latest pages secret put ADMIN_PASSWORD --project-name julitas-farm
echo "3/4 Clave para sensores"
mkdir -p sensores
if [ ! -f sensores/clave.txt ]; then openssl rand -hex 16 > sensores/clave.txt; fi
tr -d '\n' < sensores/clave.txt | npx wrangler@latest pages secret put SENSOR_KEY --project-name julitas-farm
echo "Clave del sensor guardada en sensores/clave.txt"
echo "4/4 Publicando"
npx wrangler@latest pages deploy --commit-dirty=true
echo "Listo: https://julitas-farm.pages.dev/admin.html"
