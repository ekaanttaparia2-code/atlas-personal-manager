import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import { loadConfig, getProjectRoot, getWritableDataRoot, getProviderStatus } from './config/env.ts';
import { MemoryAndNotesStore } from './core/stores/memoryStore.ts';
import { ChatStore } from './core/stores/chatStore.ts';
import { GoogleCalendarService } from './core/integrations/googleCalendarService.ts';
import { DailyNewsService } from './core/news/newsService.ts';
import { LlmClient } from './core/ai/llmClient.ts';
import { AtlasAgent } from './core/agent/atlasAgent.ts';
import { TelegramSyncBot } from './core/telegram/telegramBot.ts';
import { createAtlasServer } from './server/apiServer.ts';

export interface StartedAtlasRuntime {
  url: string;
  port: number;
  shutdown: () => Promise<void>;
}

export async function startAtlasApp(customPort?: number): Promise<StartedAtlasRuntime> {
  const root = getProjectRoot();
  const dataRoot = getWritableDataRoot();
  const config = loadConfig();
  if (typeof customPort === 'number' && customPort >= 0) {
    config.port = customPort;
  }
  const dataDir = path.join(dataRoot, 'data');
  const publicDir = path.join(root, 'public');

  const memoryStore = new MemoryAndNotesStore({
    storageDir: dataDir,
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey
  });
  const chatStore = new ChatStore(dataDir);
  const calendarService = new GoogleCalendarService({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri: config.googleRedirectUri,
    storageDir: dataDir
  });
  const newsService = new DailyNewsService(config.newsTopics);
  const llmClient = new LlmClient({
    geminiApiKey: config.geminiApiKey
  });

  let notifySync: (effects?: Record<string, any>) => void = () => {};
  const agent = new AtlasAgent({
    llm: llmClient,
    memoryStore,
    chatStore,
    calendarService,
    newsService,
    timezone: config.timezone,
    onSync: (effects) => notifySync(effects)
  });

  const telegramBot = new TelegramSyncBot(
    {
      botToken: config.telegramEnabled ? config.telegramBotToken : undefined,
      ownerId: config.telegramOwnerId
    },
    agent,
    () => notifySync({ chatSynced: true })
  );

  const { server, broadcastEvent } = createAtlasServer({
    config,
    publicDir,
    memoryStore,
    chatStore,
    calendarService,
    newsService,
    agent,
    telegramBot,
    llm: llmClient
  });

  notifySync = (effects) => broadcastEvent('workspace:sync', effects || {});

  if (telegramBot.isConfigured()) {
    telegramBot.start();
  }

  const boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('error', onError);
      reject(err);
    };
    server.once('error', onError);
    server.listen(config.port, config.host, () => {
      server.off('error', onError);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
      const providers = getProviderStatus(config);
      console.log('====================================================');
      console.log('   Atlas Personal Manager v2 — Second Brain & PA    ');
      console.log('====================================================');
      console.log(`HUD URL:          http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${actualPort}`);
      console.log(`AI Engine:        ${providers.gemini ? 'Gemini ON' : 'Gemini OFF (needs GEMINI_API_KEY)'}`);
      console.log(`Google Calendar:  ${calendarService.isConnected() ? 'CONNECTED' : (providers.googleCalendar ? 'READY (Click Connect)' : 'LOCAL MODE')}`);
      console.log(`Telegram Sync:    ${telegramBot.isRunning() ? 'ACTIVE' : 'OFF (needs token/id)'}`);
      console.log('====================================================');
      resolve(actualPort);
    });
  });

  const url = `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${boundPort}`;
  let stopped = false;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    await telegramBot.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };

  return { url, port: boundPort, shutdown };
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  startAtlasApp()
    .then(({ shutdown }) => {
      const exitClean = async () => {
        await shutdown();
        process.exit(0);
      };
      process.on('SIGINT', exitClean);
      process.on('SIGTERM', exitClean);
    })
    .catch((err) => {
      console.error('[Atlas] Fatal startup error:', err);
      process.exit(1);
    });
}
