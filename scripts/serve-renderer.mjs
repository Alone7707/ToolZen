import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'

const port = Number(process.env.PORT || 4173)
// 静态预览服务端口。

const rootDir = resolve(process.argv[2] || 'desktop-client/out/renderer')
// 静态资源根目录。

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
}
// 常见文件类型映射。

/** 解析请求路径对应的文件路径。 */
function resolveFilePath(url) {
  const requestPath = decodeURIComponent(new URL(url, `http://127.0.0.1:${port}`).pathname)
  // 请求路径。

  const cleanPath = requestPath === '/' ? '/index.html' : requestPath
  // 规范化后的请求路径。

  const filePath = resolve(join(rootDir, cleanPath))
  // 请求映射到的文件路径。

  if (!filePath.startsWith(rootDir)) {
    return join(rootDir, 'index.html')
  }

  if (!existsSync(filePath)) {
    return join(rootDir, 'index.html')
  }

  if (statSync(filePath).isDirectory()) {
    return join(filePath, 'index.html')
  }

  return filePath
}

/** 响应静态文件内容。 */
function serveFile(request, response) {
  const filePath = resolveFilePath(request.url || '/')
  // 待响应文件路径。

  const extension = extname(filePath)
  // 文件扩展名。

  response.setHeader('Content-Type', mimeTypes[extension] || 'application/octet-stream')
  createReadStream(filePath).pipe(response)
}

const server = createServer(serveFile)
// HTTP 静态服务器。

server.listen(port, '127.0.0.1', () => {
  console.log(`Renderer preview: http://127.0.0.1:${port}`)
})
