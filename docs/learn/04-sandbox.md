# 第 4 步：沙箱

**这一步的目标**：让后端能为每个项目创建一个隔离的 Docker 容器（沙箱），在里面执行命令，并且一边执行一边拿到输出，还能随时取消。以后 AI 写代码、安装依赖、启动项目，都在这个容器里进行。

**涉及的代码**：

| 文件 | 作用 |
|---|---|
| `server/src/sandbox/types.ts` | 沙箱接口：规定沙箱“能做什么” |
| `server/src/sandbox/docker.ts` | 用 Docker 实现这个接口 |
| `server/docker/sandbox.Dockerfile` | 沙箱镜像：容器里预装了什么 |
| `server/test/sandbox.docker.test.ts` | 沙箱测试 |

这一步只做后端能力，还没有接口和页面。第 6 步串联对话链路时才会用到它。

---

## 1. 为什么需要沙箱

AI 会执行各种命令：`npm install`、`rm -rf`、启动服务器……如果直接在后端所在的机器上跑：

- AI 一条写错的命令，就可能删掉服务器上的文件；
- 不同项目的依赖、端口、文件会互相干扰；
- 用户的项目代码能读到平台的密钥和数据库。

所以每个项目都要有一个**隔离的小环境**，AI 在里面随便折腾，坏了就删掉重建，不影响宿主机和其他项目。这就是**沙箱**。

## 2. 容器是怎么做到隔离的

第 2 步用 Docker 跑过数据库，这里再深入一点。

容器**不是**虚拟机。它和宿主机共用同一个操作系统内核，只是 Linux 内核给它划了一块“看起来独立”的空间：

| 隔离什么 | 效果 |
|---|---|
| 进程 | 容器里用 `ps` 只能看到自己的进程，主进程的 PID 是 1 |
| 文件系统 | 只能看到镜像里的文件，看不到宿主机的文件 |
| 网络 | 有自己的网卡和端口 |
| 资源（cgroup） | 可以限制最多用多少内存、多少 CPU、多少个进程 |

因为不需要启动一个完整的操作系统，容器**一秒内就能启动**，比虚拟机轻量得多。

## 3. 沙箱镜像

```dockerfile
# server/docker/sandbox.Dockerfile
FROM node:22-bookworm-slim                 # 基础镜像：Debian + Node.js 22

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl procps \
  && rm -rf /var/lib/apt/lists/*           # 装常用工具，再删掉安装缓存让镜像更小

RUN mkdir -p /workspace && chown node:node /workspace

USER node                                  # 之后都用普通用户 node，不用 root
WORKDIR /workspace                         # 默认工作目录
```

- **Dockerfile** 是制作镜像的“菜谱”，一行一步。
- **`FROM`** 选一个现成的镜像做基础，这里选了自带 Node.js 的 Debian 精简版。
- **为什么要 `procps`？** 它提供 `ps`、`pkill` 等查看和结束进程的工具，取消命令时要用到。
- **为什么要提前建 `/workspace` 并交给 `node` 用户？** 如果让 Docker 自动创建，这个目录会属于 root，`node` 用户就没法往里写文件。

构建镜像：

```bash
pnpm sandbox:build    # 等价于 docker build -t v-code-sandbox:dev -f docker/sandbox.Dockerfile docker
```

## 4. 接口和实现分开

```ts
// server/src/sandbox/types.ts
export interface SandboxProvider {
  ensure(projectId): Promise<SandboxInfo>        // 确保项目有一个运行中的沙箱
  get(projectId): Promise<SandboxInfo | null>    // 查询沙箱状态
  exec(projectId, command, options?): AsyncIterable<ExecChunk>  // 执行命令
  remove(projectId): Promise<void>               // 删除沙箱
}
```

`interface`（接口）只规定**能做什么**，不管**怎么做**。`DockerSandboxProvider` 是“用 Docker 来做”的具体实现。

**为什么要这样分？** 计划里以后要换成 OpenSandbox（适合多台服务器的云端沙箱）。到时候只需要再写一个 `OpenSandboxProvider` 实现同一个接口，调用沙箱的业务代码一行都不用改。

这和插座的道理一样：电器只认插座的形状（接口），不关心墙后面接的是火电还是水电（实现）。

## 5. 后端怎么控制 Docker

Docker 由一个后台服务（Docker daemon）管理，它通过一个本地文件 `/var/run/docker.sock` 接收指令。命令行里敲的 `docker run`、`docker exec`，本质上都是在往这个文件发 HTTP 请求。

后端用 **dockerode** 这个库做同样的事，只是改成在代码里调用：

```ts
const docker = new Docker()                    // 默认连接 /var/run/docker.sock
await docker.createContainer({...})            // 相当于 docker create
await container.start()                        // 相当于 docker start
await container.exec({...})                    // 相当于 docker exec
```

**安全提示**：能访问 `docker.sock`，就等于拥有宿主机的最高权限。所以**只有后端能碰它**，绝不能把它挂进沙箱容器里。

## 6. 创建沙箱：ensure

```ts
const container = await this.docker.createContainer({
  name: `vcode-sbx-${projectId}`,       // 用项目 ID 命名，一个项目一个容器
  Image: 'v-code-sandbox:dev',
  Cmd: ['sleep', 'infinity'],           // 主进程什么也不干，只是一直活着
  User: 'node',
  Labels: { 'v-code.managed': 'true', 'v-code.project-id': projectId },
  HostConfig: {
    Memory: 1 GB,                       // 最多用 1G 内存
    NanoCpus: 1 核,                     // 最多用 1 个 CPU
    PidsLimit: 512,                     // 最多 512 个进程
    CapDrop: ['ALL'],                   // 去掉所有特权
    SecurityOpt: ['no-new-privileges'], // 禁止提权
    Init: true,                         // 加一个迷你 init 进程，负责回收僵尸进程
  },
})
```

**几个设计点：**

- **为什么主进程是 `sleep infinity`？** 容器的主进程一退出，容器就停了。我们需要容器一直开着，再用 `exec` 一条条地往里面“派活”。
- **资源限制**：防止一个项目跑死循环把整台机器拖垮。`PidsLimit` 能挡住“无限复制自己”的进程（fork 炸弹）。
- **安全选项**：
  - 用普通用户 `node` 运行，不用 root；
  - `CapDrop: ['ALL']` 去掉 Linux 给 root 的各种特权；
  - `no-new-privileges` 禁止进程通过 `sudo` 之类的手段提升权限。
- **标签（Labels）**：给容器贴上“这是 v-code 管理的”标记，以后方便批量查找和清理。

**ensure 的三种情况：**

| 当前状态 | 做什么 |
|---|---|
| 容器在运行 | 直接返回 |
| 容器存在但停了 | 重新启动 |
| 没有容器 | 新建并启动 |

这种“调用多少次结果都一样”的特性叫**幂等**，调用方不用先判断状态，直接调用就行。

### 并发问题

如果两个请求**同时**为同一个项目调用 `ensure`，它们都会查到“没有容器”，然后都去创建。第二个会因为重名而报错。

解决办法是把“正在创建中”的任务记下来，后来的请求直接等同一个结果：

```ts
const existing = this.pending.get(projectId)
if (existing) return existing                 // 已经有人在创建了，等它就行
const task = this.doEnsure(projectId).finally(() => this.pending.delete(projectId))
this.pending.set(projectId, task)
return task
```

> 这个办法只在单个后端进程内有效。如果以后部署多个后端实例，需要换成数据库锁之类的方案。

## 7. 执行命令：exec

### 流式输出

`npm install` 可能要跑一分钟。如果等它全部结束才返回结果，用户会盯着空白屏幕干等。所以 `exec` 要做到**产生一点输出，就交出一点**。

```ts
for await (const chunk of provider.exec(projectId, 'npm install')) {
  if (chunk.type === 'stdout') console.log(chunk.data)   // 标准输出
  if (chunk.type === 'stderr') console.error(chunk.data) // 错误输出
  if (chunk.type === 'exit') console.log('退出码', chunk.code)
}
```

这里用的是**异步迭代器**（`async *` 函数 + `for await`）：

- `async function*` 声明的函数可以用 `yield` 一次交出一个值，然后暂停，等调用方要下一个时再继续；
- `for await` 逐个取值，没有新值时就等着，但不会卡住整个程序。

比喻：普通函数是**一次性端上整桌菜**，异步迭代器是**做好一道上一道**。

### 三个输出概念

| 名称 | 含义 |
|---|---|
| stdout（标准输出） | 程序的正常输出 |
| stderr（标准错误） | 错误信息和警告 |
| 退出码（exit code） | 程序结束时返回的数字，`0` 表示成功，其他数字表示失败 |

Docker 把 stdout 和 stderr 混在**同一条数据流**里传回来，每段数据前面有 8 字节的“头”，标明这段属于哪一类。`demuxStream` 负责把它们拆成两条流。

## 8. 取消命令：进程组

用户可能中途点“停止”，或者 AI 启动了一个停不下来的命令，这时必须能**结束这条命令和它启动的所有子进程**。

### 第一次实现的问题

命令 `sleep 300 & sleep 300` 会产生这样的进程树：

```
bash（执行命令）
├── sleep 300   （& 放到后台的那个）
└── sleep 300
```

只结束最外层的 `bash` 是不够的，两个 `sleep` 会变成“孤儿”继续运行。

### 进程组

Linux 里每个进程都属于一个**进程组**。给负数的组号发信号（`kill -TERM -组号`），就能**一次结束整组进程**。

我们的做法：

```ts
const wrapper = `echo $$ > ${pidFile}; trap 'rm -f ${pidFile}' EXIT; eval "$1"`
Cmd: ['setsid', '-w', 'bash', '-lc', wrapper, '_', command]
```

1. **`setsid`** 启动一个**新的进程组**，组长就是这个 `bash`，组号等于它的 PID。之后它启动的所有子进程都在这个组里。
2. **`echo $$ > pidFile`**：`$$` 是当前 bash 的 PID，也就是组号。把它写到一个临时文件里，取消时就知道该结束哪个组。
3. **`eval "$1"`**：执行用户的命令。命令通过参数传入，不直接拼进字符串，避免引号被搞乱。
4. **`-w`**：让 `setsid` 等命令结束，并把命令的退出码原样带出来。
5. **`trap ... EXIT`**：不管命令怎么结束，都删掉临时文件。

取消时，再执行一条命令：

```bash
kill -TERM -- -"$(cat pidFile)"     # 结束整个进程组
```

### 中间踩的一个坑

最初的写法是：外层 `bash` 记录组号，然后**再启动一个** `bash -lc` 去执行命令。结果测试发现取消后还剩一个 `sleep`。

在容器里手动复现，用 `ps` 查看进程组：

```
PID  PGID  CMD
  9     9  setsid -w bash -c ...            ← 写进文件的是 9
 15    15  bash -lc "sleep 300 & ..."       ← 但命令实际在 15 号组里
 17    15  sleep 300
 18    15  sleep 300
```

原因是：`bash -lc`（登录式 shell）启动时会自己**另开一个进程组**，所以记下的组号和命令实际所在的组对不上。

修复办法：去掉中间那层 `bash`，改成在记录组号的同一个 shell 里用 `eval` 执行命令，组号就一致了。

**教训**：遇到这类问题，不要靠猜，进到容器里用 `ps -eo pid,pgid,cmd` 看清楚实际的进程关系。

### 为什么结束进程要用 node 用户

一开始我们想用 root 去结束进程，结果没有效果。原因是创建容器时 `CapDrop: ['ALL']` 去掉了所有特权，root 也失去了“给其他用户的进程发信号”的能力。改用和命令相同的 `node` 用户就可以了。这也恰好说明那条安全设置确实生效了。

## 9. 测试

沙箱测试会真的创建 Docker 容器，所以需要先构建镜像：`pnpm sandbox:build`。

| 测试 | 验证什么 |
|---|---|
| ensure 幂等且并发安全 | 同时调用两次，只创建一个容器 |
| 区分 stdout、stderr 和退出码 | `echo out; echo err >&2; exit 3` |
| 普通用户、工作目录、文件保留 | `whoami` 是 node，`pwd` 是 /workspace，前一条命令写的文件后一条能读到 |
| cwd 和 env 参数 | 指定目录和环境变量生效，中文也正常 |
| 流式输出 | `echo first; sleep 1.5; echo second`，第一行在 1 秒内就收到 |
| 取消结束整个进程组 | 取消后没有残留的 `sleep 300` |
| 取消互不影响 | 取消一条命令，同时运行的另一条照常完成 |
| 停止后自动重启 | 容器被停掉后，`ensure` 能重新启动它 |
| 不存在的沙箱 | `exec` 报错，`remove` 重复调用不报错 |

**测试用 `vcode-test-sbx-` 前缀命名容器**，和开发用的区分开；每个测试结束都会删掉自己创建的容器，不留垃圾。

**为什么取消相关的测试很重要？** 一旦取消失效，AI 启动的进程会在后台一直跑，越积越多，最终把服务器资源耗光。这种问题平时看不出来，等发现时往往已经很严重了。

## 10. 常用命令

在 `server/` 目录下执行：

| 命令 | 作用 |
|---|---|
| `pnpm sandbox:build` | 构建沙箱镜像 |
| `pnpm test` | 运行全部测试（需要数据库和沙箱镜像） |
| `docker ps --filter label=v-code.managed` | 查看所有 v-code 沙箱 |
| `docker exec -it <容器名> bash` | 进入沙箱，手动看看里面 |
| `docker exec <容器名> ps -eo pid,pgid,user,cmd` | 查看沙箱里的进程和进程组 |
| `docker stats --no-stream` | 查看各容器的内存和 CPU 占用 |

## 11. 动手练习

1. 执行 `pnpm sandbox:build`，再用 `docker images v-code-sandbox` 看看镜像有多大。
2. 手动启动一个和沙箱配置相同的容器，进去执行 `whoami`、`ps`，体会“只能看到自己的进程”：
   ```bash
   docker run --rm -it --cap-drop ALL --security-opt no-new-privileges v-code-sandbox:dev bash
   ```
3. 在上面的容器里执行 `sleep 100 & sleep 100 &`，再用 `ps -eo pid,pgid,cmd` 观察进程组；然后用 `kill -TERM -- -<组号>` 一次结束它们。
4. 加上内存限制启动容器：`docker run --rm -m 50m v-code-sandbox:dev node -e "const a=[];while(1)a.push(new Array(1e6))"`，观察内存超限后发生什么。

## 小结

| 概念 | 一句话 |
|---|---|
| 沙箱 | 隔离的运行环境，AI 怎么折腾都不影响宿主机和其他项目 |
| 容器 vs 虚拟机 | 容器共享内核，靠内核隔离，启动快、开销小 |
| Dockerfile / 镜像 | 制作环境的菜谱 / 做好的环境模板 |
| 接口与实现 | 接口规定能做什么，实现决定怎么做；换实现不影响调用方 |
| docker.sock | 控制 Docker 的入口，等同于宿主机最高权限，不能交给沙箱 |
| 资源限制与降权 | 限制内存/CPU/进程数，去掉特权，用普通用户运行 |
| 幂等 | 调用多少次结果都一样 |
| 异步迭代器 | 做好一道上一道，实现流式输出 |
| stdout / stderr / 退出码 | 正常输出 / 错误输出 / 0 表示成功 |
| 进程组 | 一次结束命令及其所有子进程的关键 |
