# 第 1 步：后端骨架

**这一步的目标**：搭一个能启动、能响应请求、有测试保护的最小后端。它只提供一个接口 `GET /api/health`，访问后返回 `{"status":"ok"}`。

**涉及的代码**：`server/` 目录下的全部文件。

---

## 1. 前端和后端

用餐厅打比方：

| 餐厅 | Web 应用 |
|---|---|
| 顾客 | 浏览器里的页面（前端） |
| 厨房 | 服务器上的程序（后端） |
| 菜单上的一道菜 | 一个接口，比如 `/api/health` |
| 点菜 | 前端发出一个请求 |
| 上菜 | 后端返回一份数据 |
| 门牌号 | 端口号，比如 4000 |

- **前端**负责“长什么样、怎么交互”，运行在用户的浏览器里。
- **后端**负责“数据存在哪、业务怎么处理”，运行在服务器上。

二者分开的原因：数据和密钥不能放在用户的浏览器里，必须由后端保管；后端只把前端需要的结果交出去。

## 2. HTTP：前后端怎么说话

前后端之间通过 **HTTP 协议**通信。一次通信分两半：

**请求（request）**，前端发出：

```
GET /api/health
```

- `GET` 是**请求方法**，表示“我要拿数据”。常见的还有：
  - `POST`：提交新数据（例如新建项目）
  - `PATCH`：修改部分数据
  - `DELETE`：删除数据
- `/api/health` 是**路径**，表示要访问哪个接口。

**响应（response）**，后端返回：

```
200 OK
{"status":"ok"}
```

- `200` 是**状态码**，用一个数字告诉对方结果如何：

| 状态码 | 含义 | 本项目中的例子 |
|---|---|---|
| 200 | 成功 | 健康检查正常 |
| 404 | 找不到 | 访问了不存在的路径 |
| 500 | 服务器内部出错 | 代码里抛出了意外异常 |

  规律：2 开头表示成功，4 开头表示请求方的问题，5 开头表示服务器的问题。

- `{"status":"ok"}` 是**响应体**，格式是 JSON。

### JSON

JSON 是前后端交换数据最常用的文本格式，长得和 JavaScript 对象几乎一样：

```json
{ "name": "v-code", "port": 4000, "tags": ["ai", "editor"] }
```

本项目所有接口都返回 JSON，出错时也是：

```json
{ "error": { "code": "not_found", "message": "Not Found" } }
```

统一格式的好处是：前端只需看状态码和 `code` 字段就能判断结果，不会出现有时返回网页、有时返回 JSON 的混乱情况。

## 3. 端口、localhost 与 IP

一台机器上可以同时运行很多服务，靠**端口号**区分。就像一栋楼里有很多房间，IP 是楼的地址，端口是房间号。

- 本项目后端使用 **4000** 端口。
- 端口只能被一个程序占用，两个服务不能用同一个端口，否则后启动的那个会报错。

**localhost 指“我自己这台机器”。**

当浏览器和服务在不同的机器上时（例如浏览器在自己的电脑上，服务在远程开发机上）：

```
你的电脑浏览器 ──网络──> 远程开发机 IP:4000 ──> 后端程序
```

- 在开发机上执行 `curl localhost:4000`：可以访问，因为服务就在这台机器上。
- 在自己电脑的浏览器打开 `localhost:4000`：访问不到，因为这里的 localhost 指的是你的电脑，上面没有这个服务。这时要用开发机的 IP，写成 `http://开发机IP:4000`。

## 4. Node.js 和包管理

### Node.js

JavaScript 原本只能在浏览器里运行。**Node.js** 让它也能在服务器上运行，于是前后端可以用同一种语言。本项目要求 Node.js 22 及以上版本。

### 包、package.json 和 pnpm

写程序不必什么都自己造，别人写好、发布出来的代码叫**包**（package）。`package.json` 是项目的“说明书”，主要记录两类信息。

**依赖**：项目需要哪些包。

```json
"dependencies":    { "express": "^5.1.0", "zod": "^4.1.0" },
"devDependencies": { "typescript": "^5.9.0", "vitest": "^3.2.0", ... }
```

- `dependencies`：程序运行时需要的包。
- `devDependencies`：只在开发时用的工具，比如测试和类型检查。
- `^5.1.0` 表示“5.x 系列中 5.1.0 及以上的版本都可以”。

**脚本**：给常用命令起短名字。

```json
"scripts": { "dev": "tsx watch src/index.ts", "test": "vitest run", ... }
```

执行 `pnpm dev`，实际运行的就是 `tsx watch src/index.ts`。

**pnpm** 是包管理工具，作用和 npm 一样，速度更快、更省磁盘：

- `pnpm install`：按 `package.json` 下载所有依赖，放进 `node_modules/`。
- `pnpm-lock.yaml`：锁文件，记录每个包实际安装的**精确版本**。它要提交到 git，保证别人安装到的版本和你完全一致。
- `node_modules/` 体积很大，可以随时重新安装，所以不提交到 git。

## 5. TypeScript

**TypeScript = JavaScript + 类型标注。**

```ts
const port: number = 4000
port.toUpperCase()   // 编辑器直接标红：number 上没有 toUpperCase
```

在写代码时就能发现“把数字当文字用”这类错误，不用等到运行出错才知道。项目越大，这种提前发现问题的价值就越大。

- 电脑不能直接运行 TypeScript，需要先翻译成 JavaScript。
- **tsx**：开发时直接运行 `.ts` 文件，自动完成翻译；`tsx watch` 还会在代码改动后自动重启服务。
- **tsc**：TypeScript 官方编译器。`pnpm typecheck` 只做检查不产出文件；`pnpm build` 把代码编译到 `dist/` 目录，供生产环境运行。
- **tsconfig.json**：告诉编译器检查得多严格、输出什么格式。本项目开启了 `strict` 严格模式。

## 6. Express：处理请求的框架

**Express** 是 Node.js 上最常用的后端框架，帮我们处理“接收请求、返回响应”中的重复工作。

### 路由

**路由**的意思是“什么请求交给哪段代码处理”。

```ts
// server/src/routes/health.ts
healthRouter.get('/', (_req, res) => {
  res.json({ status: 'ok' })
})
```

读作：收到 GET 请求时，返回 JSON `{ status: 'ok' }`。

- `req`（request）：请求的内容，例如参数、请求体。这里用不到，所以变量名前加了下划线。
- `res`（response）：用来给对方回话。

### 中间件：一条流水线

Express 最核心的概念是**中间件**。可以把它想成工厂流水线，请求从上往下依次经过每一道工序：

```ts
// server/src/app.ts
app.use(express.json())             // 第 1 道：把请求体文本解析成对象
app.use('/api/health', healthRouter) // 第 2 道：路径匹配就处理，处理完结束
app.use(404 兜底)                    // 第 3 道：前面都没匹配上，返回 404
app.use(errorHandler)               // 第 4 道：任何一道出错都跳到这里，返回 500
```

注意两点：

- **顺序很重要。** 404 兜底必须放在所有路由后面，否则所有请求都会被它拦下。
- **错误处理器靠参数个数识别。** 它有 4 个参数 `(err, req, res, next)`，Express 由此知道它专门处理错误。Express 5 中，async 函数里抛出的异常也会自动送到这里。

### 为什么把 app.ts 和 index.ts 分开

| 文件 | 职责 |
|---|---|
| `app.ts` | 组装应用：配置流水线，返回一个 `app` 对象，**不占用端口** |
| `index.ts` | 启动应用：读取配置，调用 `listen(端口)` 开始营业 |

分开之后，测试可以只调用 `createApp()`，在内存里直接发请求，不用真的占用端口。多个测试也能同时运行，互不冲突。

## 7. 环境变量与配置校验

### 环境变量

同一份代码，在你的电脑上用 4000 端口，部署到服务器上可能要用 80 端口；数据库地址、密钥也各不相同。这类“随环境变化的设置”不写死在代码里，而是通过**环境变量**传入。

- `.env` 文件：本地存放环境变量。里面可能有密钥，所以**不提交到 git**。
- `.env.example` 文件：模板，只列出需要哪些变量，**提交到 git**，告诉别人该怎么配置。

```
NODE_ENV=development
PORT=4000
```

`index.ts` 启动时用 Node.js 自带的 `process.loadEnvFile('.env')` 读取这个文件。

### 用 zod 校验配置

环境变量读进来都是文字，而且可能缺失或填错。直接使用的话，错误往往要到很久之后才暴露，而且很难找到原因。所以在启动时统一检查：

```ts
// server/src/config/env.ts
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
})
```

- `z.enum([...])`：只能是这几个值之一。
- `z.coerce.number()`：把文字 `"4000"` 转成数字 `4000`。
- `.int().min(1).max(65535)`：必须是 1 到 65535 之间的整数，这是端口的合法范围。
- `.default(4000)`：没填时使用默认值。

效果：

- 配置正确时，其他代码拿到的是带类型的 `env.PORT`（一定是数字）。
- 配置错误时（比如 `PORT=abc`），程序启动就报错并指出是哪一项。

这叫**快速失败**：问题越早暴露，越容易定位。

## 8. 自动化测试

**测试**是用代码检查代码。每次修改后运行 `pnpm test`，几秒钟就能知道有没有把原来能用的功能改坏，不用每次手动点一遍。

```ts
// server/test/app.test.ts
it('GET /api/health returns ok', async () => {
  const res = await request(createApp()).get('/api/health')
  expect(res.status).toBe(200)
  expect(res.body).toEqual({ status: 'ok' })
})
```

读作：访问 `/api/health`，期望状态码是 200，响应内容是 `{ status: 'ok' }`。

- **Vitest**：测试框架，负责找到并运行测试，汇总结果。
- **Supertest**：在内存里直接给 `app` 发 HTTP 请求，不需要真正启动服务。
- `it(...)`：一个测试用例；`expect(...)`：一个断言，即“我期望结果是这样”。

本步写了 4 个测试：

1. 健康检查返回 200 和 `{status: "ok"}`
2. 访问不存在的路径返回 404
3. 不填配置时使用默认值
4. 端口填错时报错

## 9. 常用命令

在 `server/` 目录下执行：

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖 |
| `pnpm dev` | 启动开发服务，改代码自动重启 |
| `pnpm test` | 运行测试 |
| `pnpm typecheck` | 只做类型检查 |
| `pnpm build` | 编译到 `dist/` |
| `pnpm start` | 运行编译后的代码 |
| `curl localhost:4000/api/health` | 在终端里发一个 GET 请求 |

## 10. 动手练习

1. 启动服务，用浏览器访问健康检查接口，再访问一个不存在的路径，观察返回结果和状态码。
2. 在 `.env` 里把 `PORT` 改成 `abc`，重新启动，看报错信息。
3. 仿照 `health.ts` 新增一个 `GET /api/time` 接口，返回当前时间 `{ "now": "..." }`，并为它写一个测试。

## 小结

| 概念 | 一句话 |
|---|---|
| 前端 / 后端 | 页面运行在浏览器，数据和业务由服务器处理 |
| HTTP | 前后端通信的规则：请求方法 + 路径，返回状态码 + 响应体 |
| 端口 | 区分同一台机器上的不同服务 |
| Node.js | 让 JavaScript 在服务器上运行 |
| package.json / pnpm | 记录依赖和脚本 / 下载依赖 |
| TypeScript | 给 JavaScript 加类型，写代码时就能发现错误 |
| Express 中间件 | 请求依次经过的流水线，顺序很重要 |
| 环境变量 + zod | 配置放在代码外面，启动时统一检查 |
| 自动化测试 | 用代码检查代码，改动后快速确认没有改坏 |
