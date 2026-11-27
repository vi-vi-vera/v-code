# 第 2 步：数据库

**这一步的目标**：让后端有地方长期保存数据。启动一个 PostgreSQL 数据库，设计好前 5 张表（用户、项目、线程、对话、消息），并让健康检查顺便确认数据库是否连得上。

**涉及的代码**：

| 文件 | 作用 |
|---|---|
| `server/scripts/db-up.sh` | 用 Docker 启动本地数据库 |
| `server/src/db/schema.ts` | 表结构定义 |
| `server/src/db/client.ts` | 创建数据库连接 |
| `server/src/db/migrate.ts`、`server/scripts/migrate.ts` | 执行迁移（建表） |
| `server/drizzle.config.ts`、`server/drizzle/` | 迁移工具配置和生成的 SQL |
| `server/src/routes/health.ts` | 健康检查增加数据库探测 |
| `server/test/schema.test.ts` | 表结构测试 |

---

## 1. 为什么需要数据库

程序运行时的数据都在**内存**里，进程一重启就全部消失。用户的项目和聊天记录必须在重启后还在，所以要存到**数据库**里。数据库把数据写在磁盘上，并提供可靠的读写方式。

继续用餐厅打比方：数据库就是**仓库和账本**。厨房（后端）随时可以换人、重启，但账本上记下的东西不会丢。

## 2. 关系型数据库和 PostgreSQL

**关系型数据库**把数据存成一张张**表**，和 Excel 很像：

`projects` 表：

| id | owner_id | name | created_at |
|---|---|---|---|
| 7f3a… | a1b2… | 待办清单 | 2026-11-27 10:00 |
| 9c4d… | a1b2… | 个人博客 | 2026-11-27 11:30 |

- 一行（row）是一条记录，例如一个项目。
- 一列（column）是一个字段，例如项目名。每一列都有固定的类型：文本、数字、时间等。

**PostgreSQL**（简称 Postgres）是最流行的开源关系型数据库之一，功能全面，特别适合存放 JSON 这类灵活数据。本项目就用它。

### SQL

和数据库打交道用的语言叫 **SQL**：

```sql
SELECT name FROM projects WHERE owner_id = 'a1b2…';   -- 查
INSERT INTO projects (owner_id, name) VALUES ('a1b2…', '新项目');  -- 增
UPDATE projects SET name = '改名' WHERE id = '7f3a…';  -- 改
DELETE FROM projects WHERE id = '7f3a…';             -- 删
```

本项目一般不直接手写 SQL，而是用下面会讲的 ORM 生成。不过了解 SQL 有助于看懂背后发生了什么。

## 3. 用 Docker 运行数据库

### Docker 是什么

安装数据库通常比较麻烦：要选版本、改配置，还可能和机器上已有的软件冲突。**Docker** 把软件和它需要的一切打包成**镜像**，用镜像启动的运行实例叫**容器**。

| 概念 | 类比 |
|---|---|
| 镜像（image） | 安装光盘，例如 `postgres:16-alpine` |
| 容器（container） | 用光盘装好、正在运行的那台“小电脑” |
| 端口映射 | 把小电脑的门接到宿主机的某个门上 |
| 数据卷（volume） | 外接硬盘，容器删了数据也还在 |

### 启动脚本做了什么

```bash
docker run -d --name vcode-postgres \
  -p 5433:5432 \                          # 宿主机 5433 端口 → 容器内 5432 端口
  -e POSTGRES_USER=vcode \                # 用户名
  -e POSTGRES_PASSWORD=vcode \            # 密码（只用于本机开发）
  -e POSTGRES_DB=vcode \                  # 自动创建的数据库
  -v vcode-pgdata:/var/lib/postgresql/data \  # 数据存到数据卷
  postgres:16-alpine
```

- **为什么用 5433 而不是默认的 5432？** 这台机器上已经有别的项目占用了 5432，端口不能重复使用。
- **为什么要数据卷？** 不挂数据卷的话，容器一删，数据就跟着没了。
- 脚本还会额外创建一个 `vcode_test` 数据库给自动化测试用。这样测试时清空数据，不会影响开发用的数据。
- 脚本可以**重复执行**：容器已存在就直接启动，测试库已存在就跳过。

### 一个踩过的坑

第一次写脚本时，用 `pg_isready` 判断数据库是否就绪，结果后面的建库命令报错 “the database system is shutting down”。

原因是：Postgres 第一次启动时会先**临时启动一次**完成初始化，然后**重启**才正式提供服务。`pg_isready` 恰好在临时阶段返回了“就绪”。

解决办法：改成通过网络（`-h 127.0.0.1`）检测。临时阶段只监听本机内部通道、不开放网络端口，所以只有正式启动后检测才会通过。

## 4. 表设计

### 5 张表的关系

```
users（用户）
  └── projects（项目）           一个用户有多个项目
        └── threads（线程）       一个项目有多条聊天线程
              └── conversations（对话轮次）   一条线程有多轮对话
                    └── messages（消息）       一轮对话有多条消息
```

**为什么分这么多层？**

- **项目**对应一个沙箱，以及一份代码和预览。
- **线程**就像微信里的不同聊天窗口，同一个项目可以开多个话题。
- **对话轮次**是“用户发一句，AI 完成一次回复”的完整过程，它有自己的状态（运行中、完成、失败、取消），后面要用它实现取消和断线续传。
- **消息**是用户或 AI 说的具体内容。

### 几个关键概念

**主键（primary key）**：每行的唯一身份证号。本项目统一用 **UUID**，例如 `7f3a9c4d-…`。

- 为什么不用 1、2、3 这样的自增数字？自增数字容易被猜到（看到项目 5，就会猜还有项目 6），而且多台机器同时生成时容易冲突。UUID 随机且全局唯一。
- 由数据库自动生成：`defaultRandom()` 对应 SQL 里的 `gen_random_uuid()`。

**外键（foreign key）**：表与表之间的“引用”。例如 `projects.owner_id` 必须是 `users` 表里真实存在的某个 `id`。数据库会**强制检查**，引用一个不存在的用户会直接报错，从源头避免出现“孤儿数据”。

**级联删除（on delete cascade）**：删除上层数据时，下层数据自动一起删除。删掉一个项目，它的线程、对话、消息都会被清理。

**唯一约束（unique）**：

- `users.github_id` 唯一：同一个 GitHub 账号只能对应一个用户。
- `messages` 上 `(conversation_id, seq)` 组合唯一：同一轮对话里，消息序号不能重复。`seq` 用来保证消息显示顺序稳定。

**枚举（enum）**：只允许几个固定的取值。对话状态只能是 `running` / `completed` / `failed` / `cancelled` 之一，写错一个字母数据库就会拒绝。

**默认值**：不填时自动补上。比如创建时间默认是“现在”，新线程标题默认是“新对话”。

**JSONB 字段**：`messages.parts` 存的是一段 JSON。一条 AI 消息里可能同时有文字、思考过程、工具调用和工具结果，结构多变，不适合拆成固定的列。JSONB 是 Postgres 的二进制 JSON 类型，既灵活又能被查询。

**时间带时区**：所有时间字段都用 `timestamp with time zone`，避免服务器和用户在不同时区时出现时间错乱。

## 5. ORM：用 TypeScript 操作数据库

**ORM**（对象关系映射）让我们用代码里的对象和函数来操作数据库，不用手拼 SQL 字符串。本项目用 **Drizzle ORM**。

### 用 TypeScript 定义表

```ts
// server/src/db/schema.ts
export const projects = pgTable('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  ...
})
```

- 代码里用 `ownerId`（驼峰），数据库里叫 `owner_id`（下划线）。两种命名分别是 JS 和 SQL 的习惯写法，Drizzle 负责互相转换。
- `.notNull()` 表示必填。

### 用 TypeScript 读写数据

```ts
const [project] = await db.insert(projects).values({ ownerId, name: 'demo' }).returning()
const rows = await db.select().from(projects).where(eq(projects.ownerId, userId))
```

**好处是类型安全**：把 `name` 拼成 `nmae`，或者给 `ownerId` 传一个数字，编辑器都会直接标红。手写 SQL 字符串的话，这类错误要到运行时才会暴露。

## 6. 迁移（migration）

### 为什么需要迁移

表结构会随着开发不断变化：今天加一张表，明天给某张表加一列。问题是：

- 你的电脑、同事的电脑、正式服务器上的数据库，怎么保证结构一致？
- 改结构时，怎么保证已有数据不丢？

**迁移**就是把每次表结构的变化记成一个按顺序编号的 SQL 文件，就像数据库的“版本历史”：

```
drizzle/
├── 0000_init.sql        建 5 张表
├── 0001_xxx.sql         （以后）加一列
└── meta/                记录已生成的迁移
```

数据库里有一张记录表，记着“已经执行到第几个”。执行迁移时只运行还没执行过的文件，所以**重复执行是安全的**。

### 工作流程

```
1. 修改 src/db/schema.ts
2. pnpm db:generate --name 描述   → 对比差异，自动生成新的 SQL 文件
3. 检查生成的 SQL 是否符合预期
4. pnpm db:migrate               → 把还没执行的 SQL 应用到数据库
5. 把 schema.ts 和新的 SQL 文件一起提交到 git
```

**迁移文件一旦提交就不要再改。** 别人的数据库可能已经执行过它，改了会导致各处结构不一致。要调整就再生成一个新的迁移。

## 7. 连接池

每次查询都新建一个数据库连接很慢，需要网络握手和身份验证。**连接池**会预先保持几个连接，查询时借一个，用完归还，循环使用。

```ts
// server/src/db/client.ts
const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 3000 })
```

- `connectionString`：连接地址，格式是 `postgres://用户名:密码@主机:端口/数据库名`，从环境变量 `DATABASE_URL` 读取。
- `connectionTimeoutMillis: 3000`：3 秒内连不上就放弃，不会无限等待。

### 一个真实的 bug 和修复

**现象**：开发时停掉数据库，本来期望健康检查返回 503，结果整个后端进程直接退出了。

**原因**：

1. 连接池里有一个空闲连接。数据库关闭时，主动断开了这个连接。
2. pg 库通过一个 `error` **事件**通知：“池里有个连接坏了”。
3. Node.js 有个规则：`error` 事件如果**没有任何监听者**，就当作严重错误，直接结束进程。

**修复**：给连接池加一个错误监听器，只记录日志、不退出。坏连接会被连接池自动丢弃，下次查询时重新建立。

```ts
pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message)
})
```

**验证方法**是先写测试、看它失败、再修复：

1. 写一个测试：用数据库命令 `pg_terminate_backend` 强制断开一个空闲连接，模拟数据库重启。
2. 修复前运行，Vitest 报告 `Unhandled Errors: terminating connection`，说明成功复现了问题。
3. 加上监听器后再运行，错误消失。
4. 实际操作验证：数据库运行时返回 200，停掉时返回 503 且服务不退出，恢复后自动变回 200。

这就是所谓的**测试驱动修 bug**：先让测试能稳定复现问题，再修代码。以后有人不小心删掉这段监听代码，测试会立刻报错提醒。

## 8. 依赖注入：把 db 传进 app

第 1 步的 `createApp()` 没有参数，这一步改成了 `createApp({ db })`：

```ts
// index.ts（正式运行）
const { db } = createDb(env.DATABASE_URL)
createApp({ db })

// 测试
createApp({ db: 测试库的db })
createApp({ db: 一个故意连不上的db })   // 测试数据库故障的情况
```

`app` 自己不负责创建数据库连接，而是由外部**传进来**，这叫**依赖注入**。好处是测试时可以随意替换：连测试库、或者连一个必然失败的地址，来验证各种情况下的行为。

## 9. 健康检查升级

```ts
router.get('/', async (_req, res) => {
  try {
    await db.execute(sql`select 1`)              // 最简单的查询，只为确认连得上
    res.json({ status: 'ok', db: 'ok' })
  } catch {
    res.status(503).json({ status: 'error', db: 'error' })
  }
})
```

**503** 表示“服务暂时不可用”。和 500 的区别在于：500 是“代码出 bug 了”，503 是“依赖的东西暂时不在，等会儿可能就好”。以后部署到服务器上，运维系统看到 503，就知道这个实例暂时不能接流量。

## 10. 测试数据库

数据库相关的测试需要一个真实的 Postgres，不能和开发数据混在一起：

- **独立的测试库 `vcode_test`**：每个测试前用 `truncate` 清空所有表，保证测试之间互不影响。
- **`test/global-setup.ts`**：所有测试开始前执行一次迁移，保证测试库的表结构是最新的。
- **`fileParallelism: false`**（`vitest.config.ts`）：测试文件依次执行。多个文件共用一个库，同时运行的话会互相清空对方的数据。

`schema.test.ts` 验证了以下几点：

1. 主键、时间、状态等默认值会自动填充
2. JSON 消息内容能原样存取，并按 `seq` 排序
3. 同一轮对话里重复的 `seq` 会被拒绝
4. 引用不存在的用户会被外键拒绝
5. 删除项目时，下层数据级联删除，而用户不受影响

## 11. 常用命令

在 `server/` 目录下执行：

| 命令 | 作用 |
|---|---|
| `pnpm db:up` | 启动本地数据库，创建开发库和测试库 |
| `pnpm db:generate --name xxx` | 根据 schema 变化生成迁移 SQL |
| `pnpm db:migrate` | 执行迁移 |
| `docker exec -it vcode-postgres psql -U vcode -d vcode` | 进入数据库命令行 |
| `\dt` | （在 psql 里）列出所有表 |
| `\d projects` | （在 psql 里）查看某张表的结构 |
| `\q` | （在 psql 里）退出 |
| `docker stop vcode-postgres` / `docker start vcode-postgres` | 停止 / 启动数据库 |

## 12. 动手练习

1. 进入 psql，执行 `\d messages`，找到唯一约束和外键。
2. 在 psql 里手动插入一个用户和一个项目，然后删掉这个用户，观察项目是否被级联删除。
3. 停掉数据库，访问健康检查，看返回什么；再启动数据库，看是否自动恢复。
4. 给 `projects` 表加一个可为空的 `description` 文本字段：修改 `schema.ts` → 生成迁移 → 查看生成的 SQL → 执行迁移 → 用 `\d projects` 确认。

## 小结

| 概念 | 一句话 |
|---|---|
| 数据库 | 把数据存到磁盘，重启不丢 |
| 表 / 行 / 列 | 像 Excel：一张表存一类东西，一行一条记录，一列一个字段 |
| Docker 镜像 / 容器 / 数据卷 | 安装光盘 / 运行中的实例 / 外接硬盘 |
| 主键 / UUID | 每行唯一的身份证号，随机生成不可猜 |
| 外键 / 级联删除 | 强制引用必须存在；删上层自动删下层 |
| 唯一约束 / 枚举 | 不允许重复 / 只允许几个固定值 |
| JSONB | 存放结构多变的数据 |
| ORM（Drizzle） | 用 TypeScript 操作数据库，写错有提示 |
| 迁移 | 表结构的版本历史，按顺序执行、可重复运行 |
| 连接池 | 复用数据库连接；要监听 error 事件，否则进程会退出 |
| 依赖注入 | 由外部传入依赖，方便测试时替换 |
| 503 | 依赖暂时不可用，和代码 bug（500）区分开 |
