#!/bin/sh
set -eu
release=$(realpath "${1:?Supply the uploaded release directory}")
target=/opt/lumsian-flash-executor-shadow
for file in worker.mjs profile.json compose.yaml Dockerfile .dockerignore manifest.json; do
  test -f "$release/$file"
done
# This installer only creates the isolated shadow service; it never installs keys.
if test -e "$target/compose.yaml"; then
  if ! cmp -s "$release/worker.mjs" "$target/worker.mjs" || ! cmp -s "$release/profile.json" "$target/profile.json"; then
    if test "${2:-}" != "--update-inactive" || docker container inspect lumsian-flash-shadow >/dev/null 2>&1; then
      echo "A different deployment exists; update requires --update-inactive and no container." >&2
      exit 1
    fi
  fi
fi
sudo install -d -m 755 "$target"
sudo install -d -m 700 -o 1000 -g 1000 "$target/state"
for file in worker.mjs profile.json compose.yaml Dockerfile .dockerignore manifest.json; do
  sudo install -m 644 "$release/$file" "$target/$file"
done
if ! test -f "$target/.env"; then
  printf '%s\n' 'BASE_RPC_HTTP=https://base-rpc.publicnode.com' | sudo tee "$target/.env" >/dev/null
fi
docker build -t lumsian-flash-executor:shadow "$release"
if docker container inspect lumsian-flash-shadow >/dev/null 2>&1; then
  echo 'The isolated shadow container already exists; inspect it before restarting.'
else
  docker run -d --name lumsian-flash-shadow --restart unless-stopped --init \
    --stop-timeout 45 --read-only --cap-drop ALL --security-opt no-new-privileges \
    --pids-limit 64 --memory 384m --cpus 0.50 \
    --log-opt max-size=10m --log-opt max-file=3 \
    --env-file "$target/.env" --mount "type=bind,src=$target/state,dst=/state" \
    lumsian-flash-executor:shadow
fi
docker ps --filter name=lumsian-flash-shadow --format '{{.Names}} {{.Status}}'
