# 后端部署文档

AToolBox 服务端（`server/`）的部署说明。涵盖 Docker Compose 与裸机两种方式、环境变量清单、反向代理、备份与排障。

---

## 1. 服务概览

| 项 | 说明 |
| --- | --- |
| 技术栈 | Node.js 18 + Express 4 + TypeScript |
| 存储 | SQLite（`better-sqlite3`，单文件嵌入式，**无需独立数据库服务**） |
| 监听 | `0.0.0.0:${PORT}`，默认 3000 |
| 数据目录 | `DATA_DIR`，默认 `<启动目录>/data` |
| 健康检查 | `GET /api/health/db` |
| 静态资源 | `/plugins/*`（官方内置插件）、`/store-packages/*`（商店上传的插件包） |

**关键设计：本服务没有降级存储。** 库文件打不开时进程直接 `exit(1)`，不会以"半可用"状态对外提供服务。因此容器的 `restart: always` 配合数据卷挂载是必需的，不是可选优化。

### 数据目录结构

```text
data/
├── atoolbox.db          # SQLite 主库（10 张表）
├── atoolbox.db-wal      # WAL 日志，运行期存在
├── atoolbox.db-shm      # 共享内存索引，运行期存在
├── runtime-config.json  # 运行时配置覆盖（可选）
└── store-packages/      # 商店插件包，按 <code>/<version>/ 分层
```

备份时这一个目录就是全部状态。`-wal` / `-shm` 是 SQLite 的运行期文件，热备份需一并复制，或先停服再复制 `.db`。

---

## 2. 前置要求

| 部署方式 | 要求 |
| --- | --- |
| Docker | Docker 20.10+、Docker Compose v2 |
| 裸机 | Node.js 18 LTS 及以上；`better-sqlite3` 需要在目标机编译，Linux 上通常有预编译包，无包时需 `python3` / `make` / `g++` |

---

## 3. 方式一：Docker Compose（推荐）

### 3.1 准备环境变量

`docker-compose.yml` 用 `${VAR:-默认值}` 语法插值，Compose 只从**仓库根目录的 `.env`** 或当前 shell 环境读取这些变量。容器内不存在 `server/.env`（Dockerfile 未拷贝），所以**容器的配置完全由 compose 的 `environment:` 决定**。

在仓库根目录新建 `.env`：

```bash
# 必改：强随机密钥，泄露等于所有用户 token 可伪造
JWT_SECRET=用 openssl rand -hex 32 生成的值

# 必配：商店发布权限白名单（用户 ID，逗号分隔）
# 商店插件会被其他用户的客户端当作远程代码加载执行，
# NODE_ENV=production 下不配置则发布/审核接口一律拒绝
STORE_ADMIN_USER_IDS=1

# 浏览器跨域来源白名单；桌面客户端不带 Origin，留空不影响它
CORS_ORIGINS=

# Nginx 等反代后面填 1，否则限流只能看到代理 IP，形同虚设
TRUST_PROXY_HOPS=1

NODE_ENV=production
```

生成密钥：

```bash
openssl rand -hex 32
```

### 3.2 补齐 SMTP（否则生产环境无法注册）

注册接口依赖邮箱验证码，`NODE_ENV=production` 且未配 SMTP 时注册直接返回 500（只有开发环境才会把验证码打到控制台）。`docker-compose.yml` 已透传 SMTP 变量，在根 `.env` 里填好即可：

```bash
SMTP_HOST=smtp.qq.com
SMTP_PORT=465
SMTP_USERNAME=you@qq.com
SMTP_PASSWORD=邮箱授权码，不是登录密码
SMTP_FROM=
```

**两个容易踩的点：**

- 根 `.env` 只被 Compose 用来给 `${VAR}` 插值，**不会自动注入容器**。容器里能拿到什么，完全由 `environment:` 白名单决定——往 `.env` 里加了新变量，compose 文件里没对应行，等于没加。
- 镜像里**没有 `server/.env`**（`Dockerfile` 只拷 `package.json` / `tsconfig.json` / `src`）。`main.ts:24-25` 的 dotenv 在容器里找 `/app/server/.env` 与 `/app/.env`，两个都不存在。所以 Docker 部署改 `server/.env` 无效，必须改根 `.env`。

判定条件是 `email.ts:64-67`：`SMTP_HOST`、`SMTP_USERNAME`、`SMTP_PASSWORD` 三项必须同时非空，缺一即视为未配置。改完 `.env` 后需要 `docker compose up -d`（环境变量在创建容器时固化，`restart` 不会重新读取）。

### 3.3 启动

```bash
# 首次构建并后台启动
docker compose up -d --build

# 查看启动日志，确认建表与监听
docker compose logs -f server
```

启动成功的标志：

```text
AToolBox server running at http://localhost:3000
已连接 SQLite /app/data/atoolbox.db
[email] SMTP 已配置，注册邮箱验证码将真实发信
```

### 3.4 验证

```bash
curl http://localhost:3000/api/health/db
# {"code":200,"message":"success","data":{"connected":true,"driver":"sqlite","database":"SQLite /app/data/atoolbox.db"}}
```

### 3.5 常用运维命令

```bash
docker compose ps                  # 状态
docker compose logs -f --tail=100 server
docker compose restart server      # 重启
docker compose down                # 停止并删除容器（data 卷是宿主目录，不受影响）
docker compose up -d --build       # 改代码后重新构建
```

### 3.6 构建注意事项

- **镜像基于 `node:18-alpine`。** Alpine 用 musl，`better-sqlite3` 的官方 glibc 预编译包不可用，必须现场编译。Dockerfile 已经把 `python3 / make / g++` 装成虚拟包（`.build-deps`）编完即删，并常驻 `libstdc++` 供编出来的 `.node` 运行期使用。改动这段前先想清楚，删掉 `libstdc++` 会在**运行期**而不是构建期报错。
- **仓库当前没有 `.dockerignore`。** `server/node_modules`、`server/dist`、`server/data`（含你的 SQLite 库文件）都会被打进构建上下文，构建慢且不必要。建议新建 `server/.dockerignore`：

  ```text
  node_modules
  dist
  data
  .env
  ```

---

## 4. 方式二：裸机部署

### 4.1 构建

```bash
cd server
npm install --omit=optional
npm run build        # tsc → dist/
```

### 4.2 配置

复制模板并按需修改：

```bash
cp .env.example .env
```

`dotenv` 的加载顺序是 `<cwd>/server/.env` → `<cwd>/.env`（先到先得，已存在的键不会被覆盖）。因此：

- 在**仓库根目录**启动 → 读 `server/.env`
- 在 **`server/` 目录**启动 → 读 `server/.env`（即当前目录的 `.env`）

两种方式都能命中 `server/.env`，但 `DATA_DIR` 的默认值 `<cwd>/data` 会随启动目录变化，**务必固定启动目录，或显式设置 `DATA_DIR` 绝对路径**。

### 4.3 启动

```bash
cd server && npm start        # node dist/main.js
```

### 4.4 用 systemd 托管

`/etc/systemd/system/atoolbox.service`：

```ini
[Unit]
Description=AToolBox Server
After=network.target

[Service]
Type=simple
User=atoolbox
WorkingDirectory=/opt/atoolbox/server
ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
EnvironmentFile=/opt/atoolbox/server/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now atoolbox
sudo journalctl -u atoolbox -f
```

`WorkingDirectory` 必须固定——`DATA_DIR` 默认值和商店插件包路径都相对它解析（见 §8）。

---

## 5. 环境变量清单

### 5.1 核心

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口 |
| `NODE_ENV` | 空 | 设为 `production` 才会启用全部安全闸门 |
| `DATA_DIR` | `<cwd>/data` | 数据目录；Docker 里必须指向挂载卷 |
| `DB_SQLITE_FILE` | `<DATA_DIR>/atoolbox.db` | 库文件路径，相对路径按启动目录解析 |
| `DB_CONNECT_RETRIES` | `1` | 库文件被独占时的重试次数 |
| `DB_CONNECT_RETRY_DELAY_MS` | `2000` | 重试间隔 |

### 5.2 安全（生产必配）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `JWT_SECRET` | `personal_tools_secret` | **生产环境为空或等于 `change_me` / `personal_tools_secret` 时进程直接抛错退出** |
| `STORE_ADMIN_USER_IDS` | 空 | 商店管理员用户 ID，逗号分隔。**带外信任根**：不在库里，任何越权写库的 bug 都无法借它提权，也用来指定第一个管理员（引导）。生产环境未配置且库内无 `role='admin'` 用户 → 发布/审核接口全拒 |
| `CORS_ORIGINS` | 空 | 浏览器跨域白名单，含协议与端口，逗号分隔。生产环境留空 → 拒绝所有带 Origin 的跨域请求（桌面客户端不带 Origin，不受影响） |
| `TRUST_PROXY_HOPS` | `0` | 前置反代层数。反代后面不设为 ≥1，限流只会看到代理 IP |

### 5.3 限流

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `RATE_LIMIT_WINDOW_MS` | `60000` | 窗口长度，下限 1000 |
| `AUTH_RATE_LIMIT_MAX` | `30` | `/api/auth/*` 单 IP 配额（防撞库，单独更严） |
| `API_RATE_LIMIT_MAX` | `600` | `/api/*` 单 IP 配额 |
| `RATE_LIMIT_DISABLED` | 空 | 设为 `true` 关闭限流，**仅限本地调试** |

### 5.4 邮件（注册验证码）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SMTP_HOST` | 空 | 未配置时：开发环境把验证码打到控制台；生产环境拒绝注册 |
| `SMTP_PORT` | `465` | |
| `SMTP_SECURE` | 按端口推断 | 465 填 `true`；25 / 587 填 `false` |
| `SMTP_USERNAME` | 空 | 也接受旧名 `SMTP_USER` |
| `SMTP_PASSWORD` | 空 | 邮箱**授权码**，不是登录密码 |
| `SMTP_FROM` | 同 `SMTP_USERNAME` | 发件人展示地址 |
| `EMAIL_CODE_TTL_SECONDS` | `600` | 验证码有效期，下限 60 |
| `EMAIL_CODE_RESEND_SECONDS` | `60` | 重发冷却，下限 10 |

### 5.5 图床（头像上传）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `IMAGE_BED_URL` | `https://img.770733914.xyz` | K-Vault 图床根地址 |
| `IMAGE_BED_TOKEN` | 空 | K-Vault API Token，**仅服务端使用，禁止下发到客户端** |

### 5.6 权限模型与第一个管理员

权限有两个来源，`store.ts` 的 `isStoreAdmin` 两个都认：

| 来源 | 位置 | 用途 |
| --- | --- | --- |
| `STORE_ADMIN_USER_IDS` | 环境变量 | 带外信任根。不在库里，越权写库也无法借它提权；后台把角色改错锁死时靠它破门 |
| `users.role = 'admin'` | 数据库 | 日常管理员，由后台授予/回收 |

`users.role` 三档，注册一律给最小权限（`user`），**不做「首个注册用户自动提升为管理员」**——公开注册的部署里那等于把后台送给最快的人：

| 角色 | 能做什么 |
| --- | --- |
| `user` | 只能用插件 |
| `developer` | 加上：建草稿 / 上传插件包 / 送审（`POST /api/dev/plugins`、`/package`、`/submit`） |
| `admin` | 加上：发布与驳回（`/publish`、`/reject`）、进后台改别人角色 |

**首次部署的引导顺序：**

```bash
# 1. 先注册你自己的账号（此时 role=user，还没有任何管理员）
# 2. 查出用户 ID
docker compose exec server sh -c "sqlite3 /app/data/atoolbox.db 'SELECT id,username FROM users'"
# 3. 写进根 .env 并重建容器
#    STORE_ADMIN_USER_IDS=1
docker compose up -d
# 4. 此后即可用该账号调后台接口给别人授权
curl -X PUT http://<host>:3000/api/admin/users/2/role \
  -H 'Content-Type: application/json' -H "Authorization: Bearer <token>" \
  -d '{"role":"developer"}'
```

后台接口（管理界面尚未实现，先以接口形态可用）：

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/admin/users` | admin | 用户列表，不含密码哈希 |
| `PUT /api/admin/users/:id/role` | admin | 授予 / 回收角色；**不允许改自己的角色**，避免手滑把自己降级导致整个后台没人能进 |

开发环境（`NODE_ENV != production`）且未配 `STORE_ADMIN_USER_IDS` 时，任意登录用户拥有全部权限——这是本地调试便利分支，生产环境不会走到。回归护栏见 `pnpm smoke:store-roles`。

---

## 6. 上线前检查清单

- [ ] `JWT_SECRET` 已换成 `openssl rand -hex 32` 的强随机值
- [ ] `NODE_ENV=production`
- [ ] `STORE_ADMIN_USER_IDS` 已指定（第一个管理员靠它引导，见 §5.6）
- [ ] 反代后面 `TRUST_PROXY_HOPS=1`
- [ ] 需要开放注册 → 根 `.env` 里 `SMTP_HOST` / `SMTP_USERNAME` / `SMTP_PASSWORD` 三项都已填（Docker 部署改 `server/.env` 无效，见 §8.3）
- [ ] `data/` 目录已挂载/备份，且不在 Git 里（根 `.gitignore` 已忽略 `data/`、`backups/`、`.env`）
- [ ] `server/.env` 未提交（`.gitignore` 已忽略 `.env`）
- [ ] 已跑 `pnpm smoke:docker-config` 校验编排与 Dockerfile 未被改坏

启动日志里出现下面任一行，说明还有配置没做完：

```text
[security] JWT_SECRET 使用默认/弱值，仅可用于本地开发，生产环境务必替换
[security] 未配置 CORS_ORIGINS，将拒绝所有带 Origin 的跨域请求；桌面客户端不受影响。
[email] 未配置 SMTP，注册接口会因发不出验证码而失败
```

---

## 7. Nginx 反向代理 + HTTPS

```nginx
server {
    listen 443 ssl http2;
    server_name atoolbox.example.com;

    ssl_certificate     /etc/letsencrypt/live/atoolbox.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/atoolbox.example.com/privkey.pem;

    # 插件包与头像上传体积可能偏大
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }
}

server {
    listen 80;
    server_name atoolbox.example.com;
    return 301 https://$host$request_uri;
}
```

配套把 `TRUST_PROXY_HOPS` 设为 `1`（多层代理则为实际层数），否则 `X-Forwarded-For` 不被信任，限流会把所有请求算到代理 IP 头上。

---

## 8. 已知部署坑

这三条是当前代码的真实行为，部署前务必知晓。

### 8.1 Docker 镜像不含 `server/public/`，官方内置插件会 404

`server/Dockerfile` 只拷贝了 `package.json`、`tsconfig.json`、`src`，**没有拷贝 `public/`**。而三个官方插件（JSON 工具箱、取色器、悬浮图片）的 `entryUrl` 指向 `/plugins/demo-*/index.js`，由 `express.static` 从 `public/plugins` 提供。

后果：容器化部署后，客户端加载这三个官方插件会拿到 404。

修复方式——在 Dockerfile 的 `RUN npm run build` 之前补一行：

```dockerfile
COPY public ./public
```

### 8.2 商店插件包路径硬编码，不跟随 `DATA_DIR`

`server/src/store.ts` 里商店包目录写死为 `join(process.cwd(), 'data', 'store-packages')`，**不走 `getDataDir()`**。

- Docker 下 `cwd=/app`、`DATA_DIR=/app/data`，两者恰好一致，没问题；
- 裸机下若把 `DATA_DIR` 指向别处（如 `/var/lib/atoolbox`），库文件会去新路径，而插件包仍留在 `<启动目录>/data/store-packages`，数据被拆成两处，备份容易漏。

裸机部署建议：要么不改 `DATA_DIR` 只固定启动目录，要么两处路径一起确认。

### 8.3 容器里没有 `server/.env`，SMTP 只能从根 `.env` 走 compose 透传

`server/Dockerfile` 不拷贝 `.env`，`main.ts:24-25` 的 dotenv 在容器里找不到任何配置文件。容器的环境变量**只有** `docker-compose.yml` 的 `environment:` 白名单那一份。

后果：在云主机上改 `server/.env` 加 SMTP，重启后依旧报「未配置 SMTP」。正确做法见 §3.2——改根 `.env`，且 compose 里必须有对应的 `SMTP_*: ${SMTP_*:-}` 行（已补齐）。

这条对所有变量都成立：以后新增任何环境变量，Docker 部署都要同时改根 `.env` 和 `docker-compose.yml` 两处。

---

## 9. 备份与恢复

### 9.1 备份

停服冷备最稳妥：

```bash
docker compose stop server
tar czf atoolbox-backup-$(date +%F).tar.gz data/
docker compose start server
```

不便停服时用 SQLite 自带的在线备份（会正确处理 WAL）：

```bash
docker compose exec server \
  sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /app/data/atoolbox.db ".backup /app/data/backup.db"'
```

直接 `cp` 单个 `.db` 文件而不带 `-wal` 是**不安全**的，会丢掉尚未 checkpoint 的事务。

### 9.2 恢复

```bash
docker compose down
rm -f data/atoolbox.db data/atoolbox.db-wal data/atoolbox.db-shm
tar xzf atoolbox-backup-2026-08-06.tar.gz
docker compose up -d
```

### 9.3 表结构自愈

`ensureSchema()` 在每次启动时按 `TABLES` 定义建表（`CREATE TABLE IF NOT EXISTS`），**从不执行 DROP**。所以：

- 新增表/字段：重启即生效，无需手工迁移；
- 删除表：旧库里的残留表会一直留着，只是代码不再读写它。用 `pnpm db:check` 查看残留，`pnpm db:reset --yes` 清空重建（会先备份到 `backups/`）。

---

## 10. 升级流程

```bash
git pull
pnpm smoke:docker-config          # 编排与 Dockerfile 未被改坏
pnpm --filter server typecheck    # 类型检查
docker compose up -d --build      # 重建并滚动起来
docker compose logs -f server     # 盯启动日志
curl http://localhost:3000/api/health/db
```

回滚：

```bash
git checkout <上一个可用 tag 或 commit>
docker compose up -d --build
```

数据目录不随代码回滚，`ensureSchema()` 只增不删，因此向后回滚通常安全；但如果新版本新增了字段并写入了数据，回退到旧版后这些字段会被忽略。

---

## 11. 客户端接入

桌面客户端默认连 `http://192.3.90.246:3000`，来自 `desktop-client/src/main/index.ts:104` 的 `defaultSettings.apiBaseUrl`（可用环境变量 `ATOOLBOX_API_BASE_URL` 覆盖，见下）。

> **当前没有修改后端地址的界面入口。** 设置页只有 WebDAV 的「服务器地址 URL」（绑定 `settings.webdavUrl`），与后端 API 无关；`apiBaseUrl` 没有任何输入框绑定。

现有三种改法：

**① 改本地数据文件（对已经跑过的客户端唯一可靠的方式）**

```text
打包版：%APPDATA%\AToolBox\atoolbox-data.json
开发版：%APPDATA%\desktop-client\atoolbox-data.json
```

改 `settings.apiBaseUrl` 后重启客户端。路径也可用环境变量 `ATOOLBOX_DATA_PATH` 覆盖（`main/index.ts:325`）。

**② 环境变量 `ATOOLBOX_API_BASE_URL`（仅首次运行有效）**

`normalizeSettings()` 的合并顺序是 `{ ...defaultSettings, ...已存设置 }`（`main/index.ts:128-134`），已存值优先。而 `App.vue:146` 的 reactive 初值里硬编码了 `'http://localhost:3000'`，用户在设置页保存过一次后，这个值就被写进数据文件并永久压过环境变量。**所以这个变量只在本地还没有 `settings.apiBaseUrl` 时生效。**

**③ 加设置项**（推荐，尚未实现）：在 `PreferencesPanel.vue` 补一个绑定 `settings.apiBaseUrl` 的输入框即可，主进程侧 `normalizeSettings` 已经透传该字段，`testSyncConnection` IPC（打 `/api/health/db`）也已就绪但渲染层从未调用。

客户端由 Electron 主进程发起请求，**不带 `Origin` 头**，所以 `CORS_ORIGINS` 留空不影响桌面端；只有用浏览器直连 API 时才需要配。

---

## 12. 排障

| 现象 | 原因与处理 |
| --- | --- |
| 容器起来就退，日志有 `[fatal] 无法打开数据库` | `data` 卷权限不对或库文件被独占。检查宿主目录属主，或调大 `DB_CONNECT_RETRIES` |
| 启动抛 `生产环境必须设置强随机 JWT_SECRET` | `NODE_ENV=production` 但 `JWT_SECRET` 为空/默认值 |
| 接口一律 503，`message` 为"数据库不可用" | 库文件在运行期变得不可读（磁盘满、被删、权限变更）。看 `/api/health/db` 的 `database` 字段确认实际路径 |
| 注册收不到验证码 | SMTP 未配置或未透传进容器（§3.2）。开发环境下验证码在服务端控制台 |
| 商店发布返回 403 | 当前账号既不在 `STORE_ADMIN_USER_IDS` 里，`users.role` 也不是 `admin`（见 §5.6） |
| 上传插件包返回 403 | 需要 `developer` 或 `admin` 角色，让管理员调 `PUT /api/admin/users/:id/role` 授予 |
| 浏览器调 API 报 CORS | `CORS_ORIGINS` 未包含来源，注意要带协议和端口且结尾不加 `/` |
| 限流误伤，所有人共用配额 | 反代后面没设 `TRUST_PROXY_HOPS` |
| 官方插件加载 404 | Docker 镜像未含 `public/`（§8.1） |
| 构建时 `better-sqlite3` 编译失败 | Alpine 缺工具链。确认 Dockerfile 里 `python3 / make / g++` 那行没被删 |

查看实际生效的配置：

```bash
docker compose exec server env | grep -E 'PORT|DATA_DIR|NODE_ENV|TRUST_PROXY|RATE_LIMIT'
```

---

## 13. 相关文件

| 路径 | 用途 |
| --- | --- |
| `docker-compose.yml` | 编排 |
| `server/Dockerfile` | 镜像构建 |
| `server/.env.example` | 环境变量模板 |
| `server/src/main.ts` | 入口、路由、启动流程 |
| `server/src/db/index.ts` | 数据目录与库文件路径解析 |
| `server/src/db/schema.ts` | 表结构定义（`ensureSchema`） |
| `server/src/store.ts` | 插件商店与管理员校验 |
| `server/src/email.ts` | SMTP 与验证码 |
| `scripts/db-reset.mjs` | `pnpm db:check` / `pnpm db:reset` |
| `scripts/smoke-docker-config.mjs` | `pnpm smoke:docker-config` |
| `scripts/smoke-store-roles.mjs` | `pnpm smoke:store-roles`，权限闸门回归护栏 |
