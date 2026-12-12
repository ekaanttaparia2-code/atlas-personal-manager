import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AtlasConfig } from '../config/env.ts';
import { getProviderStatus, saveEnvSettings } from '../config/env.ts';
import type { MemoryAndNotesStore } from '../core/stores/memoryStore.ts';
import type { ChatStore } from '../core/stores/chatStore.ts';
import type { GoogleCalendarService } from '../core/integrations/googleCalendarService.ts';
import type { DailyNewsService } from '../core/news/newsService.ts';
import { ALLOWED_ATTACHMENT_MIMES, type ChatAttachment, type LlmClient } from '../core/ai/llmClient.ts';
import type { AtlasAgent } from '../core/agent/atlasAgent.ts';
import type { TelegramSyncBot } from '../core/telegram/telegramBot.ts';

export interface ServerDependencies {
  config: AtlasConfig;
  publicDir: string;
  memoryStore: MemoryAndNotesStore;
  chatStore: ChatStore;
  calendarService: GoogleCalendarService;
  newsService: DailyNewsService;
  agent: AtlasAgent;
  telegramBot?: TelegramSyncBot;
  llm?: LlmClient;
  envPath?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body exceeds 20 MB limit');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes?: number): Promise<any> {
  const raw = (await readBody(req, maxBytes)).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sanitizeAttachments(rawList: unknown): ChatAttachment[] {
  if (!Array.isArray(rawList)) return [];
  const valid: ChatAttachment[] = [];
  for (const item of rawList.slice(0, 4)) {
    const name = String(item?.name || 'file').trim().slice(0, 120);
    const mimeType = String(item?.mimeType || '').trim().toLowerCase();
    const dataBase64 = String(item?.dataBase64 || '').trim();
    if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType) || !dataBase64) continue;
    valid.push({ name, mimeType, dataBase64 });
  }
  return valid;
}

export function createAtlasServer(deps: ServerDependencies) {
  const sseClients = new Set<http.ServerResponse>();

  const broadcastEvent = (eventName: string, data: unknown) => {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const buildWorkspaceSnapshot = async () => {
    const [calendar, news] = await Promise.all([
      deps.calendarService.listEvents({ limit: 120 }),
      deps.newsService.getDailyHeadlines(false)
    ]);
    return {
      status: {
        providers: getProviderStatus(deps.config),
        googleCalendar: deps.calendarService.getStatus(),
        telegramRunning: deps.telegramBot?.isRunning() || false,
        timezone: deps.config.timezone
      },
      calendar,
      notes: deps.memoryStore.listNotes(),
      memories: deps.memoryStore.listMemories(),
      news,
      chat: deps.chatStore.list(60)
    };
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, service: 'atlas-personal-manager', version: '2.0.0' });
      }

      if (method === 'GET' && pathname === '/api/workspace') {
        const snapshot = await buildWorkspaceSnapshot();
        return sendJson(res, 200, snapshot);
      }

      if (method === 'GET' && pathname === '/api/settings') {
        const keyTail = deps.config.geminiApiKey ? `...${deps.config.geminiApiKey.slice(-4)}` : '';
        return sendJson(res, 200, {
          timezone: deps.config.timezone,
          newsTopics: deps.newsService.getTopics(),
          hasGeminiKey: Boolean(deps.config.geminiApiKey),
          geminiKeyHint: keyTail,
          telegramEnabled: deps.config.telegramEnabled,
          hasTelegramToken: Boolean(deps.config.telegramBotToken),
          telegramOwnerId: deps.config.telegramOwnerId || '',
          telegramRunning: deps.telegramBot?.isRunning() || false,
          googleCalendar: deps.calendarService.getStatus()
        });
      }

      if (method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const envUpdates: Record<string, string> = {};

        if (typeof body.timezone === 'string' && body.timezone.trim()) {
          const tz = body.timezone.trim();
          deps.config.timezone = tz;
          deps.agent.setTimezone(tz);
          envUpdates.TIMEZONE = tz;
        }

        if (Array.isArray(body.newsTopics) || typeof body.newsTopics === 'string') {
          const topics = Array.isArray(body.newsTopics)
            ? body.newsTopics.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean)
            : String(body.newsTopics).split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
          if (topics.length > 0) {
            deps.config.newsTopics = topics;
            deps.newsService.setTopics(topics);
            envUpdates.NEWS_TOPICS = topics.join(',');
          }
        }

        if (typeof body.geminiApiKey === 'string' && body.geminiApiKey.trim()) {
          const k = body.geminiApiKey.trim();
          deps.config.geminiApiKey = k;
          deps.llm?.setApiKey(k);
          envUpdates.GEMINI_API_KEY = k;
        }

        if (typeof body.googleClientId === 'string' && typeof body.googleClientSecret === 'string') {
          const cid = body.googleClientId.trim();
          const csec = body.googleClientSecret.trim();
          if (cid && csec) {
            deps.config.googleClientId = cid;
            deps.config.googleClientSecret = csec;
            deps.calendarService.setClientCredentials(cid, csec);
            envUpdates.GOOGLE_CLIENT_ID = cid;
            envUpdates.GOOGLE_CLIENT_SECRET = csec;
          }
        }

        let telegramTouched = false;
        if (typeof body.telegramEnabled === 'boolean') {
          deps.config.telegramEnabled = body.telegramEnabled;
          envUpdates.TELEGRAM_ENABLED = body.telegramEnabled ? 'true' : 'false';
          telegramTouched = true;
        }
        if (typeof body.telegramBotToken === 'string' && body.telegramBotToken.trim()) {
          deps.config.telegramBotToken = body.telegramBotToken.trim();
          envUpdates.TELEGRAM_BOT_TOKEN = deps.config.telegramBotToken;
          telegramTouched = true;
        }
        if (typeof body.telegramOwnerId === 'string' && body.telegramOwnerId.trim()) {
          deps.config.telegramOwnerId = body.telegramOwnerId.trim();
          envUpdates.TELEGRAM_OWNER_ID = deps.config.telegramOwnerId;
          telegramTouched = true;
        }

        if (Object.keys(envUpdates).length > 0) {
          saveEnvSettings(envUpdates, deps.envPath);
        }

        if (telegramTouched && deps.telegramBot) {
          await deps.telegramBot.applyConfig({
            enabled: deps.config.telegramEnabled,
            botToken: deps.config.telegramBotToken,
            ownerId: deps.config.telegramOwnerId
          });
        }

        broadcastEvent('workspace:sync', { settingsChanged: true });
        return sendJson(res, 200, {
          success: true,
          timezone: deps.config.timezone,
          newsTopics: deps.newsService.getTopics(),
          hasGeminiKey: Boolean(deps.config.geminiApiKey),
          telegramEnabled: deps.config.telegramEnabled,
          telegramRunning: deps.telegramBot?.isRunning() || false
        });
      }

      if (method === 'POST' && pathname === '/api/google/disconnect') {
        deps.calendarService.disconnect();
        broadcastEvent('workspace:sync', { calendarChanged: true });
        return sendJson(res, 200, { success: true });
      }

      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        res.write('event: connected\ndata: {"ok":true}\n\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // Chat with optional PDF & Photo attachments (JSON and SSE Streaming)
      if (method === 'POST' && pathname === '/api/chat/stream') {
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const attachments = sanitizeAttachments(body.attachments);
        const controller = new AbortController();
        req.on('close', () => controller.abort());

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });

        const emit = (event: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        try {
          const result = await deps.agent.handleMessage(
            String(body.message || ''),
            'web',
            attachments,
            {
              onStatus: (status) => emit('status', { status }),
              onDelta: (delta) => emit('delta', { delta })
            },
            controller.signal
          );
          emit('done', { ...result, chat: deps.chatStore.list(60) });
        } catch (err: any) {
          if (err?.name !== 'AbortError') {
            emit('error', { error: err?.message || 'Generation failed' });
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/chat') {
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const attachments = sanitizeAttachments(body.attachments);
        const result = await deps.agent.handleMessage(String(body.message || ''), 'web', attachments);
        return sendJson(res, 200, {
          ...result,
          chat: deps.chatStore.list(60)
        });
      }

      if (method === 'POST' && pathname === '/api/chat/clear') {
        deps.chatStore.clear();
        broadcastEvent('workspace:sync', { chatCleared: true });
        return sendJson(res, 200, { success: true });
      }

      // Calendar
      if (method === 'GET' && pathname === '/api/calendar') {
        const timeMin = urlObj.searchParams.get('timeMin') || undefined;
        const timeMax = urlObj.searchParams.get('timeMax') || undefined;
        const data = await deps.calendarService.listEvents({ timeMin, timeMax, limit: 120 });
        return sendJson(res, 200, data);
      }

      if (method === 'POST' && pathname === '/api/calendar') {
        const body = await readJsonBody(req);
        const resCreate = await deps.calendarService.createEvent({
          summary: String(body.summary || ''),
          startIso: body.startIso,
          endIso: body.endIso,
          startDate: body.startDate,
          location: body.location,
          description: body.description
        });
        if (!resCreate.success) return sendJson(res, 400, resCreate);
        broadcastEvent('workspace:sync', { calendarChanged: true });
        return sendJson(res, 201, resCreate);
      }

      if (method === 'PATCH' && pathname.startsWith('/api/calendar/')) {
        const eventId = decodeURIComponent(pathname.slice('/api/calendar/'.length));
        const body = await readJsonBody(req);
        const resUpdate = await deps.calendarService.updateEvent({ eventId, ...body });
        if (!resUpdate.success) return sendJson(res, 400, resUpdate);
        broadcastEvent('workspace:sync', { calendarChanged: true });
        return sendJson(res, 200, resUpdate);
      }

      if (method === 'DELETE' && pathname.startsWith('/api/calendar/')) {
        const eventId = decodeURIComponent(pathname.slice('/api/calendar/'.length));
        const resDel = await deps.calendarService.deleteEvent(eventId);
        if (!resDel.success) return sendJson(res, 400, resDel);
        broadcastEvent('workspace:sync', { calendarChanged: true });
        return sendJson(res, 200, resDel);
      }

      // Google OAuth
      if (method === 'GET' && pathname === '/api/google/connect') {
        if (!deps.calendarService.isConfigured()) {
          return sendJson(res, 400, {
            error: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured in .env.'
          });
        }
        const redirectUri = `${urlObj.protocol}//${urlObj.host}/api/google/callback`;
        const authUrl = deps.calendarService.buildAuthUrl(redirectUri);
        res.writeHead(302, { Location: authUrl });
        return res.end();
      }

      if (method === 'GET' && pathname === '/api/google/callback') {
        const code = urlObj.searchParams.get('code') || '';
        const redirectUri = `${urlObj.protocol}//${urlObj.host}/api/google/callback`;
        const result = await deps.calendarService.exchangeCode(code, redirectUri);
        broadcastEvent('workspace:sync', { calendarChanged: true });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(
          result.success
            ? `<html><body style="font-family:system-ui;background:#f4eee3;color:#1f1c18;padding:32px"><h2>Google Calendar connected (${result.email || 'Primary'})</h2><p>You can close this tab and return to Atlas.</p><script>window.opener?.postMessage({type:'atlas-google-connected'},'*');setTimeout(()=>window.close(),1200);</script></body></html>`
            : `<html><body style="font-family:system-ui;background:#f4eee3;color:#1f1c18;padding:32px"><h2>Connection failed</h2><p>${String(result.error || 'Unknown error').replace(/</g, '&lt;')}</p></body></html>`
        );
      }

      // Notes & Memory
      if (method === 'GET' && pathname === '/api/notes') {
        const q = urlObj.searchParams.get('q') || '';
        return sendJson(res, 200, {
          notes: q ? deps.memoryStore.searchNotes(q) : deps.memoryStore.listNotes()
        });
      }

      if (method === 'POST' && pathname === '/api/notes') {
        const body = await readJsonBody(req);
        const note = deps.memoryStore.saveNote({
          id: body.id,
          title: String(body.title || 'Quick Note'),
          content: String(body.content || ''),
          tags: Array.isArray(body.tags) ? body.tags : undefined,
          pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined
        });
        broadcastEvent('workspace:sync', { notesChanged: true });
        return sendJson(res, 201, { success: true, note });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/notes/')) {
        const id = decodeURIComponent(pathname.slice('/api/notes/'.length));
        const ok = deps.memoryStore.deleteNote(id);
        if (ok) broadcastEvent('workspace:sync', { notesChanged: true });
        return sendJson(res, ok ? 200 : 404, { success: ok });
      }

      if (method === 'GET' && pathname === '/api/memory') {
        return sendJson(res, 200, { memories: deps.memoryStore.listMemories() });
      }

      if (method === 'POST' && pathname === '/api/memory') {
        const body = await readJsonBody(req);
        const item = await deps.memoryStore.remember(
          String(body.key || ''),
          String(body.value || ''),
          body.category || 'FACT'
        );
        broadcastEvent('workspace:sync', { memoryChanged: true });
        return sendJson(res, 201, { success: true, memory: item });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/memory/')) {
        const keyOrId = decodeURIComponent(pathname.slice('/api/memory/'.length));
        const ok = deps.memoryStore.deleteMemory(keyOrId);
        if (ok) broadcastEvent('workspace:sync', { memoryChanged: true });
        return sendJson(res, ok ? 200 : 404, { success: ok });
      }

      // Daily Brief Headlines
      if (method === 'GET' && pathname === '/api/news') {
        const refresh = urlObj.searchParams.get('refresh') === 'true';
        const data = await deps.newsService.getDailyHeadlines(refresh);
        return sendJson(res, 200, data);
      }

      // Export Personal Memory, Notes & Calendar (Detailed Markdown or JSON)
      if (method === 'GET' && pathname === '/api/export') {
        const rawScope = (urlObj.searchParams.get('scope') || 'all').toLowerCase();
        const scope = ['all', 'memory', 'notes', 'calendar'].includes(rawScope) ? rawScope : 'all';
        const format = (urlObj.searchParams.get('format') || 'md').toLowerCase() === 'json' ? 'json' : 'md';
        const dateStamp = new Date().toISOString().slice(0, 10);

        const memories = deps.memoryStore.listMemories();
        const notes = deps.memoryStore.listNotes();
        const calendar = await deps.calendarService.listEvents({ limit: 250 });

        const payload: Record<string, unknown> = {
          exportedAt: new Date().toISOString(),
          timezone: deps.config.timezone,
          scope
        };
        if (scope === 'all' || scope === 'memory') payload.memories = memories;
        if (scope === 'all' || scope === 'notes') payload.notes = notes;
        if (scope === 'all' || scope === 'calendar') payload.calendar = calendar.events;

        if (format === 'json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="atlas-${scope}-${dateStamp}.json"`,
            'Cache-Control': 'no-store'
          });
          return res.end(JSON.stringify(payload, null, 2));
        }

        const lines: string[] = [
          `# Atlas Personal Manager Export (${scope.toUpperCase()})`,
          `Generated: ${new Date().toLocaleString('en-US', { timeZone: deps.config.timezone })} (${deps.config.timezone})`,
          ''
        ];

        if (scope === 'all' || scope === 'memory') {
          lines.push('## Personal Memory');
          if (memories.length === 0) {
            lines.push('_No personal memories saved._');
          } else {
            for (const m of memories) {
              lines.push(`- **${m.key.replace(/_/g, ' ')}** [${m.category}]: ${m.value} _(updated ${m.updatedAt.slice(0, 10)})_`);
            }
          }
          lines.push('');
        }

        if (scope === 'all' || scope === 'notes') {
          lines.push('## Sticky Notes & Sheets');
          if (notes.length === 0) {
            lines.push('_No notes saved._');
          } else {
            for (const n of notes) {
              const metaParts = [n.pinned ? 'Pinned' : 'Note', `Updated ${n.updatedAt.slice(0, 10)}`];
              if (n.tags?.length) metaParts.push(`Tags: ${n.tags.join(', ')}`);
              lines.push(`### ${n.title}`);
              lines.push(`_${metaParts.join(' · ')}_`);
              lines.push('');
              lines.push(n.content);
              lines.push('');
            }
          }
        }

        if (scope === 'all' || scope === 'calendar') {
          lines.push('## Calendar Events');
          if (calendar.events.length === 0) {
            lines.push('_No calendar events found._');
          } else {
            for (const ev of calendar.events) {
              const loc = ev.location ? ` @ ${ev.location}` : '';
              lines.push(`- **${ev.start}** — ${ev.summary}${loc}`);
              if (ev.description) lines.push(`  - ${ev.description}`);
            }
          }
          lines.push('');
        }

        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="atlas-${scope}-${dateStamp}.md"`,
          'Cache-Control': 'no-store'
        });
        return res.end(lines.join('\n'));
      }

      // Static Frontend
      const requested = pathname === '/' ? '/index.html' : pathname;
      const resolved = path.resolve(deps.publicDir, `.${requested}`);
      if (!resolved.startsWith(path.resolve(deps.publicDir))) {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(resolved).pipe(res);
        return;
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err: any) {
      return sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  });

  return { server, broadcastEvent };
}
