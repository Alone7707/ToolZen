# ---------- 阶段一：构建后台管理前端与官网 ----------
# 两者同一个包（admin-frontend），只是两份 Vite 配置、两次构建。单独一阶段，
# Vite 那堆 devDependencies 不会留在运行镜像里。
#
# 基础镜像是 node:18，所以 admin-frontend 必须留在 Vite 5 —— Vite 6 起要求 Node 20。
FROM node:18-alpine AS admin-builder

WORKDIR /build

# 先只拷依赖清单，改前端源码时这层缓存仍然命中。
COPY admin-frontend/package.json ./admin-frontend/
RUN cd admin-frontend && npm install

COPY admin-frontend ./admin-frontend
# vite.config.ts 的 outDir 是 ../public/admin（相对配置文件位置），产物落在 /build/public/admin。
RUN cd admin-frontend && npm run build

# 官网：一次客户端构建（/build/public/site）+ 一次 SSR 构建，再由 scripts/prerender.mjs 把
# 三个路由渲染成 /build/public/site-templates 下的模板。必须在同一阶段跑完，
# 运行镜像里没有 Vue 也没有 Vite。
RUN cd admin-frontend && npm run site:build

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

# 后台管理前端产物，同理落在 /app/public/admin，对应 GET /admin。
COPY --from=admin-builder /build/public/admin ./public/admin

# 官网：site 是浏览器要的静态资源，site-templates 是 site-render.ts 读的预渲染模板。
# 两者都从构建阶段拿，不再从宿主机拷——官网已经不是手写 HTML 了，宿主机上那份可能根本没构建。
COPY --from=admin-builder /build/public/site ./public/site
COPY --from=admin-builder /build/public/site-templates ./public/site-templates

EXPOSE 3000

CMD ["npm", "start"]
