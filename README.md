# Atlas — Personal Manager & Second Brain

Atlas is a local-first desktop personal manager and second brain built with **Node.js (TypeScript)**, **Electron**, and **Google Gemini**. It pairs a distraction-free 3-pane editorial workbench (**Sunlit Warm Paper** & **Matte Ceramic Dusk** themes) with two-way Telegram sync and Google Calendar integration.

## Core Capabilities

- **Standalone Electron Desktop App & System Tray**: Runs quietly in the Windows system tray on boot (`--background`) with a global **`Ctrl + Alt + A`** toggle shortcut, custom taskbar/tray icon, single-instance lock, external OAuth/link handling, and desktop Settings (`electron/main.cjs`, `Atlas.cmd`).
- **Multimodal PDF & Photo Ingestion**: Drag, paste, or upload PDFs (timetables, syllabi, schedules) and photos via web chat or Telegram. Extracts events directly into your calendar, saves structured sticky notes, and remembers personal details (`src/core/ai/llmClient.ts`).
- **Monthly Calendar + Upcoming Schedule**: Full-month grid with readable multi-line exam/event tags, `< Today >` month navigation, and chronological **Upcoming** schedule (`public/js/atlas.js`), backed by Google Calendar OAuth2 with local JSON fallback (`src/core/integrations/googleCalendarService.ts`).
- **Second-Brain Notes & Personal Memory**: Always-in-context personal memories and pinned/tucked paper sheets automatically updated from chat and PDFs (`src/core/stores/memoryStore.ts`, `src/core/agent/atlasAgent.ts`).
- **Daily Brief & Live Web Search**: Concise summary + up to 5 clickable RSS headlines (`src/core/news/newsService.ts`), plus a `search_web` tool querying live news RSS and Wikipedia.
- **SSE Streaming & Send Lock**: Real-time streamed responses (`POST /api/chat/stream`), single-flight send locking, and mid-response abort/stop.
- **Export & Settings**: One-click **Export** of memories, notes, and calendar as a detailed Markdown report or complete JSON backup (`GET /api/export`), plus live **Settings** (`GET/POST /api/settings`).

## Project Structure

- `src/index.ts` — Embedded server entrypoint (`startAtlasApp`)
- `src/config/env.ts` — Environment config loader & `.env` settings persistence
- `src/server/apiServer.ts` — HTTP API, SSE workspace sync, streaming chat, OAuth & export routes
- `src/core/agent/atlasAgent.ts` — Agent loop with 12 function-calling tools and persistent personal context
- `src/core/ai/llmClient.ts` — Gemini REST & SSE streaming client (`inlineData` PDF/image support)
- `src/core/stores/` — Local JSON stores (+ optional Supabase memory mirroring)
- `src/core/integrations/googleCalendarService.ts` — Google Calendar OAuth2 & local event storage
- `src/core/news/newsService.ts` — RSS daily briefing & lightweight web search
- `src/core/telegram/telegramBot.ts` — Two-way owner-verified Telegram bot with PDF/photo support
- `electron/` — Electron main window, tray, shortcut creator & secure preload bridge
- `public/` — Zero-framework HTML/CSS/JS frontend

## Quick Start

1. **Install dependencies:**
   ```sh
   npm install
   ```
2. **Configure environment:**
   Copy `.env.example` to `.env` and add your `GEMINI_API_KEY` (and optional Google Calendar OAuth / Telegram / Supabase credentials):
   ```sh
   cp .env.example .env
   ```
3. **Run as Electron desktop app:**
   ```sh
   npm run app
   ```
   *(Or double-click `Atlas.cmd` on Windows, then use **Settings → Pin Desktop Shortcut** to pin Atlas with its icon to your Desktop.)*
4. **Run headless / browser mode only:**
   ```sh
   npm start
   ```
   Opens on `http://127.0.0.1:3100`.
5. **Run automated tests:**
   ```sh
   npm test
   ```
