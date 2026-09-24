# 后端部署文档

ToolZen 服务端（`server/`）的部署说明。涵盖 Docker Compose 与裸机两种方式、环境变量清单、反向代理、备份与排障。

---

## 1. 服务概览

| 项 | 说明 |
| --- | --- |
| 技术栈 | Node.js 18 + Express 4 + TypeScript |
| 存储 | SQLite（`better-sqlite3`，单文件嵌入式，**无需独立数据库服务**） |
| 监听 | `0.0.0.0:${PORT}`，默认 3000 |
| 数据目录 | `DATA_DIR`，默认 `<启动目录>/data` |
| 健康检查 | `GET /api/health/db` |
| 前端页面 | 由统一前端站点托管 `server/admin-frontend/dist`，提供 `/`、`/plugins`、`/download` 与 `/admin` |
| API 静态资源 | `/store-packages/*`（商店上传的插件包） |

**关键设计：本服务没有降级存储。** 库文件打不开时进程直接 `exit(1)`，不会以"半可用"状态对外提供服务。因此容器的 `restart: always` 配合数据卷挂载是必需的，不是可选优化。

### 数据目录结构

```text
data/
├── toolzen.db          # SQLite 主库（9 张表，含后台改过的配置 system_settings）
├── toolzen.db-wal      # WAL 日志，运行期存在
├── toolzen.db-shm      # 共享内存索引，运行期存在
├── runtime-config.json  # 运行时配置覆盖（可选）
├── backups/             # 后台「数据备份」页生成的完整包（库 + 插件包），只留最近 10 份；
│                        # 另有 pre-restore-<时间戳>/ 存底目录，是还原过的后悔药（见 §9.2）
├── restore-pending/     # 已暂存、待下次启动应用的还原包（见 §9.2）
├── store-packages/      # 商店插件包，按 <code>/<version>/ 分层；跟着 DATA_DIR 走，见 §9.4
└── app-releases/        # 桌面客户端安装包，按 <发布记录 id>/package<ext> 存放（见 §5.7，占盘最大的一项）
```

备份时这一个目录就是全部状态。`-wal` / `-shm` 是 SQLite 的运行期文件，热备份需一并复制，或先停服再复制 `.db`。

`backups/` 刻意放在同一个目录下，为的是 Docker 只挂一个卷就能把备份一并带到宿主机上；但也正因如此，它与主库同盘同卷，**挡不住磁盘损坏与卷被误删**——真正的异地副本要靠把整个 `data/` 同步出去（见 §9）。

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

# 首个管理员（创始人）账号：库里一个用户都没有时自动建出来。
# 留空 ADMIN_PASSWORD 则随机生成，只在创建那一次打印到启动日志，务必当场抄走。
ADMIN_USERNAME=admin
ADMIN_PASSWORD=
ADMIN_EMAIL=admin@example.com

# 浏览器跨域来源白名单；官网和后台部署在 https://toolzen.top 与 https://www.toolzen.top，
# API 部署在 https://api.toolzen.top
# 这里填写前端来源，不填写 API 地址本身；桌面客户端不带 Origin，不受影响
# 裸域与 www 都要列：白名单是精确字符串比较，只写 www 的话用户从裸域进来时浏览器发的
# Origin 是 https://toolzen.top，命不中就直接不回任何 CORS 头，页面上的接口全挂
CORS_ORIGINS=https://toolzen.top,https://www.toolzen.top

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
- 镜像里**没有任何 `.env`**（`Dockerfile` 只拷 `package.json` / `tsconfig.json` / `src`，`server/.dockerignore` 又把 `.env*` 挡在构建上下文外）。`main.ts` 的 `loadEnvFiles()`（`:79`）在容器里依次找 `/app/.env.production`、`/app/.env`、`/app/.env`，一个都不存在，日志会打一行 `[env] production 档，未找到任何 .env 文件，全部取进程环境变量`——这是 Docker 下的正常现象。所以 Docker 部署改 `server/.env*` 无效，必须改根 `.env`。

判定条件是 `email.ts` 的 `isEmailSendingConfigured()`：`SMTP_HOST`、`SMTP_USERNAME`、`SMTP_PASSWORD` 三项必须同时非空，缺一即视为未配置。改完 `.env` 后需要 `docker compose up -d`（环境变量在创建容器时固化，`restart` 不会重新读取）。

**也可以不动 `.env`**：进后台 `/admin` → 邮件设置，直接填这几项，保存即生效（配置存库，优先级高于环境变量，见 [5.0](#50-先看这一条哪些能在后台改哪些只认环境变量)）。已经跑起来的容器改 SMTP 走这条路更快，不用重建。

### 3.3 启动

```bash
# 构建并后台启动。compose 里配了 pull_policy: build，每次 up 都会重新构建，
# 不用记着加 --build（见 3.5）。
docker compose up -d

# 查看启动日志，确认建表与监听
docker compose logs -f server
```

启动成功的标志：

```text
ToolZen server running at http://localhost:3000
已连接 SQLite /app/data/toolzen.db
[email] SMTP 已配置，注册邮箱验证码将真实发信
```

### 3.4 验证

```bash
curl http://localhost:3000/api/health/db
# {"code":200,"message":"success","data":{"connected":true,"driver":"sqlite","database":"SQLite /app/data/toolzen.db"}}
```

### 3.5 常用运维命令

```bash
docker compose ps                  # 状态
docker compose logs -f --tail=100 server
docker compose restart server      # 重启（只重启进程，不重新构建、不重读 .env）
docker compose down                # 停止并删除容器（data 卷是宿主目录，不受影响）
docker compose up -d               # 改代码或改根 .env 后重新部署
```

**`up -d` 就是部署命令，不需要 `--build`。** `docker-compose.yml` 里给 server 服务配了 `pull_policy: build`，每次 `up` 都会走一遍构建。默认策略是 `missing`——本地有这个镜像就直接复用，改完代码 `up -d` 上去还是老版本且**毫无提示**，曾因此出现过 `/admin` 返回 `Cannot GET /admin/`（见 §8.3）。层缓存照常生效，没改动的部分几秒就过，不会真的重编 `better-sqlite3`。

> `pull_policy: build` 需要 Compose v2.6+（`docker compose version` 可查）。更老的版本会忽略这一行，那就得手动加回 `--build`。

### 3.6 构建注意事项

- **镜像基于 `node:18-alpine`。** Alpine 用 musl，`better-sqlite3` 的官方 glibc 预编译包不可用，必须现场编译。Dockerfile 已经把 `python3 / make / g++` 装成虚拟包（`.build-deps`）编完即删，并常驻 `libstdc++` 供编出来的 `.node` 运行期使用。改动这段前先想清楚，删掉 `libstdc++` 会在**运行期**而不是构建期报错。
- **构建上下文由 `server/.dockerignore` 收窄。** 排除的是「镜像内应当重新生成、而非从宿主机搬运」的产物，以及不该出现在构建上下文里的密钥：

  ```text
  node_modules                 # 宿主机是 pnpm 符号链接结构，拷进去全是断链；
  admin-frontend/node_modules  # 且 better-sqlite3 按宿主机 ABI 编的，Alpine（musl）加载不了
  dist                         # 服务端 tsc 产物，镜像内重新构建
  admin-frontend               # 前端源码不进入 API 镜像
  data                         # 运行期数据（SQLite 库、插件包、备份），挂载卷提供
  .env
  .env.*                       # .env.development / .env.production 里是真密钥
  !.env.example
  *.log
  ```

  `.env.*` 这一行是必需的：裸 `.env` 匹配不到带后缀的分档文件。虽然 Dockerfile 本来就不 `COPY` 它们，但构建上下文是整份打包发给 docker daemon 的，密钥不该进那个包。同样的规则也写在根 `.gitignore` 里。

- **API 镜像不构建前端。** 官网与后台在统一前端项目中通过一次 Vite 构建输出，详见 [site.md](site.md)。
- **前端与 API 分开部署。** 前端构建产物位于 `server/admin-frontend/dist`，API 镜像不复制前端源码或产物。

---

## 4. 方式二：裸机部署

### 4.1 构建

API 服务使用以下构建步骤：

```bash
pnpm install
pnpm --filter server build        # tsc → server/dist/
```

`pnpm build`（根）额外构建桌面端和统一前端；API Docker 构建只处理 `server`。

只想装服务端运行期依赖（不构建前端、产物从别处拷过来）时，仍可以用 npm：

```bash
cd server && npm install --omit=optional && npm run build
```

### 4.2 配置

复制模板并按需修改：

```bash
cp .env.example .env
```

加载顺序由 `main.ts` 的 `loadEnvFiles()`（`:79`）决定，**先到先得**——dotenv 从不覆盖已存在的键，所以靠前的赢：

1. `server/.env.<档名>` —— 档名取 `APP_ENV` → `NODE_ENV` → 默认 `development`
2. `server/.env` —— 不分环境的本机覆盖
3. `<启动目录>/.env` —— 仓库根那份（启动目录就是 `server/` 时与第 2 项同一个文件，会去重）

真实进程环境变量（systemd 的 `Environment=`、docker compose 注入的那些）优先级最高，上面三个文件都盖不掉它。

前两项的路径以 `__dirname` 为基准而非启动目录，所以 `node dist/main.js` 和 `tsx src/main.ts` 读到的是同一组文件。**生产裸机部署记得设 `NODE_ENV=production`**，否则按 `development` 档去找 `server/.env.development`。启动日志会打出实际加载了哪些文件，照着核对即可。

`DATA_DIR` 是另一回事：它的默认值 `<启动目录>/data` 仍随启动目录变化，**务必固定启动目录，或显式设置 `DATA_DIR` 绝对路径**（见 §8.1）。

### 4.3 启动

```bash
cd server && npm start        # node dist/main.js
```

### 4.4 用 systemd 托管

`/etc/systemd/system/toolzen.service`：

```ini
[Unit]
Description=ToolZen Server
After=network.target

[Service]
Type=simple
User=toolzen
WorkingDirectory=/opt/toolzen/server
ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
EnvironmentFile=/opt/toolzen/server/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now toolzen
sudo journalctl -u toolzen -f
```

`WorkingDirectory` 必须固定——`DATA_DIR` 默认值和商店插件包路径都相对它解析（见 §8）。

---

## 5. 环境变量清单

### 5.0 先看这一条：哪些能在后台改，哪些只认环境变量

后台的设置分散在「系统」分组下的几页里（`/admin` → 系统）：官网内容在「官网设置」，SMTP 与验证码在「邮件设置」，登录验证与限流跨域在「安全设置」，图床与打赏在「系统设置」，保留策略在「数据备份」，发布仓库在「应用版本」。优先级是 **后台配的 → 环境变量 → 兜底默认值**，每一项旁边都标出它当前从哪一层来。后台改完**立刻生效，不用重启也不用重建容器**——服务端在调用点实时读（`server/src/settings.ts`），不把配置固化成启动常量。

改哪几页需要对应的权限：查看全部设置页要「查看系统」，修改则按页分开（修改官网配置 / 修改邮件配置 / 修改安全配置 / 修改系统配置 / 管理备份 / 发布应用版本），由创始人在「权限管理」里分配。

| 能在后台改 | 只认环境变量 |
| --- | --- |
| 5.3 限流全部、5.4 邮件全部、5.5 图床全部、5.7 应用发布全部、5.8 官网全部、5.9 登录验证码全部、`CORS_ORIGINS`、`TRUST_PROXY_HOPS` | `JWT_SECRET`、`PORT`、`NODE_ENV`、`DATA_DIR`、`DB_SQLITE_FILE`、`ADMIN_*` |

后一列不是漏了，是刻意的：

- `JWT_SECRET` 是**信任根**。存进库就等于一并进了数据库备份和任何一次 SQL 注入的射程；环境变量与库是两套泄露面，密钥留在更窄的那一套里。
- `PORT` / `DATA_DIR` / `DB_SQLITE_FILE` / `ADMIN_*` 在**进程启动时就绑定**了（后者只在播种时读一次），做成可改只会给人一种改了就生效的错觉。

下面各表的「默认值」是**环境变量也没配**时的兜底值。后台改过的项以库里的 `system_settings` 表为准。

**破门开关 `SYSTEM_SETTINGS_DISABLED`**：填 `true` 时库里那一套整体失效，一切按环境变量生效。万一在后台把限流或跨域配到自己都进不去，这是不动数据库就能恢复的唯一出路——库内状态坏了还能靠环境变量绕回来，这条通道不依赖任何库内的行。

### 5.1 核心

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口 |
| `NODE_ENV` | 空 | 生产部署必须设为 `production`，用于生产配置、密钥与邮件策略；角色权限始终按数据库角色执行 |
| `DATA_DIR` | `<cwd>/data` | 数据目录；Docker 里必须指向挂载卷 |
| `DB_SQLITE_FILE` | `<DATA_DIR>/toolzen.db` | 库文件路径，相对路径按启动目录解析 |
| `DB_CONNECT_RETRIES` | `1` | 库文件被独占时的重试次数 |
| `DB_CONNECT_RETRY_DELAY_MS` | `2000` | 重试间隔 |
| `SYSTEM_SETTINGS_DISABLED` | 空 | 填 `true` 时忽略后台配置，一切按环境变量生效（见 5.0） |

### 5.2 安全（生产必配）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `JWT_SECRET` | `personal_tools_secret` | **生产环境为空或等于 `change_me` / `personal_tools_secret` 时进程直接抛错退出**。后台不可改 |
| `CORS_ORIGINS` | `https://toolzen.top,https://www.toolzen.top` | 浏览器跨域白名单，填写前端来源，含协议与端口，逗号分隔。当前官网和后台来源为 `https://toolzen.top` 与 `https://www.toolzen.top`，API 地址为 `https://api.toolzen.top`；不要把 API 地址作为来源填写。**裸域与 www 都要列**：白名单是精确字符串比较，漏掉一个，从那个域名进来的用户就会因为响应里没有 `Access-Control-Allow-Origin` 而所有接口全挂 |
| `TRUST_PROXY_HOPS` | `0` | 前置反代层数。反代后面不设为 ≥1，限流只会看到代理 IP |

### 5.3 限流（整节可在后台改）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `RATE_LIMIT_WINDOW_MS` | `60000` | 窗口长度，下限 1000 |
| `AUTH_RATE_LIMIT_MAX` | `30` | `/api/auth/*` 与 `/api/admin/auth/*` 共享的单 IP 配额（防撞库，单独更严）。**下限 3**：一个窗口只许试一次登录等于把自己也关在门外 |
| `API_RATE_LIMIT_MAX` | `600` | `/api/*` 单 IP 配额 |
| `RATE_LIMIT_DISABLED` | 空 | 设为 `true` 关闭限流，**仅限本地调试** |

### 5.4 邮件（注册验证码，整节可在后台改）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SMTP_HOST` | 空 | 未配置时：开发环境把验证码打到控制台；生产环境拒绝注册 |
| `SMTP_PORT` | `465` | |
| `SMTP_SECURE` | 按端口推断 | 465 填 `true`；25 / 587 填 `false` |
| `SMTP_USERNAME` | 空 | 也接受旧名 `SMTP_USER` |
| `SMTP_PASSWORD` | 空 | 邮箱**授权码**，不是登录密码。后台可改，但只写不读（同 `IMAGE_BED_TOKEN`） |
| `SMTP_FROM` | 同 `SMTP_USERNAME` | 发件人展示地址 |
| `EMAIL_CODE_TTL_SECONDS` | `600` | 验证码有效期，下限 60 |
| `EMAIL_CODE_RESEND_SECONDS` | `60` | 重发冷却，下限 10 |

### 5.5 图床（头像上传，整节可在后台改）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `IMAGE_BED_URL` | `https://img.770733914.xyz` | K-Vault 图床根地址 |
| `IMAGE_BED_TOKEN` | 空 | K-Vault API Token，**仅服务端使用，禁止下发到客户端**。后台可改，但只写不读：页面上只显示「已配置 / 未配置」，永不回显原值 |

### 5.6 权限模型与系统创始人

**角色分层（`users.role`）：**

| 角色 | 能做什么 |
| --- | --- |
| `user` | 只能用插件 |
| `developer` | 加上：建草稿 / 上传插件包 / 送审（`POST /api/dev/plugins`、`/package`、`/submit`） |
| `admin` | 加上：发布与驳回（`/publish`、`/reject`）、进后台改 user / developer 角色 |
| `founder` | 加上：授予 / 回收 admin（`PUT /api/admin/users/:id/role`）。**全库唯一、不可被他人改角色或禁用** |

注册一律给最小权限（`user`），**不做「首个注册用户自动提升为管理员」**——公开注册的部署里那等于把后台送给最快的人。

**管理员权限只有一个来源：库里的 `users.role`**

`store.ts` 的 `isStoreAdmin` 只认这一处，没有任何环境变量旁路：

| 角色 | 来源 | 说明 |
| --- | --- | --- |
| `founder` | 服务端播种或旧库迁移 | 接口层没有授予入口，也不可被他人改角色或禁用；**唯一能授予 / 回收 admin 的角色** |
| `admin` | 由创始人在后台授予 / 回收 | 能发布审核插件、进后台改 user / developer 角色，但**授予不出新的 admin** |

刻意不留带外提权通道（早期版本有过一个 `STORE_ADMIN_USER_IDS` 环境变量白名单，已移除）：权限来源多一处，审计时就要多查一处，而「谁是管理员」这个问题必须只有一个答案。代价是**创始人账号丢失后只能上服务器改库**，见下方「创始人失联」。

**首次部署：什么都不用做**

全新库启动时服务端自动播种一个创始人账号（`ADMIN_USERNAME` / `ADMIN_PASSWORD`，见根 `.env`），用它登录后台即可给其他人授权：

```bash
# 留空 ADMIN_PASSWORD 时密码随机生成，只在创建那一次打印，从日志里抄走
docker compose logs server | grep -A6 '已创建系统创始人账号'
# 此后即可用该账号调后台接口给别人授权
curl -X PUT http://<host>:3000/api/admin/users/2/role \
  -H 'Content-Type: application/json' -H "Authorization: Bearer <token>" \
  -d '{"role":"developer"}'
```

如果你已经注册好自己的账号、想让它当创始人：把 `ADMIN_USERNAME` 设成你的用户名即可——播种逻辑遇到同名用户只提权、不覆盖密码。

**创始人失联**

没有带外恢复通道，唯一出路是直接改库：

```bash
docker compose exec server sh -c "sqlite3 /app/data/toolzen.db 'SELECT id,username,role FROM users'"
docker compose exec server sh -c "sqlite3 /app/data/toolzen.db \"UPDATE users SET role='founder' WHERE id=<你的 uid>\""
```

改完立刻生效，不用重启——权限每次请求都从库里读。

**旧库迁移**

已有部署里 `users.role = 'admin'` 用户中，名为 `ADMIN_USERNAME`（默认 `admin`）的会被提升为 `founder`，取不到再退到 id 最小的 admin。其余管理员保持 `admin` 不变。播种与迁移都是幂等的：已有创始人就跳过，重启不会重置任何人的密码。

**后台接口**

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/admin/users` | admin | 用户列表，不含密码哈希 |
| `PUT /api/admin/users/:id/role` | admin | 授予 / 回收角色；**创始人不可改角色、不能改自己、授予 / 回收 admin 需 `canManageAdmins`**（只有创始人能做） |
| `PUT /api/admin/users/:id/status` | admin | 禁用 / 启用；**创始人不可禁用、不能改自己** |

后台登录仅允许 `founder`、`admin`、`developer`。开发者进入后台后只有本人插件的上传与送审模块；管理菜单和管理接口仅对创始人、管理员开放。该规则不受 `NODE_ENV` 影响。

### 5.7 应用发布：从私有仓库 Release 导入安装包（整节可在后台改）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GITHUB_RELEASE_REPO` | 空 | 放安装包的仓库，`owner/repo` 形式。留空则后台的导入入口提示未配置，本地上传那条路不受影响 |
| `GITHUB_RELEASE_TOKEN` | 空 | 访问令牌。**仅服务端使用**，后台只写不读（页面只显示「已配置 / 未配置」，永不回显原值），且仅创始人可写 |
| `GITHUB_API_BASE_URL` | `https://api.github.com` | 服务器直连不了 GitHub 时指向自建反代，尾部斜杠会自动去掉 |

**字节走的是哪条路**

导入时**服务器用令牌把安装包整个下载到自己磁盘上**（`data/app-releases/<id>/package<ext>`），客户端之后一律从本服务器取字节，全程不跟 GitHub 打交道。

早先的做法是只登记资产元数据，客户端来要包时 302 到一条 GitHub 短期签名 URL。国内实测那条路只有 27–40 KB/s（199MB 要 86 分钟），而客户端主进程用的是 Node/undici 的 `fetch`、**不读系统代理**，所以浏览器里粘贴同一个链接飞快、软件内检测更新却几十 KB/s。改成服务器落盘后，慢的那一段只在服务器侧走一次，用户那边至少 392 KB/s 起步，也不再依赖终端用户有没有梯子。直链代码已删干净，`/download` 只发本地文件。

**令牌怎么建**

用 fine-grained PAT，只勾这一个仓库的 **Contents 只读**，别用 classic token 的 `repo` 全量权限。它能读私有仓库的全部源码，与 `JWT_SECRET` 同一量级——这也正是令牌由服务器代持、绝不进客户端的原因：asar 里的字符串可以直接 `grep` 出来。

**服务器出网必须连得上 GitHub**

`api.github.com` 和资产的签名下载域（`objects.githubusercontent.com` 等）都要通。连不上时导入会挂到 30 分钟超时才报错；客户端的更新链路不受影响，它只连本服务器。走不通就把 `GITHUB_API_BASE_URL` 指到可用的反代。

**磁盘规划**

每个「平台 + 架构」只保留**最近 2 个版本**的安装包（留一版做回滚余地），更早的在导入成功后自动删掉，记录仍留在库里、只是不再能下载（后台列表会打上「安装包已清理」标签）。按 win/mac/linux 四个目标、单包约 200MB 算，稳定占盘约 **1.6GB**，都在挂载出来的 `data/` 卷里，会一并进备份。

**导入是手动一步，CI 不会自动推给用户**

CI 只把安装包传到 GitHub Release。要让客户端看见新版本，得进后台「应用版本 → 从 GitHub 导入」，填标签、拉资产、逐个导入（每个包几十秒到几分钟，请求会一直挂到下载完，别关页面）。这一步刻意保留人工确认：Release 上还挂着自测构建和预发布，不该有一条路径能把它们直接推给全部用户。

**Docker 部署的坑**

镜像里没有 `server/.env`，容器只认 `docker-compose.yml` 的 `environment` 里逐行列出的变量（同 §8.2）。这三项已经列在编排文件里了，但**更推荐直接在后台「应用版本 → 发布仓库」里填**：值落在挂载出来的 SQLite 里，改完立刻生效，不用重建容器。

冒烟验证：`pnpm smoke:app-release-github`（本地起一个假 GitHub，断言字节真的落盘、下载是 200 而不是 302、旧版本按策略回收）。

### 5.8 官网与 SEO（整节可在后台改）

`group: 'site'` 共 26 条，后台「官网设置」页里按品牌首屏 / 主视觉 / 其余文案 / 搜索收录分成四节改完，官网通过 `/api/app/site` 获取并在路由切换时更新页面元信息。文案项（品牌名、首屏、功能区、下载区、页脚）见 [site.md](site.md)，这里只列部署时真正要过一遍的几项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SITE_PUBLIC_URL` | 空 | canonical / `og:url` / `sitemap.xml` 用的绝对地址。**正式站建议填死**：留空时按请求的 `Host` 头推导，反代没透传 `Host` 与 `X-Forwarded-Proto`（见 §7）就会推出一个 `http://内网地址` 的 canonical，等于把搜索权重指给一个打不开的地址 |
| `SITE_SEO_INDEXABLE` | `true` | 关掉后官网前端写入 `noindex, nofollow`，且 API 生成的 `robots.txt` 变成全站 `Disallow`。**预发布 / 测试环境必须关掉**，否则测试站会和正式站抢同一批关键词 |
| `SITE_SEO_TITLE` | 空 | 首页 `<title>`；留空时用「品牌名 - 首屏主标题」拼 |
| `SITE_SEO_DESCRIPTION` | 内置一段 | 首页描述，建议 80–160 字 |
| `SITE_SEO_KEYWORDS` | 内置一串 | `<meta name="keywords">`。主流搜索引擎早已不用它排序，不必堆词 |
| `SITE_SEO_OG_IMAGE` | 空 | 粘贴链接时展示的大图，建议 1200×630；留空时用内置的浅色产品截图 |
| `SITE_DOWNLOAD_SEO_TITLE` | 空 | 下载页 `<title>`；留空时用「下载 品牌名 - Windows / macOS / Linux」拼 |
| `SITE_DOWNLOAD_SEO_DESCRIPTION` | 内置一段 | 下载页描述 |

`/robots.txt` 与 `/sitemap.xml` 由 API 动态生成，统一前端站点应按 §7 的 Nginx 配置反代到 `/api/app/robots.txt` 与 `/api/app/sitemap.xml`，不要将这两条路径回退到 `index.html`。

`SITE_HERO_IMAGE_*` 与 `SITE_SEO_OG_IMAGE` 是 `type: 'image'`，后台上传走图床（§5.5）；图床没配时只能填外链地址。

### 5.9 后台登录验证码（整节可在后台改）

后台登录页的滑块拼图验证码，后台「安全设置 → 登录验证」里改。只管 `/api/admin/auth/login`，桌面客户端那条 `/api/auth/login` 不受影响。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LOGIN_CAPTCHA_ENABLED` | `true` | 关掉后登录接口不再校验通行票，登录页点「登录」直接提交、不弹验证窗 |
| `LOGIN_CAPTCHA_TOLERANCE` | `6` | 拼图对齐的容差，单位是底图像素（底图 300×150）。**下限 2 上限 20**：调到 2~3 触屏用户会反复失败，调到 15 以上等于随手一拖就过 |

登录变成三步：`GET /api/admin/auth/captcha` 出题 → `POST /api/admin/auth/captcha/verify` 判题并换一张一次性通行票 → `POST /api/admin/auth/login` 带票登录。缺口的横坐标是答案，**只存在服务端进程内存里**；下发给前端的只有挖了缺口的底图、抠出来的拼图块，和拼图块的纵坐标。

界面上是：填好账号密码点「登录」→ 弹出滑块窗 → 拖对了自动登录进后台，窗里没有确认按钮。那次出题请求同时就是开关探测，回一句「没开」就直接提交账号密码、不弹窗——所以页面加载时不会预先出题，省下的是和撞库共用的那份限流额度。登录失败（密码错）会直接收掉窗：票在服务端已经核销，留着它只能拿一张废票再撞一次。

挡脚本靠的是服务端这几条，不是前端那个滑块（前端那层只负责让真人顺手过，它本来就能被绕开）：

- **一题只判一次**，判过就摘掉，无论对错。留着的话同一张图可以按容差步长扫一遍，二十来次必中。
- **判错要重新出题**，而出题走的是 `AUTH_RATE_LIMIT_MAX` 管着的那条限流，代价落在攻击方身上。
- **最短拖动时长 150ms、轨迹采样点不少于 3 个**，不碰界面直接 POST 判题接口的脚本过不了这两条。
- **通行票用后即焚**，密码填错也照样烧掉——所以一张票只够一次登录尝试，拿着它在有效期里无限试密码是不行的。
- 题面（120 秒）与通行票（180 秒）都**绑发起者 IP**，换 IP 即失效。

两个部署注意：

- 题面和通行票都在**进程内存**里，与限流计数同理，是单实例实现。扩到多副本必须换成 Redis：出题落在 A 副本、判题打到 B 副本会一直报「验证已失效」。
- 一次登录尝试要走三个请求，都算在 `AUTH_RATE_LIMIT_MAX`（默认 30 次/分钟）里，即一分钟约 10 次尝试。撞库成本涨了三倍，但反代后面没设 `TRUST_PROXY_HOPS ≥ 1` 时所有人共用一个代理 IP 的额度，正常用户也会互相挤掉——这一项要和 §5.2、§5.3 一起看。

验证码不引任何图形库：PNG 由 `server/src/captcha.ts` 用 `node:zlib` 现编，底图也是程序化生成的渐变加噪点。所以镜像里不需要 canvas / sharp 那套要编译的原生依赖。

改过这一节的任何东西（含登录路由的接线顺序）之后跑 `pnpm smoke:login-captcha`。它分两段：先在进程内探模块规则，再起一个真服务端把三步流程走完——包括「密码填错也照样烧票」和「后台改完开关立刻生效」这两条。答案不出服务端，所以脚本是自己解 PNG 反推缺口位置的，没有留任何测试后门。

---

## 6. 上线前检查清单

- [ ] `JWT_SECRET` 已换成 `openssl rand -hex 32` 的强随机值
- [ ] `NODE_ENV=production`
- [ ] 库里确有一个 `role='founder'` 的账号，且密码已从启动日志里抄走并改掉（管理员的唯一来源，丢了只能上服务器改库，见 §5.6）
- [ ] 反代后面 `TRUST_PROXY_HOPS=1`
- [ ] 需要开放注册 → `SMTP_HOST` / `SMTP_USERNAME` / `SMTP_PASSWORD` 三项都已填：根 `.env`（Docker 部署改 `server/.env` 无效，见 §8.2），或后台「邮件设置」页
- [ ] `data/` 目录已挂载/备份，且不在 Git 里（根 `.gitignore` 已忽略 `data/`、`backups/`、`.env` 与 `.env.*`）
- [ ] 有把 `data/` 同步到另一台机器的手段：后台备份与主库同盘同卷，只防误删数据不防坏盘（见 §9.1）；后台的完整包可以直接下载或上传还原，是带走整套数据（库 + 插件包）的那条路
- [ ] `server/.env` 及 `.env.development` / `.env.production` 未提交（`.gitignore` 的 `.env` + `.env.*` + `!.env.example` 三行一起才挡得住——裸 `.env` 匹配不到带后缀的分档文件）
- [ ] 已跑 `pnpm smoke:docker-config` 校验编排与 Dockerfile 未被改坏
- [ ] 统一前端已部署 `server/admin-frontend/dist`，并为 history 路由配置入口回退；`/`、`/plugins`、`/download` 与 `/admin` 均可打开
- [ ] 后台「官网设置」里 `SITE_PUBLIC_URL` 填了正式域名（见 §5.8）
- [ ] **预发布 / 测试环境已关掉 `SITE_SEO_INDEXABLE`**，否则测试站会和正式站抢同一批关键词的排名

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
    server_name toolzen.example.com;

    # 统一前端构建产物目录，包含官网与后台 SPA 的 index.html、JS、CSS 和图片。
    root /var/www/toolzen;

    ssl_certificate     /etc/letsencrypt/live/toolzen.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/toolzen.example.com/privkey.pem;

    # 客户端安装包上传走 PUT /api/admin/app-releases/:id/package，一个 Windows 安装包两百兆上下，
    # 服务端自己的上限是 2GB（MAX_RELEASE_SIZE_BYTES），这里必须跟上，否则 nginx 会先回 413。
    # 413 的响应体是 nginx 的 HTML 错误页而不是接口的 JSON，后台只能显示「安装包上传失败（413）」。
    client_max_body_size 2g;
    # 不缓冲请求体：否则 nginx 要先把整个安装包落到自己的临时目录再转发，既慢又多占一份磁盘。
    proxy_request_buffering off;

    # API 接口与安装包下载交给 API 容器。
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # 上传两百兆的安装包按分钟计，默认 60s 不够。
        # 「从 GitHub 导入」也吃这一条：那个请求会一直挂到服务器把整个包下载完，期间一个字节都不回，
        # 正好就是 proxy_read_timeout 管的情形（见 §5.7）。真要导超大包就把这两项再放宽。
        proxy_send_timeout 600s;
        proxy_read_timeout 600s;
    }

    location /store-packages/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 600s;
    }

    # SEO 文件由 API 根据后台配置动态生成。
    location = /robots.txt {
        proxy_pass http://127.0.0.1:3000/api/app/robots.txt;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location = /sitemap.xml {
        proxy_pass http://127.0.0.1:3000/api/app/sitemap.xml;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # history 路由统一回到入口，官网和后台的子路径才能直接刷新访问。
    location / {
        try_files $uri $uri/ /index.html;
    }
}

server {
    listen 80;
    server_name toolzen.example.com;
    return 301 https://$host$request_uri;
}
```

配套把 `TRUST_PROXY_HOPS` 设为 `1`（多层代理则为实际层数），否则 `X-Forwarded-For` 不被信任，限流会把所有请求算到代理 IP 头上。

上面那两行 `Host` 与 `X-Forwarded-Proto` 还有第二个用处：`SITE_PUBLIC_URL` 留空时，API 生成的 `sitemap.xml` 会从它们推导公开地址（`X-Forwarded-Proto` 同样要 `TRUST_PROXY_HOPS ≥ 1` 才被采信）。官网前端的 canonical / `og:url` 会从浏览器当前地址推导。正式站更稳的做法是直接把 `SITE_PUBLIC_URL` 填死（见 §5.8）。

---

## 8. 已知部署坑

这几条是当前代码的真实行为，部署前务必知晓。

### 8.1 商店插件包路径硬编码，不跟随 `DATA_DIR`

`server/src/store.ts` 里商店包目录写死为 `join(process.cwd(), 'data', 'store-packages')`，**不走 `getDataDir()`**。

- Docker 下 `cwd=/app`、`DATA_DIR=/app/data`，两者恰好一致，没问题；
- 裸机下若把 `DATA_DIR` 指向别处（如 `/var/lib/toolzen`），库文件会去新路径，而插件包仍留在 `<启动目录>/data/store-packages`，数据被拆成两处，备份容易漏。

裸机部署建议：要么不改 `DATA_DIR` 只固定启动目录，要么两处路径一起确认。

### 8.2 容器里没有 `server/.env`，SMTP 只能从根 `.env` 走 compose 透传

`server/Dockerfile` 不拷贝任何 `.env`，`server/.dockerignore` 里的 `.env` + `.env.*` 又把它们挡在构建上下文外，所以 `loadEnvFiles()` 在容器里一个文件都找不到（日志会明说）。容器的环境变量**只有** `docker-compose.yml` 的 `environment:` 白名单那一份。

后果：在云主机上改 `server/.env` 加 SMTP，重启后依旧报「未配置 SMTP」。正确做法见 §3.2——改根 `.env`，且 compose 里必须有对应的 `SMTP_*: ${SMTP_*:-}` 行（已补齐）。

这条对所有变量都成立：以后新增任何环境变量，Docker 部署都要同时改根 `.env` 和 `docker-compose.yml` 两处。`pnpm smoke:docker-config` 会校验这个对应关系。

这个坑对后台各设置页能改的那部分（§5.0 左列）已经不致命——那些项存在库里，跟 `.env` 与 compose 都无关。但环境变量仍是基线：库里没配的项按它生效，`SYSTEM_SETTINGS_DISABLED=true` 破门时也只剩它。

### 8.3 旧镜像会被静默复用，表现为「代码明明改了却没生效」

Compose 默认的 `pull_policy: missing` 意思是「本地已有这个镜像就直接用」。`build:` 只在镜像不存在时才触发，所以 `git pull` 完直接 `docker compose up -d`，跑起来的仍是上一次构建的镜像，**没有任何警告**。

当前部署结构中，访问 `/admin` 应由统一前端站点的 history fallback 返回 SPA 入口；API 服务本身只提供接口和插件包静态资源。

本仓库已在 `docker-compose.yml` 里配了 `pull_policy: build`（`pnpm smoke:docker-config` 有对应断言），`up -d` 每次都会重新构建，这个坑默认已经堵上。仍需留意的是：

- Compose 需 v2.6+，更老的版本会忽略这一行，那就得手动 `--build`；
- 确认镜像是否真的更新了，看 `docker compose images` 的 `IMAGE ID` 有没有变，或 `docker compose logs server | head` 里的启动时间。

### 8.4 跨域白名单漏一个域名，那个域名下的接口会全挂（看起来像部署坏了）

`CORS_ORIGINS` 是**精确字符串比较**（`server/src/main.ts` 里 `allowlist.includes(normalized)`），不做任何等价归并。所以 `https://toolzen.top` 与 `https://www.toolzen.top` 是**两条独立条目**，少写哪一条，从那个域名进来的用户就会：

- 所有接口返回的响应里**没有 `Access-Control-Allow-Origin` 头**（服务端仍回 200，只是浏览器拒绝把响应交给页面）；
- 控制台只报 `blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present`，
  以及 `net::ERR_FAILED`——**完全看不出是配置问题**，很容易误判成「部署坏了」「API 挂了」；
- 带 `Origin` 的预检（`OPTIONS`）同样被拒，登录页这类先发预检的接口连真实请求都发不出去。

排查手法（直接问服务端要头，别猜）：

```bash
# 该来源应当回一行 access-control-allow-origin: https://toolzen.top
curl -sI -H 'Origin: https://toolzen.top' https://api.toolzen.top/api/app/site | grep -i access-control
```

修法：在后台「系统设置 → 网络 → 允许的跨域来源」里把两个域都列上（逗号分隔，改完立刻生效、不用重建容器），
或改根 `.env` 的 `CORS_ORIGINS` 后重启。仓库里的 compose 默认值与两份 `.env.example` 已同时列全，
`pnpm smoke:server`（逐条验白名单 + 预检）与 `pnpm smoke:docker-config`（验配置模板）都有对应断言。

---

## 9. 备份与恢复

### 9.1 在后台点一下（日常用这个）

以管理员登录 `/admin`，进「数据备份 → 立即备份」。它在服务运行中执行 `VACUUM INTO`，产出的是一个压缩包 `data/backups/toolzen-YYYYMMDD-HHMMSS.zip`，不需要停服，也不会像 `cp` 那样丢掉尚未 checkpoint 的 WAL 事务。

包里有三样：

```
manifest.json                        清单：格式版本、生成时间、库与包的大小与数量
toolzen.db                           整库快照（VACUUM INTO 的产物，独立可用）
store-packages/<code>/<version>/**    全部插件包
```

**插件包必须跟着库一起走**：库里的 `store_plugins` 只存元数据，包体在数据目录下。只备库的话，还原出来是一堆「商店里看得见、点进去取不到包」的插件；两者分开备份还会对不上时间点——库是昨天的、包是前天的。

- 只保留最近 **10** 份（`.zip` 与改造前的 `.db` 一起计数），新建时自动删掉更旧的；被删掉的文件名会写进操作日志。
- 备份期间其他数据库请求会排在它后面（同一条串行队列），库大时接口会短暂变慢，别在高峰点。
- 备份与主库同盘同卷，**不能当异地副本用**。定期把 `data/backups/` 或整个 `data/` 同步到别的机器上才算数。
- **下载**比创建多一道闸：只有创始人能下载。整套数据含全部用户的密码哈希与库内配好的 SMTP 口令 / 图床令牌，普通管理员在页面上只会看到「不可下载」的说明。谁下载过都会留在操作日志里。

### 9.2 在后台还原（同样只有创始人能点）

「数据备份」页的每一行都有「还原…」，也可以从页头「上传还原包」传一个外部副本上来（服务器已经重建、本机没有任何备份时走这条）。

还原**分两步**，中间隔着一次重启：

1. **暂存**：校验压缩包（清单格式、库文件头、包内路径不许越界）之后放进 `data/restore-pending/`。这一步**不碰任何现有数据**，页面上会出现一条醒目的待生效横幅，随时可以取消。
2. **应用**：下次启动时、在打开数据库**之前**执行。顺序是「先把现有库与插件包挪进 `data/backups/pre-restore-<时间戳>/`，再把新的挪到位」，全是同一卷上的 rename；中途出错会回滚，并把原因打出来、中止本次启动。

为什么不在一键里直接换：换库等于把正在操作的管理员自己的账号也一并换掉，中途失败会留下一半新一半旧的状态，而后台本身就跑在这个库上——出了错连个能显示错误的地方都没有。拆成两步之后，应用发生在没有任何请求在跑、也没有连接池的时刻，失败还能退回。

几个要知道的点：

- **暂存之后不重启，什么都不会发生。** Docker 部署里 `docker compose restart server` 即可。
- 还原之后所有人的数据都回到备份那一刻，期间的注册、插件提交与配置改动全部丢失。**包括你自己的管理员账号**——备份里那个库的账号体系说了算。
- 后悔药在 `data/backups/pre-restore-<时间戳>/`：里面有原来的 `database`（含 `-wal` / `-shm`）与 `store-packages/`，还原错了东西把这两样拷回去即可。
- 旧的 `.db` 单文件备份也能还原，那种只换库、不动插件包（与改造前的行为一致）。
- 审计流水里的这条记录是启动后补记的，因为应用还原时数据库还没打开。

### 9.3 命令行备份与恢复

后台的路子够用，但整卷冷备仍然是最稳妥的形态，也顺手带走了 `restore-pending` 之外的一切：

```bash
docker compose stop server
tar czf toolzen-backup-$(date +%F).tar.gz data/
docker compose start server
```

不便停服时用 SQLite 自带的在线备份（会正确处理 WAL）：

```bash
docker compose exec server \
  sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /app/data/toolzen.db ".backup /app/data/backup.db"'
```

直接 `cp` 单个 `.db` 文件而不带 `-wal` 是**不安全**的，会丢掉尚未 checkpoint 的事务。

用命令行恢复后台产出的包也可以，等价于上面的「应用」那一步：

```bash
docker compose down
rm -f data/toolzen.db data/toolzen.db-wal data/toolzen.db-shm
unzip -o data/backups/toolzen-YYYYMMDD-HHMMSS.zip -d /tmp/restore
mv /tmp/restore/toolzen.db data/toolzen.db
rm -rf data/store-packages && mv /tmp/restore/store-packages data/store-packages
docker compose up -d
```

那两个 `-wal` / `-shm` 必须删：它们是**旧库**的运行期文件，留着会让 SQLite 拿新库配旧日志，比不恢复更糟。

从整目录压缩包恢复：

```bash
docker compose down
rm -f data/toolzen.db data/toolzen.db-wal data/toolzen.db-shm
tar xzf toolzen-backup-2026-08-06.tar.gz
docker compose up -d
```

### 9.4 插件包放在哪

`<DATA_DIR>/store-packages/<插件 code>/<版本>/**`。**跟着 `DATA_DIR` 走**——库、插件包、备份必须在同一个卷里，它们要被同一个压缩包一起备份、一起还原。

改造前这里写死的是 `process.cwd()/data/store-packages`；Docker 部署下 cwd 是 `/app`、`DATA_DIR` 是 `/app/data`，两者恰好重合，所以一直没暴露。如果你把 `DATA_DIR` 指到了别处，启动日志会提示旧目录里还有东西没搬——不搬的话表现为「插件包全没了」，比文件放错地方更难查。

### 9.5 表结构自愈

`ensureSchema()` 在每次启动时按 `TABLES` 定义建表（`CREATE TABLE IF NOT EXISTS`），**从不执行 DROP**。所以：

- 新增表/字段：重启即生效，无需手工迁移；
- 删除表：旧库里的残留表会一直留着，只是代码不再读写它。用 `pnpm db:check` 查看残留，`pnpm db:reset --yes` 清空重建（会先备份到 `backups/`）。

---

## 10. 升级流程

```bash
git pull
pnpm smoke:docker-config          # 编排与 Dockerfile 未被改坏
pnpm --filter server typecheck    # 类型检查
docker compose up -d              # pull_policy: build 会重新构建并滚动起来
docker compose logs -f server     # 盯启动日志
  curl http://localhost:3000/api/health/db
```

统一前端站点部署在 `https://www.toolzen.top`，构建时将 `VITE_API_BASE_URL` 设置为 `https://api.toolzen.top`。API 升级只需重新构建 API 镜像。

回滚：

```bash
git checkout <上一个可用 tag 或 commit>
docker compose up -d
```

数据目录不随代码回滚，`ensureSchema()` 只增不删，因此向后回滚通常安全；但如果新版本新增了字段并写入了数据，回退到旧版后这些字段会被忽略。

---

## 11. 客户端接入

桌面客户端的默认后端地址跟随运行环境，来自 `desktop-client/src/main/index.ts` 的 `resolveDefaultApiBaseUrl()`：

| 环境 | 判定依据 | 默认地址 |
| --- | --- | --- |
| 开发（`pnpm dev`） | `app.isPackaged === false` | `http://127.0.0.1:3000` |
| 生产（打包客户端） | `app.isPackaged === true` | `https://api.toolzen.top` |

优先级：`TOOLZEN_API_BASE_URL` > 环境默认值。所以开发时想连线上，用
`TOOLZEN_API_BASE_URL=http://192.3.90.246:3000 pnpm dev` 即可。

> **当前没有修改后端地址的界面入口。** 设置页只有 WebDAV 的「服务器地址 URL」（绑定 `settings.webdavUrl`），与后端 API 无关；`apiBaseUrl` 没有任何输入框绑定。

**已存设置怎么处理。** `normalizeSettings()` 走 `normalizeApiBaseUrl()`：数据文件里存的地址如果落在内置集合
（`http://127.0.0.1:3000`、`http://192.3.90.246:3000`、`http://localhost:3000`）里，就当成「用户没自定义过」，
每次启动重新按当前环境解析；只有用户手填的第三方地址才原样保留。这样同一份 userData 在开发版和打包版之间来回切，
各连各的，不用手动改文件。

> **注意：开发态默认不再与安装版共用 userData。** `pnpm dev` 会把用户数据目录指到仓库内的
> `data/dev-userdata`（由 `scripts/dev-desktop.mjs` 设置 `TOOLZEN_USER_DATA_PATH`），
> 因此上面这条「来回切」的便利在默认情况下用不到——开发态是一份干净的、不含登录态与已装插件的配置。
>
> 这么做是为了避开 Chromium 磁盘缓存的独占冲突：同一 userData 下 `Cache` / `GPUCache` 同时只允许一个进程占用，
> 已安装的正式版常驻后台时再起 `pnpm dev`，开发进程会刷一屏 `Unable to move the cache: 拒绝访问` 并可能盖住真正的报错。
>
> 确实需要验证「开发态读正式版那份配置」时，显式指回去即可：
>
> ```bash
> # PowerShell
> $env:TOOLZEN_USER_DATA_PATH="$env:APPDATA\ToolZen"; pnpm dev
> ```

现有三种改法：

**① 改本地数据文件**

```text
打包版：%APPDATA%\ToolZen\toolzen-data.json
开发版：%APPDATA%\desktop-client\toolzen-data.json
```

改 `settings.apiBaseUrl` 后重启客户端。注意只有非内置地址才会被保留（见上）。路径也可用环境变量 `TOOLZEN_DATA_PATH` 覆盖（`main/index.ts:325`）。

**② 环境变量 `TOOLZEN_API_BASE_URL`**

每次启动都生效——只要数据文件里存的还是内置地址。用户手填过自定义地址后，该地址优先，环境变量不再覆盖。

**③ 加设置项**（推荐，尚未实现）：在 `PreferencesPanel.vue` 补一个绑定 `settings.apiBaseUrl` 的输入框即可，主进程侧 `normalizeSettings` 已经透传该字段，`testSyncConnection` IPC（打 `/api/health/db`）也已就绪但渲染层从未调用。

客户端由 Electron 主进程发起请求，**不带 `Origin` 头**，所以 `CORS_ORIGINS` 留空不影响桌面端；只有用浏览器直连 API 时才需要配。

---

## 12. 排障

| 现象 | 原因与处理 |
| --- | --- |
| 容器起来就退，日志有 `[fatal] 无法打开数据库` | `data` 卷权限不对或库文件被独占。检查宿主目录属主，或调大 `DB_CONNECT_RETRIES` |
| 启动抛 `生产环境必须设置强随机 JWT_SECRET` | `NODE_ENV=production` 但 `JWT_SECRET` 为空/默认值 |
| 接口一律 503，`message` 为"数据库不可用" | 库文件在运行期变得不可读（磁盘满、被删、权限变更）。看 `/api/health/db` 的 `database` 字段确认实际路径 |
| 注册收不到验证码 | SMTP 未配置或未透传进容器（§3.2）。开发环境下验证码在服务端控制台。最快的验证方式是进后台「邮件设置」看 SMTP 三项的来源标记 |
| 后台改了配置不生效 | 先确认没开 `SYSTEM_SETTINGS_DISABLED=true`（开着时库内配置整体失效）。其余情况看该项的来源标记是否已变成「后台配置」——服务端在调用点实时读，不需要重启 |
| 商店发布返回 403 | 当前账号的 `users.role` 不是 `admin` / `founder`，让创始人在后台「用户管理」里授予（见 §5.6） |
| 上传插件包返回 403 | 需要 `developer` 或 `admin` 角色，让管理员调 `PUT /api/admin/users/:id/role` 授予 |
| 浏览器调 API 报 CORS | `CORS_ORIGINS` 未包含来源，注意要带协议和端口且结尾不加 `/` |
| 限流误伤，所有人共用配额 | 反代后面没设 `TRUST_PROXY_HOPS` |
| 插件包加载 404 | 检查 `DATA_DIR` 中的商店插件包是否存在，以及 API 服务的 `/store-packages/*` 路由 |
| 改了代码部署上去没生效 | 同上，旧镜像被复用（§8.3） |
| 构建时 `better-sqlite3` 编译失败 | Alpine 缺工具链。确认 Dockerfile 里 `python3 / make / g++` 那行没被删 |
| 官网或后台页面无法加载 | 检查统一前端站点是否部署了 `server/admin-frontend/dist`、history 回退是否生效，以及 `VITE_API_BASE_URL` 是否指向 API |
| 官网文案未更新 | 刷新前端页面；官网配置由 `/api/app/site` 返回，浏览器缓存由前端部署策略控制 |

查看实际生效的配置：**去后台对应的设置页**（官网设置 / 邮件设置 / 安全设置 / 系统设置 / 数据备份）。每一项都标了它当前来自哪一层（后台配置 / 环境变量 / 默认值），这是唯一能看到最终生效值的地方。

下面这条只能看到环境变量那一层，被后台覆盖过的项它是看不出来的：

```bash
docker compose exec server env | grep -E 'PORT|DATA_DIR|NODE_ENV|TRUST_PROXY|RATE_LIMIT'
```

只想确认库里被覆盖了哪些项（不含密钥的值）：

```bash
docker compose exec server sh -c "sqlite3 /app/data/toolzen.db 'SELECT setting_key, updated_at FROM system_settings'"
```

---

## 13. 相关文件

| 路径 | 用途 |
| --- | --- |
| `docker-compose.yml` | 编排 |
| `server/Dockerfile` | 镜像构建 |
| `server/.dockerignore` | 构建上下文裁剪；同时挡住 `.env*` 里的密钥（见 §3.6） |
| `.env.example` | 根模板，只给 compose 做 `${VAR}` 插值用（见 §3.2） |
| `server/.env.example` | 环境变量模板 |
| `server/src/main.ts` | 入口、路由、启动流程 |
| `server/src/db/index.ts` | 数据目录与库文件路径解析 |
| `server/src/db/schema.ts` | 表结构定义（`ensureSchema`） |
| `server/src/settings.ts` | 配置三层解析：后台配置 → 环境变量 → 默认值（见 §5.0） |
| `server/src/site-seo.ts` | robots.txt 与 sitemap.xml API 输出 |
| `server/admin-frontend/vite.config.ts` | 官网与后台统一前端构建配置 |
| `server/src/backup.ts` | 全量备份：`VACUUM INTO` 的库快照 + 全部插件包打成一个 zip、文件名与保留策略（见 §9.1） |
| `server/src/restore.ts` | 还原：暂存、校验、启动期应用与回滚（见 §9.2） |
| `server/src/store.ts` | 插件商店与管理员校验 |
| `server/src/email.ts` | SMTP 与验证码 |
| `server/src/captcha.ts` | 后台登录滑块拼图：出题、判题、通行票，PNG 自己编（见 §5.9） |
| `scripts/db-reset.mjs` | `pnpm db:check` / `pnpm db:reset` |
| `scripts/smoke-docker-config.mjs` | `pnpm smoke:docker-config` |
| `scripts/smoke-store-roles.mjs` | `pnpm smoke:store-roles`，权限闸门回归护栏 |
| `scripts/smoke-login-captcha.ts` | `pnpm smoke:login-captcha`，滑块验证码全链回归（答案从底图反推，不走服务端后门） |
