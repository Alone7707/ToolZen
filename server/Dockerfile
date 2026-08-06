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

EXPOSE 3000

CMD ["npm", "start"]
