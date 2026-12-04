# 学习文档

这里按开发顺序记录每一步用到的知识点，写给刚接触 Web 开发的人。建议一边看文档，一边打开对应的代码对照。

| 步骤 | 文档 | 主要内容 |
|---|---|---|
| 1 | [后端骨架](01-backend-skeleton.md) | 前后端、HTTP、端口、Node.js、包管理、TypeScript、Express 中间件、环境变量、自动化测试 |
| 2 | [数据库](02-database.md) | PostgreSQL、SQL、Docker、表设计（主键/外键/级联/约束/JSONB）、ORM、迁移、连接池、依赖注入 |
| 3 | [前端骨架](03-frontend-skeleton.md) | 浏览器如何加载页面、Vite、React 组件与状态、useEffect、fetch、开发代理与跨域、Tailwind、组件测试 |
| 4 | [沙箱](04-sandbox.md) | 容器隔离原理、Dockerfile、接口与实现分离、dockerode、资源限制与降权、幂等与并发、异步迭代器流式输出、进程组与取消 |
| 5 | [runner](05-runner.md) | Agent 循环、为什么 runner 在沙箱里、工具由谁执行与 MCP、stdin/stdout 通信与 JSON Lines、事件翻译层、缓冲区拼行、密钥传递、esbuild 与多阶段构建、.dockerignore、模型网关 |
| 6a | [对话链路（后端）](06a-chat-backend.md) | 接口与源码对齐、统一响应格式、SSE、AI SDK UI 消息流、两层翻译、增量写入与合并、事务与行锁、SDK sessionStore、HMAC token、续接决策与降级 |
| 6b | [对话链路（前端聊天页）](06b-chat-frontend.md) | 单页应用与路由、请求统一解包、zustand、useChat 与 chatId、一轮对话的生命周期、草稿线程、停止与 423、轮询、首条自动发送、streamdown、自动贴底、输入法、shadcn/ui、前端流式测试 |
| 6c | [思考过程、耗时与工具卡片](06c-message-cards.md) | UIMessage parts 分发与分组、思考折叠块与前端秒表计时、整轮耗时从会话时间戳计算、Bash/文件变更/浏览合并/Todo 卡片、工具参数协议兼容、增删行生成、与源码的差异 |
| 7 | [平台部署](07-platform-deploy.md) | 容器与 compose、多阶段镜像、nginx 静态托管与接口转发、SSE 不缓冲、密码门、健康检查与依赖顺序、沙箱加入内部网络、迁移在启动时执行、卷与备份恢复、脱敏与踩坑 |
| 8 | [断线续传、取消与版本快照](08-resume-cancel-version.md) | 流与 HTTP 连接解耦、后台继续跑 + 轮询补账本、取消只走一个入口、服务启动遗留清理、`versions` 表与 tar.gz 存档、临时目录校验后覆盖恢复、CheckpointCard 与耗时搬家、和源码差异 |
| 9 | [GitHub 登录与会话](09-github-login.md) | OAuth 2.0 授权码流程、state 防 CSRF、本地 users 表建号、`auth_sessions` 与 httpOnly cookie、白名单与 401、登录页与路由守卫、退出登录、回调地址与 HTTP/HTTPS 的坑、与源码内网身份注入的差异 |
| 10a | [工作区文件树与在线编辑](10a-workspace-files.md) | 沙箱文件读写接口、路径穿越与 shell 注入防护、平铺路径组树、Monaco 本地打包与 worker、脏状态与保存、AI 运行冲突 423、与源码差异 |
| 10b | [实时预览](10b-live-preview.md) | `.vcode.json` 启动清单、dev server 后台常驻与 curl 探活、同源路径反代、Vite `--base` 的必要性、iframe 与状态轮询、与源码内网泛域名的差异 |
| 11a | [版本管理（后端）：存档、改动清单与差异接口](11a-version-diff.md) | 迁移只追加不回改、tar/gzip 手写解包、路径穿越防护、SHA-256 摘要判变、`diffLines` 行数统计、主流程与附属功能分离失败、index/file 两种差异模式、缓存命中与现场计算、真实 Docker 沙箱验证 |
| 11b | [版本管理（前端）：历史面板、左右对照与卡片联动](11b-version-history.md) | 跨面板 `CustomEvent` 联动、受控 Popover 二次确认、Monaco `DiffEditor`、index/file 按需懒加载、恢复后统一刷新、flex 的 `min-h-0`、避免按钮重名 |
| 12a | [静态网站发布（后端）](12a-static-deploy.md) | 两条发布链路的区分、同源路径反代替代子域名、数据库逐文件存产物、保留二进制的 tar 解包、三档构建计划、构建日志与产物 stdout 分离、Vite `--base` 与 HTML 改写幂等、并发去重、真实 Docker 沙箱验证 |
| 12b | [静态网站发布（前端）](12b-deploy-panel.md) | 发布 tab、状态轮询与切回续轮询、受控 Popover 下线确认、站点地址由后端下发、避免按钮重名、与源码 SSE 日志流的取舍 |
| 13a | [MCP / Skill 用户级安装（后端）](13a-mcp-skill.md) | MCP 与 Skill 的生活类比、SDK 原生 `mcpServers` / `skills` / `settingSources`、真实沙箱七组对照实验、每轮清理 Skill 残留、迁移只追加 0007、用户级归属与命令白名单、stdin 协议扩展、真实模型端到端验证 |
| 13b | [输入框工具选择器（前端）](13b-toolbox.md) | 一个 Popover 里「技能 / 连接器」两页、目录与已安装合并、点选即安装并自动勾选、自定义 stdio 连接器只属于连接器页、zustand 选择状态、`buildChatBody` 纯函数、请求体带两个 id 数组、按钮数量角标、与源码及内部依赖的取舍 |
| 14 | [用量统计](14-usage.md) | 复用 conversations 现有 token 字段、三表 join 与 owner 隔离、纯函数聚合（轮次 / 三类 token / 只算 completed 的耗时）、按项目分组与最近 20 轮、`days` 过滤、不算钱的原因、项目列表页卡片 + 明细弹窗、与源码 usage_events 的取舍 |
| 15 | [从 Git 导入](15-git-import.md) | 为什么要「导入中」状态、首页入口与提交后跳「全部项目」、迁移 0008 `project_import_jobs`、202 + 后台 clone + 2s 轮询、URL 白名单与 `quoteArg` 双重防护、零凭证与 `.git` 忽略、重启自愈、真实 Docker 沙箱验证、与源码内网 Git 链路的取舍 |

后续每完成一步，会在这里追加一篇。
