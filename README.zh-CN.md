# chat-demo

Android 版使用 Capacitor 打包现有移动端界面。在最近一次成功构建的 Artifacts 中下载 `chat-demo-android`，解压后在手机上安装 `app-debug.apk`。[Android 构建记录](https://github.com/xNin33/chat-demo-android/actions/workflows/android.yml)

[English](README.md) | 简体中文

基于 DeepSeek API 的本地聊天应用。浏览器直接请求 DeepSeek API。Node.js 本地服务托管前端，并将桌面端的附件原件保存在 `attachments/`。

## 运行

准备 Node.js 22.12+ 和 pnpm：

```sh
git clone https://github.com/xNin33/chat-demo.git
cd chat-demo
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开[本地应用](http://127.0.0.1:8090/)，在设置中填写 DeepSeek API Key。服务默认只监听本机，构建产物位于 `dist/`。迁移桌面安装时，请一并保留 `server.mjs`、`dist/` 和 `attachments/`。

Windows 上，安装依赖后双击 [`restart-server.cmd`](restart-server.cmd) 即可构建并重启服务器。构建失败时会保留当前服务进程，启动日志位于 `tmp/restart-server/`。

## 功能

- 搜索聊天记录并定位到匹配的消息，在会话内直接重命名。会话可通过三点菜单置顶或取消置顶，也支持多选批量操作。打开会话后，地址栏会带上 `?chat=<id>`，刷新后会从浏览器存储重新打开该会话。侧栏分批显示会话，长对话使用虚拟列表。桌面端对话导轨支持直接跳转到提问，并显示「当前版本/总版本数」。
- 编辑提问及其附件以创建分支，可在不同版本间切换，也可重新生成回复。支持流式回复、深度思考、智能搜索、链接阅读和来源引用。
- 可选择、粘贴或拖拽添加附件。图片在应用内打开，支持滚轮缩放、拖拽平移和方向键切换。点击已发文件可打开侧栏预览，文本最多显示 256 KiB，预览不完整或格式不支持时可下载原件。
- 渲染 Markdown、代码高亮、KaTeX 公式和 Mermaid 图表。宽公式可在块内横向滚动。代码块支持复制和下载，HTML 可在沙箱内预览。
- 支持语音输入、回复朗读、简体中文与英文、浅色与深色主题，以及移动端布局。

## 数据

会话保存在 IndexedDB。支持目录选择的桌面浏览器可将会话和可用图片自动备份到 `chat-demo-history-*.zip`。选择已有备份的目录时，应用读取最近修改的受支持备份；浏览器已有会话或草稿时先确认替换。手动导出的 `deepseek_data-*.zip` 作为独立快照保留。

恢复后，当前浏览器使用新的 ZIP 自动备份，保留源文件。应用会跳过空文件；如果备份载入失败，可确认尝试下一个备份。在一个标签页替换历史或切换保存目录后，其他已打开的标签页会停止保存。请先复制未保存的内容，再刷新这些页面。

从 JSON 版升级时，请在提示中重新选择原目录。使用 `chat_session_index.json` 的版本会按索引迁入会话和附件原件，全部读写成功后才替换浏览器记录。使用 `chat-demo-history.json` 的版本优先沿用同一浏览器已有的会话和原件，浏览器为空时从 JSON 恢复。后续备份写入新的 ZIP，旧文件保留。也可选择「使用浏览器存储」，稍后从「设置 → 数据管理」选择目录。

API Key 和设置保存在 localStorage。GitHub Pages 和手机正式版将附件原件保存在 IndexedDB。本机桌面服务和开发模式将原件保存在项目的 `attachments/`，IndexedDB 保存引用。发送对话、上传附件和使用语音功能时，相应内容会提交给配置的 API 服务。

本机桌面服务首次初始化时会逐个迁移当前 origin 的旧附件，写盘成功后才移除旧 Blob。失败时可启动服务后重试。迁移时沿用原网址，例如始终使用 `localhost:8090`。其他站点或 `file://` 的记录可先从旧版导出 ZIP，再在新版导入。

完整迁移本机桌面安装时，请同时备份浏览器会话数据与 `attachments/`。删除会话和替换历史时会清理已无引用的原件。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。格式与保留范围见[历史导入导出](src/services/chat/history/README.md)。

设置 → 数据管理 → 删除所有对话，会在确认后清空全部本地会话、附件原件和未发送的草稿，停止正在生成的回复并回到新对话。API Key 和其他设置保留，已上传到 API 服务的文件不受影响。

## API 模式

在「设置 → 数据管理 → API 模式」切换。原生模式使用 DeepSeek 聊天、内置联网工具和语音。自定义模式可填写 Anthropic 兼容的 Messages 端点、模型 ID 和聊天 Key。可填写完整端点，也可填写以 `/v1` 或 `/anthropic` 结尾的常见基址。若服务支持附件，应用会请求相邻的 `/files` 接口。语音仍使用单独保存的 DeepSeek Key。浏览器需要端点通过 CORS 允许应用的来源。

自定义模式可在保存 DeepSeek Key 后选用 **DeepSeek Search API**，也可选择 **自定义搜索 API**，填写完整地址和可选的 Bearer Key。输入框打开「智能搜索」后，每条文本提问会发起一次搜索，最多取五条结果交给聊天模型引用。DeepSeek 独立搜索按成功请求计费。[DeepSeek Search API](https://api-docs.deepseek.com/zh-cn/api/search/) · [计费说明](https://api-docs.deepseek.com/zh-cn/guides/search/#billing)

自定义搜索端点接收 `POST` JSON `{"query":"...","count":5}`，返回 `{"results":[{"url":"https://example.com/","title":"示例","snippet":"…","summary":"…"}]}`。每条结果只要求 `url`，其他字段可省略。聊天与搜索分别使用各自的 Key。

## 常见问题

- 上传附件返回 **HTTP 402** 时，请检查 DeepSeek API 账户余额。补足余额后，在附件卡片上重试。[DeepSeek API 错误码](https://api-docs.deepseek.com/zh-cn/quick_start/error_codes/)
- 附件原件无法读取或保存时，请确认本地服务正在运行。开发模式需要启动下方两个进程。

## 开发

在两个终端分别运行 `pnpm server:dev` 和 `pnpm dev`，然后打开[开发页面](http://localhost:8090/)。Rspack 会将本地附件请求代理到 8091 端口。

| 命令              | 用途                               |
| ----------------- | ---------------------------------- |
| `pnpm dev`        | 启动 Rspack 前端开发服务器（8090） |
| `pnpm server:dev` | 启动开发附件服务（8091）           |
| `pnpm start`      | 托管 dist 并提供附件服务（8090）   |
| `pnpm build`      | 构建到 `dist/`                     |
| `pnpm type`       | TypeScript 类型检查                |
| `pnpm lint`       | oxlint 检查                        |
| `pnpm format`     | oxfmt 格式化                       |

[rspack.config.ts](rspack.config.ts) 默认连接 `https://api.deepseek.com`。`createConfig({ apiOrigin, devServer })` 支持自定义 API 地址和开发服务器代理。

聊天默认使用 `deepseek-flash`，通过 Anthropic 兼容的 Messages 和 Files API 通信。语音使用 ASR 和 TTS 接口。自定义 API 服务需支持搜索、链接阅读、标题和 `latest_reminder` 等扩展。附件格式和大小受应用及 API 校验限制。

```text
src/
  app/                 应用布局、主题与全局样式
  components/          聊天、设置、Markdown 等界面组件
  i18n/                中英文文案
  services/
    api/               API 请求、SSE 与协议类型
    chat/              会话、消息分支、本地存储与历史导入导出
    markdown/          Markdown 解析、代码高亮与图表
    speech/            录音与朗读
  utils/               通用工具
```

## 许可证

[MIT](LICENSE)。构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
