import { readFileSync } from 'node:fs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const composeFile = readFileSync('docker-compose.yml', 'utf8')
// Docker Compose 配置文本。
const dockerfile = readFileSync('server/Dockerfile', 'utf8')
// 后端 Dockerfile 文本。

assert(composeFile.includes('image: mysql:5.7'), 'compose must use MySQL 5.7')
assert(composeFile.includes('build: ./server'), 'compose must build server service')
assert(composeFile.includes('DB_HOST: mysql'), 'server must connect to mysql service by name')
assert(composeFile.includes('DB_CONNECT_RETRIES: 30'), 'server must wait for database readiness')
assert(composeFile.includes('./scripts/init.sql:/docker-entrypoint-initdb.d/init.sql'), 'compose must mount init.sql')
assert(composeFile.includes('depends_on:'), 'server must depend on mysql')
assert(dockerfile.includes('FROM node:18-alpine'), 'Dockerfile must use Node 18 Alpine base image')
assert(dockerfile.includes('RUN npm install --omit=optional'), 'Dockerfile must install production dependencies')
assert(dockerfile.includes('RUN npm run build'), 'Dockerfile must build TypeScript server')
assert(dockerfile.includes('CMD') && dockerfile.includes('npm') && dockerfile.includes('start'), 'Dockerfile must start server through npm start')

console.log('smoke-docker-config: ok')

