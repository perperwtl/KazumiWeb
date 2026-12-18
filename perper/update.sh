#!/bin/sh
# Deploy this checkout (/opt/kazumi/repo) on the server: sudo sh /opt/kazumi/repo/perper/update.sh
# Web files and the gateway are copied into /opt/kazumi; the Docker image is rebuilt only when the
# Flutter app's source changed since the last build (or with --rebuild).
set -eu
cd /opt/kazumi/repo
git pull --ff-only -q
P=perper

# Frontend: Caddy serves /opt/kazumi/web directly (precompressed), the container mounts it read-only.
rsync -a --delete --exclude='*.br' --exclude='*.gz' web/ /opt/kazumi/web/
(cd /opt/kazumi/web && node -e 'const z=require("zlib"),fs=require("fs");for(const f of fs.readdirSync(".").filter(f=>/\.(js|css|html|json)$/.test(f))){const b=fs.readFileSync(f);fs.writeFileSync(f+".br",z.brotliCompressSync(b));fs.writeFileSync(f+".gz",z.gzipSync(b,{level:9}))}')

# Gateway (login, provider fixes, danmaku): test the new copy before it replaces the running one.
(cd $P && python3 -m unittest -q test_gateway)
install -m 644 $P/gateway.py $P/danmaku.py $P/save-sorani-token.py $P/test_gateway.py /opt/kazumi/
if ! cmp -s $P/kazumi-gateway.service /etc/systemd/system/kazumi-gateway.service; then
  install -m 644 $P/kazumi-gateway.service /etc/systemd/system/ && systemctl daemon-reload
fi
systemctl restart kazumi-gateway

# App image: rebuild when the Flutter source tree differs from the one the current image was built from.
tree=$(git rev-parse HEAD:lib HEAD:linux HEAD:pubspec.yaml HEAD:pubspec.lock HEAD:Dockerfile | sha1sum | cut -c1-12)
if [ "${1:-}" = --rebuild ] || [ "$(cat /opt/kazumi/.built-tree 2>/dev/null)" != "$tree" ]; then
  nice docker build -q -t kazumiweb:perper . && echo "$tree" > /opt/kazumi/.built-tree
fi
docker compose -f $P/compose.yaml up -d

caddy validate --config /etc/caddy/Caddyfile >/dev/null && systemctl reload caddy
echo "kazumi updated to $(git log -1 --format='%h %s')"
