# syntax=docker/dockerfile:1
# PoseWear 预览服务（无框架、零运行时 npm 依赖）
# 构建：docker build -t posewear .
# 运行：docker run --rm -p 8787:8787 --env-file test/.env.public posewear
FROM node:22-slim

# ImageMagick 用于服装集设计板的缩略图（alpine 版缺 JPEG/WebP delegate，这里用 Debian）。
RUN apt-get update \
 && apt-get install -y --no-install-recommends imagemagick ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

ENV NODE_ENV=production \
    PORT=8787 \
    POSEWEAR_BIND=0.0.0.0 \
    POSEWEAR_HOSTS=* \
    NODE_OPTIONS=--dns-result-order=ipv4first

EXPOSE 8787
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/app.js').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "scripts/preview.mjs"]
