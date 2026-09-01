# ---------- 阶段一：构建后台管理前端 ----------
# 单独一阶段，Vite 那堆 devDependencies 不会留在运行镜像里。
FROM node:18-alpine AS admin-builder

WORKDIR /build

# 先只拷依赖清单，改前端源码时这层缓存仍然命中。
COPY admin-frontend/package.json ./admin-frontend/
RUN cd admin-frontend && npm install

COPY admin-frontend ./admin-frontend
# vite.config.ts 的 outDir 是 ../public/admin（相对配置文件位置），产物落在 /build/public/admin。
RUN cd admin-frontend && npm run build

# ---------- 阶段二：服务端运行镜像 ----------
FROM node:18-alpine

WORKDIR /app

# better-sqlite3 是原生模块，Alpine 用 musl，官方预编译包（glibc）不可用，必须现场编译。
# libstdc++ 是编出来的 .node 的运行期依赖，必须常驻；编译工具链装成虚拟包，装完即删。
RUN apk add --no-cache libstdc++

COPY package.json ./
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
  && npm install --omit=optional \
  && apk del .build-deps

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# 官方插件源码。main.ts 用 join(__dirname, '../public/plugins') 找它，__dirname 是 /app/dist，
# 所以必须落在 /app/public/plugins。此前镜像根本没拷 public/，容器里 /plugins/* 一直是 404。
COPY public/plugins ./public/plugins
COPY public/site ./public/site

# 后台管理前端产物，同理落在 /app/public/admin，对应 GET /admin。
COPY --from=admin-builder /build/public/admin ./public/admin

EXPOSE 3000

CMD ["npm", "start"]
