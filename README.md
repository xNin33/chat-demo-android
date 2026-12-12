# chat-demo

This Android edition packages the mobile chat UI with Capacitor. Download the debug APK from the latest successful [Android build](https://github.com/xNin33/chat-demo-android/actions/workflows/android.yml). Unzip the artifact and install `app-debug.apk` on the phone.

English | [简体中文](README.zh-CN.md)

A local chat app powered by the DeepSeek API. The browser calls DeepSeek directly. A local Node.js service serves the app and stores desktop attachment originals in `attachments/`.

## Getting started

Install Node.js 22.12+ and pnpm, then run:

```sh
git clone https://github.com/xNin33/chat-demo.git
cd chat-demo
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [the local app](http://127.0.0.1:8090/) and enter your DeepSeek API key in Settings. The service listens on loopback. The build writes to `dist/`. Keep `server.mjs`, `dist/`, and `attachments/` together when moving a desktop installation.

On Windows, double-click [`restart-server.cmd`](restart-server.cmd) after installing dependencies to build and restart the server. If the build fails, the running server is kept. Startup logs are in `tmp/restart-server/`.

## Features

- Search chat history, jump to a matching message, and rename chats inline. Pin or unpin a chat from its three-dot menu, or select multiple chats for batch actions. Open chats include `?chat=<id>` in the URL so refreshing reopens the same conversation from browser storage. History loads in batches and long chats use a virtualized message list. The desktop conversation rail jumps to prompts and shows the current version and total version count.
- Edit prompts and their attachments to create branches. Switch between versions or regenerate a reply. Stream responses with deep thinking, smart search, link reading, and source citations.
- Add files by selecting, pasting, or dragging them into the composer. Open images in the app, zoom with the wheel, drag to pan, and switch images with the arrow keys. Click a sent file to open it in the side panel. The panel previews up to 256 KiB of text and offers an original-file download for unsupported formats and truncated previews.
- Render Markdown, highlighted code, KaTeX math, and Mermaid diagrams. Scroll wide formulas inside their own blocks. Copy or download code blocks and run HTML in a sandboxed preview.
- Use voice input or read replies aloud. The app supports Simplified Chinese, English, light and dark themes, and mobile layouts.

## Data and storage

Chats are stored in IndexedDB. Desktop browsers with a directory picker can automatically back up chats and available images to `chat-demo-history-*.zip`. Selecting a folder with existing backups loads the most recently modified supported backup, with confirmation if the browser already contains chats or drafts. Manually exported `deepseek_data-*.zip` files remain independent snapshots.

After a restore, the browser writes automatic backups to a new ZIP and keeps the source file intact. Empty files are skipped. If a backup fails to load, you can confirm whether to try the next one. Replacing history or switching backup folders pauses saving in other open tabs. Copy any unsaved text before reloading those tabs.

When upgrading from a JSON version, select the previous folder when prompted. For `chat_session_index.json`, the app stages the indexed sessions and original attachments before committing them to browser storage. For the `chat-demo-history.json` mirror, the app keeps the original chats and attachments if the same browser already has chats, or restores the JSON if the browser is empty. Subsequent backups use a new ZIP. Choose browser storage to skip folder setup, or select a folder later under Settings → Data management.

Your API key and settings are stored in localStorage. GitHub Pages and mobile production builds store original attachments in IndexedDB. The local desktop service and development mode keep originals in the project's `attachments/` folder and references in IndexedDB. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

The local desktop service migrates existing attachment Blobs individually, removing each Blob only after its disk write succeeds. Keep the original browser profile and origin, including hostname and port, for migration. For data from another site or `file://`, export a ZIP using the old version and import it here. Failed migrations retain the remaining Blobs and show the initialization retry UI.

Deletion and history replacement clean up only removed disk references belonging to the current browser. Cleanup failures are reported in the console and may leave unused files on disk; they do not undo committed conversation changes.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments. See the [history import/export documentation (Chinese)](src/services/chat/history/README.md) for the archive format and preservation details.

Settings → Data → Delete all chats clears all local conversations, original attachments, and unsent drafts after confirmation. It stops ongoing replies and returns to a new chat. Your API key and settings are preserved; files already uploaded to the API service are not deleted.

## API modes

In **Settings → Data → API mode**, choose **Native mode** for DeepSeek chat, built-in web tools, and voice. In **Custom mode**, save an Anthropic-compatible Messages endpoint, model ID, and an optional chat key. You can enter the complete endpoint or a common base address ending in `/v1` or `/anthropic`. Attachments use the neighboring `/files` endpoint if supported by the provider. Voice input and read-aloud playback are available only in Native mode. Browser requests require the endpoints to allow the app's origin through CORS.

In custom mode, select **DeepSeek Search API** after saving a DeepSeek key, or select **Custom search API** and provide a full endpoint and optional bearer key. With search enabled in the composer, the app sends one search per text question, requests up to five results, and passes them to the chat model for citations. DeepSeek bills successful standalone searches. [DeepSeek Search API](https://api-docs.deepseek.com/api/search/) · [Billing](https://api-docs.deepseek.com/guides/search/#billing)

A custom search endpoint accepts `POST` with `{"query":"...","count":5}` and responds with `{"results":[{"url":"https://example.com/","title":"Example","snippet":"…","summary":"…"}]}`. Only `url` is required per result. The chat endpoint and search endpoint use their own keys.

## Troubleshooting

- If attachment upload returns **HTTP 402**, check the DeepSeek API account balance, top up, and then retry from the attachment card. See [DeepSeek API error codes](https://api-docs.deepseek.com/quick_start/error_codes/).
- If the app cannot read or save attachment originals, make sure the local service is running. In development, start both processes below.

## Development

In separate terminals, run `pnpm server:dev` and `pnpm dev`, then open [the development app](http://localhost:8090/). Rspack proxies local attachment requests to port 8091.

| Command           | Description                                           |
| ----------------- | ----------------------------------------------------- |
| `pnpm dev`        | Start the Rspack frontend on port 8090                |
| `pnpm server:dev` | Start the development attachment service on port 8091 |
| `pnpm start`      | Serve the build and local attachments on port 8090    |
| `pnpm build`      | Build into `dist/`                                    |
| `pnpm type`       | Run TypeScript type checks                            |
| `pnpm lint`       | Lint with oxlint                                      |
| `pnpm format`     | Format with oxfmt                                     |

[rspack.config.ts](rspack.config.ts) uses `https://api.deepseek.com` by default. Use `createConfig({ apiOrigin, devServer })` to customize the API origin and development server proxy.

Chat uses `deepseek-flash` by default through the Anthropic-compatible Messages and Files APIs. Speech uses the ASR and TTS endpoints. A custom API service needs to support the search, link reading, titles, and `latest_reminder` extensions. Attachment formats and sizes are subject to validation by the app and the API.

```text
src/
  app/                 Application layout, themes, and global styles
  components/          Chat, settings, Markdown, and other UI components
  i18n/                English and Chinese translations
  services/
    api/               API requests, SSE, and protocol types
    chat/              Conversations, message branches, storage, and history import/export
    markdown/          Markdown parsing, syntax highlighting, and diagrams
    speech/            Audio recording and read-aloud playback
  utils/               Shared utilities
```

## License

[MIT](LICENSE). The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
