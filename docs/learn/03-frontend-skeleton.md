# 第 3 步：前端骨架

**这一步的目标**：做出第一个网页，打开后自动请求后端的健康检查，并显示“后端：正常 / 数据库：正常”。这样前后端就真正连通了。

**涉及的代码**：`web/` 目录。

| 文件 | 作用 |
|---|---|
| `web/index.html` | 浏览器最先加载的页面 |
| `web/src/main.tsx` | 把 React 应用挂到页面上 |
| `web/src/App.tsx` | 首页组件：请求后端并显示状态 |
| `web/src/api.ts` | 封装对后端接口的调用 |
| `web/src/index.css` | 引入 Tailwind 样式 |
| `web/vite.config.ts` | 开发服务器、代理、测试配置 |
| `web/src/App.test.tsx` | 组件测试 |

---

## 1. 浏览器是怎么显示一个网页的

在地址栏输入 `http://服务器IP:5173` 后，大致会发生这些事：

```
1. 浏览器向 5173 端口请求页面        → 拿到 index.html
2. 解析 HTML，发现 <script src="/src/main.tsx">  → 再去请求这个脚本
3. 执行脚本，React 把界面画到 <div id="root"> 里
4. 界面里的代码发出 fetch('/api/health')        → 拿到后端数据，更新界面
```

网页由三种东西组成：

| 技术 | 负责 | 类比 |
|---|---|---|
| HTML | 结构：这里有个标题、那里有个列表 | 房子的骨架 |
| CSS | 样式：颜色、大小、位置 | 装修 |
| JavaScript | 行为：点击后做什么、去后端取数据 | 水电，让房子“动起来” |

我们的 `index.html` 几乎是空的，只有一个 `<div id="root">`。页面上所有内容都由 JavaScript（React）动态生成，这种网站叫**单页应用（SPA）**。

## 2. Vite：前端的开发服务器和打包工具

浏览器不认识 TypeScript，也不认识 JSX（下面会讲）。**Vite** 负责两件事：

- **开发时（`pnpm dev`）**：启动一个服务器。浏览器请求某个文件时，Vite 当场把它翻译成浏览器能懂的 JavaScript 再返回。你改了代码，页面几乎瞬间自动刷新，这叫**热更新**。
- **上线前（`pnpm build`）**：把所有代码翻译、合并、压缩，输出到 `dist/` 目录。里面只剩几个 `.html`、`.js`、`.css` 文件，放到任何静态服务器上都能用。

```
dist/index.html                  0.39 kB
dist/assets/index-xxxx.css       8.21 kB
dist/assets/index-xxxx.js      223.91 kB   ← React + 我们的代码，压缩后
```

文件名里的 `xxxx` 是根据内容算出的**哈希值**。内容一变，文件名就变，浏览器就不会继续用缓存里的旧文件。

## 3. React：用组件搭界面

### 组件就是一个返回界面的函数

```tsx
function StatusRow({ label, ok }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{ok ? '正常' : '异常'}</dd>
    </div>
  )
}
```

- 这种在 JavaScript 里写类似 HTML 的语法叫 **JSX**，文件后缀是 `.tsx`（TypeScript + JSX）。
- `{...}` 里可以写任意表达式，比如变量、三元判断。
- 组件可以像 HTML 标签一样使用：`<StatusRow label="后端" ok={true} />`。传进去的 `label`、`ok` 叫 **props**（属性）。

**为什么要拆组件？** “后端”和“数据库”两行长得一样，只是文字和状态不同。写成一个 `StatusRow` 组件，用两次就行。以后界面复杂了，就靠组件像搭积木一样组合起来。

### 状态（state）：会变的数据

页面上的内容会变：一开始显示“检测中”，拿到结果后变成“正常”或“异常”。会变的数据要用 **`useState`** 存：

```tsx
const [state, setState] = useState<State>({ kind: 'loading' })
```

- `state`：当前的值。
- `setState`：修改它的函数。**一调用它，React 就自动重新执行组件函数，把界面更新成新值对应的样子。**

这就是 React 的核心思想：**界面 = 函数(状态)**。你只负责改状态，不用自己去找“页面上的哪个文字要改”。

### 用类型把所有情况列清楚

```tsx
type State =
  | { kind: 'loading' }                      // 正在请求
  | { kind: 'done'; health: Health }         // 拿到了结果（可能是正常，也可能是数据库异常）
  | { kind: 'unreachable' }                  // 后端根本连不上
```

`|` 表示“几种情况之一”。这样写的好处是：每种情况各自带什么数据一清二楚，不会出现“明明还在加载，却去读结果”的错误，TypeScript 会直接拦住。

### useEffect：组件出现后做点事

请求后端这件事要在组件**显示出来之后**做，而且只做一次：

```tsx
useEffect(() => {
  const controller = new AbortController()
  fetchHealth(controller.signal)
    .then((health) => setState({ kind: 'done', health }))
    .catch(() => {
      if (!controller.signal.aborted) setState({ kind: 'unreachable' })
    })
  return () => controller.abort()      // 清理函数
}, [])                                  // 空数组 = 只在第一次显示时执行
```

- **第二个参数 `[]`**：依赖列表。空数组表示“只执行一次”；如果写成 `[id]`，就是 `id` 变化时重新执行。
- **返回的清理函数**：组件被移除时会调用它。这里用来**取消还没完成的请求**，避免请求回来时组件已经不在了，还去更新状态。
- **`AbortController`**：浏览器自带的“取消器”。把它的 `signal` 交给 `fetch`，之后调用 `abort()` 就能中断请求。

### StrictMode

`main.tsx` 里用 `<StrictMode>` 包住了整个应用。它只在开发时生效，会**故意把 effect 执行两次**（执行 → 清理 → 再执行），帮你检查清理函数写没写对。所以开发时在浏览器网络面板里看到两次 `/api/health` 请求是正常的，第一次会被取消。

## 4. fetch：前端怎么调用后端

```ts
// web/src/api.ts
export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch('/api/health', { signal })
  if (res.status !== 200 && res.status !== 503) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}
```

- **`fetch`**：浏览器内置的发 HTTP 请求的函数。
- **`async / await`**：网络请求需要时间。`await` 的意思是“等它回来再往下走”，但等待期间页面不会卡住。
- **为什么 503 也算正常返回？** 第 2 步约定过：后端在、数据库不在时返回 503，并且带着 `{"db":"error"}`。这对前端来说是一个**有意义的结果**（后端正常、数据库异常），而不是请求失败。
- **调用都放在 `api.ts`**：组件只管“显示”，不关心接口地址和细节。以后接口变了只改这一个文件。

### 三种结果，三种显示

| 情况 | 后端返回 | 页面显示 |
|---|---|---|
| 一切正常 | 200 `{db:"ok"}` | 后端：正常，数据库：正常 |
| 数据库停了 | 503 `{db:"error"}` | 后端：正常，数据库：异常 |
| 后端停了 | 根本没有响应，fetch 报错 | 后端：异常，数据库：异常 |

## 5. 开发代理与跨域

### 问题：同源策略

前端页面在 `5173` 端口，后端在 `4000` 端口。浏览器有一条安全规则叫**同源策略**：

> 协议、域名、端口三者完全相同才算“同源”。网页默认只能读取同源接口的响应。

`:5173` 和 `:4000` 端口不同，就是**跨域**。如果页面直接请求 `http://IP:4000/api/health`，浏览器会拦下响应，控制台报 CORS 错误。

**为什么要有这个规则？** 防止你打开一个恶意网站时，它偷偷用你的登录身份去请求你的银行接口并读取结果。

### 解决：让 Vite 帮忙转发

```ts
// web/vite.config.ts
server: {
  proxy: {
    '/api': 'http://localhost:4000',
  },
}
```

```
浏览器 ──请求 /api/health──> Vite(:5173) ──转发──> 后端(:4000)
       <──────返回结果──────            <──────返回──────
```

- 浏览器只和 `:5173` 打交道，在它看来全是**同源**请求，不存在跨域问题。
- 转发发生在服务器之间，同源策略只管浏览器，所以不受限制。
- 所以前端代码里只写**相对路径** `/api/health`，不写死后端地址。

**上线时也是同样的思路**：用 nginx 之类的服务器统一对外，`/` 返回前端页面，`/api` 转发给后端。前端代码一行都不用改。这也是第 7 步“平台部署”要做的事。

### 前端环境变量

代理目标可以用 `API_PROXY_TARGET` 修改（写在 `web/.env.local` 里）。注意它**只在开发服务器（Node.js）里使用**，不会进入浏览器代码。

Vite 有一条规则：只有 `VITE_` 开头的变量才会被打包进浏览器代码。原因是浏览器里的代码任何人都能查看，**绝对不能放密钥**，所以默认都不暴露。

## 6. Tailwind CSS：直接在标签上写样式

```tsx
<div className="w-80 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
```

每个类名对应一条样式：

| 类名 | 含义 |
|---|---|
| `w-80` | 宽度 20rem |
| `rounded-xl` | 大圆角 |
| `border border-slate-200` | 浅灰色边框 |
| `bg-white` | 白色背景 |
| `p-6` | 内边距 1.5rem |
| `shadow-sm` | 轻微阴影 |
| `flex items-center justify-between` | 横向排列、垂直居中、两端对齐 |

**为什么不写单独的 CSS 文件？** 样式就在元素旁边，改起来一眼就能看到效果；不用为每个元素想类名；没用到的样式在打包时会被自动去掉。

`index.css` 里只有一行 `@import 'tailwindcss'`，把 Tailwind 引入进来。

## 7. 组件测试

后端测试是“发请求，看返回”；前端测试是“**渲染组件，看页面上出现了什么**”。

```tsx
it('shows db error when backend returns 503', async () => {
  mockFetch(async () => Response.json({ status: 'error', db: 'error' }, { status: 503 }))
  render(<App />)
  expect(await row('后端').findByText('正常')).toBeInTheDocument()
  expect(row('数据库').getByText('异常')).toBeInTheDocument()
})
```

几个工具：

- **jsdom**：在 Node.js 里模拟一个浏览器环境，不需要真的打开浏览器，测试跑得很快。
- **Testing Library**：`render` 把组件画出来；`getByText` / `findByText` 按文字查找元素。`find` 会等一会儿，适合等异步请求回来之后才出现的内容。
- **`vi.stubGlobal('fetch', ...)`**：把 `fetch` 换成假的。测试不依赖后端是否在运行，可以随意模拟“正常”“503”“连不上”等情况。这就是第 2 步讲过的“替换依赖”思想。

**为什么按文字找元素？** 用户看到的就是文字。按文字找，测试检查的就是“用户能看到什么”，而不是内部实现。以后重构界面结构，只要文字没变，测试就不用改。

本步的 4 个测试：

1. 刚打开时显示“检测中…”
2. 后端和数据库都正常
3. 后端返回 503 → 后端正常，数据库异常
4. 后端连不上 → 两项都异常

## 8. 常用命令

在 `web/` 目录下执行：

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装依赖 |
| `pnpm dev` | 启动开发服务器（5173 端口） |
| `pnpm test` | 运行组件测试 |
| `pnpm typecheck` | 类型检查 |
| `pnpm build` | 类型检查并打包到 `dist/` |
| `pnpm preview` | 本地预览打包后的结果 |

## 9. 动手练习

1. 打开页面，按 F12 打开开发者工具，切到 **Network（网络）** 面板，刷新页面，找到 `/api/health` 请求，查看它的状态码和响应内容。
2. 执行 `docker stop vcode-postgres` 停掉数据库，刷新页面，看显示什么；再执行 `docker start vcode-postgres` 恢复。
3. 停掉后端，刷新页面，看显示什么。
4. 在 `App.tsx` 里给卡片加一行“当前时间”，保存后观察页面是否自动更新（热更新）。
5. 试着在浏览器控制台里执行 `fetch('http://服务器IP:4000/api/health')`，观察跨域报错，体会代理解决了什么问题。

## 小结

| 概念 | 一句话 |
|---|---|
| HTML / CSS / JS | 结构 / 样式 / 行为 |
| 单页应用（SPA） | 页面内容全部由 JavaScript 生成 |
| Vite | 开发时即时翻译和热更新，上线前打包压缩 |
| 组件 / JSX / props | 返回界面的函数 / 在 JS 里写类 HTML 语法 / 传给组件的参数 |
| useState | 存放会变的数据，改了界面自动更新 |
| useEffect | 组件显示后执行副作用，返回函数用于清理 |
| fetch / async-await | 浏览器发请求 / 等结果但不卡页面 |
| 同源策略 / 跨域 | 浏览器默认只允许读取同源接口的响应 |
| 开发代理 | 让浏览器只访问一个源，由 Vite 转发给后端 |
| Tailwind | 用类名直接写样式 |
| 组件测试 | 在模拟浏览器里渲染组件，按用户看到的文字检查结果 |
