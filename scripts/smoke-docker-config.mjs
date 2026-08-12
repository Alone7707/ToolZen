import { readFileSync } from 'node:fs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const composeFile = readFileSync('docker-compose.yml', 'utf8')
// Docker Compose 配置文本。
const dockerfile = readFileSync('server/Dockerfile', 'utf8')
// 后端 Dockerfile 文本。

assert(composeFile.includes('build: ./server'), 'compose must build server service')
// 回归护栏：没有 pull_policy: build 时，docker compose up -d 见到旧镜像就复用，
// 改完代码部署上去仍是老版本且毫无提示（曾因此出现 /admin 返回 Cannot GET）。
assert(composeFile.includes('pull_policy: build'), 'compose must set pull_policy: build so `up -d` redeploys code changes instead of reusing a stale image')
// version 是已废弃的 Compose 文件格式声明，v2 直接忽略并告警，留着只会让人误以为它管用。
assert(!/^version:/m.test(composeFile), 'compose must not declare the obsolete top-level version key')
// SQLite 单文件存储：库文件、插件包、备份都在 data 目录，必须挂出来，否则容器重建即丢数据。
assert(composeFile.includes('./data:/app/data'), 'compose must mount the data volume so the SQLite file survives container rebuilds')
assert(composeFile.includes('DATA_DIR: /app/data'), 'compose must point DATA_DIR at the mounted volume')
// 回归护栏：SQLite 是唯一存储，compose 里不允许再出现独立数据库服务。
assert(!/\bmysql\b/i.test(composeFile), 'compose must not reference MySQL')
// 回归护栏：管理员的唯一来源是库里的 role，创始人靠播种产生。这几行漏掉等于全新部署起来后没人能进后台。
for (const key of ['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_SEED_ENABLED']) {
  assert(composeFile.includes(key + ':'), 'compose must pass ' + key + ' so the founder account can be seeded')
}
// 带外管理员机制已拆除，权限来源只有库内 role 一处。这行回来就意味着又多了一条不写库的提权旁路。
assert(!composeFile.includes('STORE_ADMIN_USER_IDS'), 'the out-of-band admin list was removed; admin rights now come from the users table only')
assert(composeFile.includes('CORS_ORIGINS:'), 'compose must pass CORS_ORIGINS')
assert(composeFile.includes('AUTH_RATE_LIMIT_MAX:'), 'compose must pass AUTH_RATE_LIMIT_MAX')
// 回归护栏：镜像里没有 server/.env，SMTP 只能靠 compose 透传，漏一行等于生产环境注册不可用。
for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USERNAME', 'SMTP_PASSWORD', 'SMTP_FROM']) {
  assert(composeFile.includes(key + ':'), 'compose must pass ' + key + ' (the image has no server/.env)')
}
assert(composeFile.includes('NODE_ENV: ${NODE_ENV:-production}'), 'compose must default NODE_ENV to production so security gates engage')

const envExample = readFileSync('server/.env.example', 'utf8')
// 环境变量模板文本。
for (const key of ['DB_SQLITE_FILE', 'DATA_DIR', 'CORS_ORIGINS', 'TRUST_PROXY_HOPS', 'AUTH_RATE_LIMIT_MAX', 'API_RATE_LIMIT_MAX']) {
  assert(envExample.includes(key + '='), '.env.example must document ' + key)
}
// 回归护栏：SQLite 只认库文件路径，不该再出现主机 / 端口 / 账号密码这类连接参数。
assert(!/^DB_(HOST|PORT|USERNAME|PASSWORD|DATABASE|CLIENT)=/m.test(envExample), '.env.example must not carry remote database connection settings')

const storeSource = readFileSync('server/src/store.ts', 'utf8')
// 商店服务源码文本。
assert(
  /export function isStoreAdmin\(user: AuthUser\): boolean \{\s*return isStoreFounder\(user\) \|\| String\(user\.role \|\| ''\) === 'admin'\s*\}/.test(storeSource),
  'store admin rights must come only from founder/admin database roles'
)
// 授予 / 回收管理员只认创始人。放宽成 isStoreAdmin，任何管理员都能自己拉一个同级出来。
assert(
  /export function canManageAdmins\(user: AuthUser\): boolean \{\s*return isStoreFounder\(user\)\s*\}/.test(storeSource),
  'canManageAdmins must stay founder-only'
)
assert(dockerfile.includes('FROM node:18-alpine'), 'Dockerfile must use Node 18 Alpine base image')
assert(dockerfile.includes('npm install --omit=optional'), 'Dockerfile must install production dependencies')
// better-sqlite3 是原生模块，Alpine 的 musl 用不了官方 glibc 预编译包，缺工具链镜像直接构建失败。
assert(/apk add[^\n]*python3[^\n]*make[^\n]*g\+\+/.test(dockerfile), 'Dockerfile must install the toolchain better-sqlite3 needs to compile on Alpine')
assert(dockerfile.includes('libstdc++'), 'Dockerfile must keep libstdc++ for the compiled better-sqlite3 binary')
assert(dockerfile.includes('RUN npm run build'), 'Dockerfile must build TypeScript server')
assert(dockerfile.includes('CMD') && dockerfile.includes('npm') && dockerfile.includes('start'), 'Dockerfile must start server through npm start')

console.log('smoke-docker-config: ok')
