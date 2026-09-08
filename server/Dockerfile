# ---------- 阶段一：编译 API ----------
# Docker 镜像只承载 API 服务；官网与后台前端由统一前端站点构建和部署。
FROM node:18-alpine AS api-builder

WORKDIR /app

# better-sqlite3 需要在 Alpine 的 musl 环境中编译，避免把宿主机 ABI 带进镜像。
COPY package.json ./
COPY tsconfig.json ./
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
  && npm install --omit=optional \
  && apk del .build-deps

COPY src ./src
RUN npm run build

# ---------- 阶段二：API 运行镜像 ----------
FROM node:18-alpine

WORKDIR /app

# better-sqlite3 的运行期动态库。
RUN apk add --no-cache libstdc++

COPY package.json ./
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
  && npm install --omit=dev --omit=optional \
  && apk del .build-deps

COPY --from=api-builder /app/dist ./dist

# SQLite、插件包、备份和桌面安装包均写入 /app/data，由 compose 挂载持久化。
RUN mkdir -p /app/data

EXPOSE 3000

CMD ["npm", "start"]
