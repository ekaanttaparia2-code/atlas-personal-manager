import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { MemoryAndNotesStore } from '../src/core/stores/memoryStore.ts';
import { ChatStore } from '../src/core/stores/chatStore.ts';
import { GoogleCalendarService } from '../src/core/integrations/googleCalendarService.ts';
import { DailyNewsService } from '../src/core/news/newsService.ts';
import { LlmClient } from '../src/core/ai/llmClient.ts';
import { AtlasAgent } from '../src/core/agent/atlasAgent.ts';
import { TelegramSyncBot } from '../src/core/telegram/telegramBot.ts';
import { createAtlasServer } from '../src/server/apiServer.ts';
import { loadConfig } from '../src/config/env.ts';

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Atlas Personal Manager v2 — Gemini PDF/Photo Reader & 3-Pane Daily Brief', () => {
  it('stores, searches, and deletes personal memories and notes cleanly', async () => {
    const dir = tempDir('atlas-mem-');
    try {
      const store = new MemoryAndNotesStore({ storageDir: dir });
      await store.remember('office_hours', 'Mon & Wed 3-5 PM in Block B', 'PROFILE');
      const memMatches = store.searchMemories('office hours');
      assert.strictEqual(memMatches.length, 1);
      assert.strictEqual(memMatches[0].key, 'office_hours');

      const note = store.saveNote({
        title: 'Physics Formulae',
        content: 'V = I * R and F = m * a',
        tags: ['physics', 'study'],
        pinned: true
      });
      assert.strictEqual(store.searchNotes('Formulae').length, 1);
      assert.strictEqual(store.deleteNote(note.id), true);
      assert.strictEqual(store.listNotes().length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses Gemini only (no Groq) and encodes PDF & photo attachments as inlineData parts', async () => {
    const payloads: any[] = [];
    const client = new LlmClient({
      geminiApiKey: 'test-gemini-key',
      fetchFn: async (_url: any, opts: any) => {
        payloads.push(JSON.parse(opts.body));
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Extracted timetable from PDF.' }] } }]
          }),
          { status: 200 }
        );
      }
    });

    const res = await client.generate([
      {
        role: 'user',
        content: 'Read my timetable PDF',
        attachments: [
          {
            name: 'timetable.pdf',
            mimeType: 'application/pdf',
            dataBase64: Buffer.from('%PDF-1.4 fake').toString('base64')
          },
          {
            name: 'board.png',
            mimeType: 'image/png',
            dataBase64: Buffer.from('fake-png').toString('base64')
          }
        ]
      }
    ]);

    assert.strictEqual(res.content, 'Extracted timetable from PDF.');
    assert.strictEqual(res.modelName, 'gemini-flash-lite-latest');
    const parts = payloads[0].contents[0].parts;
    assert.strictEqual(parts[1].inlineData.mimeType, 'application/pdf');
    assert.strictEqual(parts[2].inlineData.mimeType, 'image/png');

    const streamClient = new LlmClient({
      geminiApiKey: 'test-gemini-key',
      fetchFn: async () =>
        new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"Fast "}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"stream."}]}}]}\n\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
    });
    let streamed = '';
    for await (const chunk of streamClient.generateStream([{ role: 'user', content: 'Hi' }])) {
      if (chunk.text) streamed += chunk.text;
    }
    assert.strictEqual(streamed, 'Fast stream.');
  });

  it('extracts summarized headlines (max 5) with clean entities & snippets', async () => {
    const newsService = new DailyNewsService(['technology'], async () =>
      new Response(
        '<rss><channel><item><title>AI Study&#8217;s Breakthrough</title><description>&lt;p&gt;New benchmark cuts training latency in half for open models.&lt;/p&gt;</description><link>https://example.com/news1</link><pubDate>Sat, 12 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>',
        { status: 200 }
      )
    );
    const news = await newsService.getDailyHeadlines(true);
    assert.strictEqual(news.headlines.length, 1);
    assert.strictEqual(news.headlines[0].title, 'AI Study’s Breakthrough');
    assert.strictEqual(news.headlines[0].summary, 'New benchmark cuts training latency in half for open models.');
  });

  it('executes AtlasAgent PDF/photo tool calls for calendar, notes & memory without reminders/voice', async () => {
    const dir = tempDir('atlas-agent-');
    try {
      const memoryStore = new MemoryAndNotesStore({ storageDir: dir });
      const chatStore = new ChatStore(dir);
      const calendarService = new GoogleCalendarService({ storageDir: dir });
      const newsService = new DailyNewsService([], async () => new Response('<rss/>', { status: 200 }));

      let step = 0;
      const mockLlm: any = {
        generate: async () => {
          step++;
          if (step === 1) {
            return {
              content: '',
              modelName: 'gemini-flash-latest',
              toolCalls: [
                {
                  name: 'remember_detail',
                  args: { key: 'office_desk', value: 'Room 204, Admin Block', category: 'FACT' }
                },
                {
                  name: 'save_note',
                  args: { title: 'Semester Timetable', content: 'Mon 10 AM Math, Tue 2 PM Lab', pinned: true }
                },
                {
                  name: 'create_calendar_event',
                  args: { summary: 'Math Lecture', startIso: new Date(Date.now() + 7200_000).toISOString() }
                }
              ]
            };
          }
          return { content: 'Read your PDF timetable and updated calendar, notes, and memory.', modelName: 'gemini-flash-latest' };
        }
      };

      let syncCount = 0;
      const agent = new AtlasAgent({
        llm: mockLlm,
        memoryStore,
        chatStore,
        calendarService,
        newsService,
        timezone: 'Asia/Kolkata',
        onSync: () => { syncCount++; }
      });

      const out = await agent.handleMessage('Extract my timetable', 'web', [
        { name: 'timetable.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('pdf').toString('base64') }
      ]);
      assert.strictEqual(out.sideEffects.memoryChanged, true);
      assert.strictEqual(out.sideEffects.notesChanged, true);
      assert.strictEqual(out.sideEffects.calendarChanged, true);
      assert.strictEqual(out.sideEffects.relevantNoteIds.length, 1);
      assert.strictEqual(syncCount, 1);
      assert.strictEqual(memoryStore.listMemories().length, 1);
      assert.strictEqual(memoryStore.listNotes().length, 1);
      assert.strictEqual((await calendarService.listEvents()).events.length, 1);
      assert.deepStrictEqual(chatStore.list(5)[0].attachmentNames, ['timetable.pdf']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves clean HUD without reminders/voice/Groq and with PDF/photo upload controls', async () => {
    const dir = tempDir('atlas-srv-');
    try {
      const memoryStore = new MemoryAndNotesStore({ storageDir: dir });
      const chatStore = new ChatStore(dir);
      const calendarService = new GoogleCalendarService({ storageDir: dir });
      const newsService = new DailyNewsService([], async () => new Response('<rss/>', { status: 200 }));
      const llmClient = new LlmClient({});
      const agent = new AtlasAgent({
        llm: llmClient,
        memoryStore,
        chatStore,
        calendarService,
        newsService,
        timezone: 'Asia/Kolkata'
      });
      const config = loadConfig(path.join(dir, '.env'));
      const { server } = createAtlasServer({
        config,
        publicDir: path.resolve('public'),
        memoryStore,
        chatStore,
        calendarService,
        newsService,
        agent,
        llm: llmClient,
        envPath: path.join(dir, '.env')
      });

      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const addr: any = server.address();
      const base = `http://127.0.0.1:${addr.port}`;

      try {
        const htmlRes = await fetch(`${base}/`);
        assert.strictEqual(htmlRes.status, 200);
        const html = await htmlRes.text();
        assert.ok(html.includes('activeNotesBoard') && html.includes('tuckedNotesList') && html.includes('memoryList'));
        assert.ok(html.includes('monthGrid') && html.includes('calendarList'));
        assert.ok(html.includes('exportPopover') && html.includes('iconStop'));
        assert.ok(!html.includes('btnNewSheet') && !html.includes('btnOpenNotebook') && !html.includes('noteEditorDialog'), 'Manual note buttons must be removed');
        assert.ok(!html.includes('btnToggleEventForm') && !html.includes('inlineEventForm') && !html.includes('btnOpenCalendarDialog'), 'Manual calendar event & expand buttons must be removed');
        assert.ok(html.includes('btnPrevMonth') && html.includes('btnTodayMonth') && html.includes('btnNextMonth'), 'Month navigation (< Today >) must be present');
        assert.ok(!html.includes('btnOpenCalendarDialog') && !html.includes('btnShowAllDays'), 'Expand and All controls must be removed');
        const css = fs.readFileSync(path.resolve('public/css/atlas.css'), 'utf-8');
        assert.ok(css.includes('.export-popover:popover-open') && css.includes('[hidden] {'), 'Popover must remain closed until opened and hidden must apply cleanly');
        assert.ok(html.includes('fileInput') && html.includes('accept="application/pdf,image/*"'));
        assert.ok(html.includes('Daily Brief') && html.includes('Summarized Headlines'));
        assert.ok(!html.includes('toggleAutoSpeak') && !html.includes('btnMic'), 'Voice controls must be removed');
        assert.ok(!html.includes('tabReminders') && !html.includes('modalReminder'), 'Reminders UI must be removed');

        await memoryStore.remember('study_goal', 'Finish physics notes before exam', 'GOAL');
        memoryStore.saveNote({ title: 'Exam Checklist', content: 'Chapters 1 to 4', pinned: true });
        await calendarService.createEvent({ summary: 'Written English Exam', startIso: new Date().toISOString() });

        const expMd = await fetch(`${base}/api/export?scope=all&format=md`);
        assert.strictEqual(expMd.status, 200);
        const mdText = await expMd.text();
        assert.ok(mdText.includes('Finish physics notes before exam'));
        assert.ok(mdText.includes('Exam Checklist'));
        assert.ok(mdText.includes('Written English Exam'));

        const expJson = await fetch(`${base}/api/export?scope=all&format=json`);
        assert.strictEqual(expJson.status, 200);
        const jsonData: any = await expJson.json();
        assert.strictEqual(jsonData.memories.length, 1);
        assert.strictEqual(jsonData.notes.length, 1);
        assert.strictEqual(jsonData.calendar.length, 1);

        assert.ok(html.includes('btnSettings') && html.includes('settingsDialog') && html.includes('setupGateDialog') && html.includes('gateGeminiKey') && html.includes('/assets/atlas-icon.png'));
        const setGet = await fetch(`${base}/api/settings`);
        assert.strictEqual(setGet.status, 200);
        const setJson: any = await setGet.json();
        assert.strictEqual(typeof setJson.timezone, 'string');
        const prevTz = process.env.TIMEZONE;
        const prevTopics = process.env.NEWS_TOPICS;
        try {
          const setPost = await fetch(`${base}/api/settings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ timezone: 'America/New_York', newsTopics: 'ai, science' })
          });
          assert.strictEqual(setPost.status, 200);
          const updated: any = await setPost.json();
          assert.strictEqual(updated.timezone, 'America/New_York');
          assert.deepStrictEqual(updated.newsTopics, ['ai', 'science']);
          assert.ok(fs.existsSync(path.join(dir, '.env')));
        } finally {
          if (prevTz === undefined) delete process.env.TIMEZONE; else process.env.TIMEZONE = prevTz;
          if (prevTopics === undefined) delete process.env.NEWS_TOPICS; else process.env.NEWS_TOPICS = prevTopics;
        }

        const wsRes = await fetch(`${base}/api/workspace`);
        assert.strictEqual(wsRes.status, 200);
        const ws = await wsRes.json();
        assert.strictEqual(ws.reminders, undefined);

        const streamRes = await fetch(`${base}/api/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'Ping stream' })
        });
        assert.strictEqual(streamRes.status, 200);
        assert.ok((streamRes.headers.get('content-type') || '').includes('text/event-stream'));
        const sseText = await streamRes.text();
        assert.ok(sseText.includes('event: delta') && sseText.includes('event: done'));

        const atlasJs = fs.readFileSync(path.resolve('public/js/atlas.js'), 'utf-8');
        assert.ok(!atlasJs.includes('innerHTML'), 'Atlas HUD client must never assign raw innerHTML');
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('TelegramSyncBot sends chunked owner messages safely', async () => {
    const sent: any[] = [];
    const bot = new TelegramSyncBot(
      {
        botToken: '123456:fake-token',
        ownerId: '99999',
        fetchFn: async (_url: any, opts: any) => {
          sent.push(JSON.parse(opts.body));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
      },
      {} as any
    );
    const ok = await bot.sendMessage('Atlas PDF update ready');
    assert.strictEqual(ok, true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].chat_id, '99999');
  });

  it('supports live web search and injects full personal context into every turn', async () => {
    const dir = tempDir('atlas-ctx-');
    try {
      const memoryStore = new MemoryAndNotesStore({ storageDir: dir });
      const chatStore = new ChatStore(dir);
      const calendarService = new GoogleCalendarService({ storageDir: dir });
      await memoryStore.remember('major', 'Computer Science', 'PROFILE');
      memoryStore.saveNote({ title: 'Operating Hours', content: 'Library open 8am to 10pm', pinned: true });
      await calendarService.createEvent({ summary: 'Written English Exam', startIso: new Date(Date.now() + 86400_000).toISOString() });

      const newsService = new DailyNewsService([], async (url: any) => {
        const u = String(url);
        if (u.includes('wikipedia.org')) {
          return new Response(JSON.stringify({ query: { search: [{ title: 'Node.js', snippet: 'JavaScript runtime' }] } }), { status: 200 });
        }
        return new Response('<rss><channel><item><title>Node 24 LTS</title><description>Released cleanly.</description><link>https://nodejs.org</link></item></channel></rss>', { status: 200 });
      });

      const web = await newsService.searchWeb('Node LTS');
      assert.strictEqual(web.results.length, 2);

      let capturedSystemPrompt = '';
      const llm = new LlmClient({
        geminiApiKey: 'test-key',
        fetchFn: async (_u: any, opts: any) => {
          const body = JSON.parse(opts.body);
          capturedSystemPrompt = body.system_instruction?.parts?.[0]?.text || '';
          return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Noted!' }] } }] }), { status: 200 });
        }
      });

      const agent = new AtlasAgent({ memoryStore, chatStore, calendarService, newsService, llm, timezone: 'Asia/Kolkata' });
      await agent.handleMessage('What do I have tomorrow?', 'web');
      assert.ok(capturedSystemPrompt.includes('Computer Science'));
      assert.ok(capturedSystemPrompt.includes('Operating Hours'));
      assert.ok(capturedSystemPrompt.includes('Written English Exam'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
