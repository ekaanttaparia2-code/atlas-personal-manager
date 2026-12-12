import type { AtlasAgent } from '../agent/atlasAgent.ts';
import type { ChatAttachment } from '../ai/llmClient.ts';

export interface TelegramBotConfig {
  botToken?: string;
  ownerId?: string;
  fetchFn?: typeof fetch;
}

export class TelegramSyncBot {
  private botToken?: string;
  private ownerId?: string;
  private fetchFn: typeof fetch;
  private agent: AtlasAgent;
  private offset = 0;
  private running = false;
  private abortController?: AbortController;
  private pollTask?: Promise<void>;
  private onTurnSynced?: () => void;

  constructor(config: TelegramBotConfig, agent: AtlasAgent, onTurnSynced?: () => void) {
    this.botToken = config.botToken?.trim();
    this.ownerId = config.ownerId?.trim();
    this.fetchFn = config.fetchFn || globalThis.fetch;
    this.agent = agent;
    this.onTurnSynced = onTurnSynced;
  }

  public isConfigured(): boolean {
    return Boolean(this.botToken && this.ownerId);
  }

  public isRunning(): boolean {
    return this.running;
  }

  public async sendMessage(text: string): Promise<boolean> {
    if (!this.isConfigured()) return false;
    const chunks: string[] = [];
    const raw = String(text || '').trim();
    if (!raw) return false;
    for (let i = 0; i < raw.length; i += 3800) {
      chunks.push(raw.slice(i, i + 3800));
    }
    try {
      for (const chunk of chunks) {
        await this.fetchFn(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: this.ownerId,
            text: chunk
          }),
          signal: AbortSignal.timeout(10000)
        });
      }
      return true;
    } catch (err) {
      console.warn('[Telegram] Send failed:', err);
      return false;
    }
  }

  private async downloadTelegramFile(fileId: string, name: string, mimeType: string): Promise<ChatAttachment | null> {
    if (!this.botToken) return null;
    try {
      const fileRes = await this.fetchFn(
        `https://api.telegram.org/bot${this.botToken}/getFile?file_id=${encodeURIComponent(fileId)}`
      );
      const fileData: any = await fileRes.json();
      const filePath = fileData?.result?.file_path;
      if (!filePath) return null;

      const dlRes = await this.fetchFn(`https://api.telegram.org/file/bot${this.botToken}/${filePath}`);
      if (!dlRes.ok) return null;
      const buf = Buffer.from(await dlRes.arrayBuffer());
      return {
        name,
        mimeType,
        dataBase64: buf.toString('base64')
      };
    } catch {
      return null;
    }
  }

  public start(): void {
    if (this.running || !this.isConfigured()) return;
    this.running = true;
    this.abortController = new AbortController();
    this.pollTask = this.loop();
  }

  public async stop(): Promise<void> {
    this.running = false;
    this.abortController?.abort();
    try {
      await this.pollTask;
    } catch {}
  }

  public async applyConfig(opts: { enabled: boolean; botToken?: string; ownerId?: string }): Promise<void> {
    await this.stop();
    if (opts.botToken !== undefined) this.botToken = opts.botToken?.trim() || undefined;
    if (opts.ownerId !== undefined) this.ownerId = opts.ownerId?.trim() || undefined;
    if (opts.enabled && this.isConfigured()) {
      this.start();
    }
  }

  private async loop(): Promise<void> {
    let backoffMs = 2000;
    while (this.running) {
      try {
        const res = await this.fetchFn(
          `https://api.telegram.org/bot${this.botToken}/getUpdates?timeout=25&offset=${this.offset}`,
          { signal: this.abortController?.signal }
        );
        const data: any = await res.json();
        if (!res.ok) {
          if (res.status === 409) {
            console.warn('[Telegram] Polling conflict (another bot instance active); backing off 15s.');
            backoffMs = 15000;
          }
          await new Promise(r => setTimeout(r, backoffMs));
          continue;
        }
        backoffMs = 2000;
        const updates: any[] = Array.isArray(data.result) ? data.result : [];
        for (const upd of updates) {
          this.offset = Math.max(this.offset, Number(upd.update_id) + 1);
          const msg = upd.message;
          if (!msg || !msg.from || msg.from.is_bot) continue;
          if (String(msg.from.id) !== this.ownerId || msg.chat?.type !== 'private') {
            continue;
          }

          let text = typeof msg.text === 'string'
            ? msg.text.trim()
            : (typeof msg.caption === 'string' ? msg.caption.trim() : '');
          const attachments: ChatAttachment[] = [];

          if (Array.isArray(msg.photo) && msg.photo.length > 0) {
            const best = msg.photo[msg.photo.length - 1];
            const att = await this.downloadTelegramFile(best.file_id, 'telegram-photo.jpg', 'image/jpeg');
            if (att) attachments.push(att);
          }

          if (msg.document?.file_id && msg.document.mime_type === 'application/pdf') {
            const att = await this.downloadTelegramFile(
              msg.document.file_id,
              msg.document.file_name || 'document.pdf',
              'application/pdf'
            );
            if (att) attachments.push(att);
          }

          if (!text && attachments.length === 0) continue;

          if (text === '/start') {
            await this.sendMessage("Atlas is online. Send messages, photos, or PDFs here to update your notes, memory, and calendar.");
            continue;
          }
          if (text === '/today' || text === '/brief') {
            text = 'Give me a concise daily brief covering my calendar today and top summarized headlines.';
          } else if (text === '/notes') {
            text = 'Summarize my recent notes.';
          } else if (text === '/news') {
            text = 'Give me today’s summarized headlines briefly.';
          }

          const result = await this.agent.handleMessage(text, 'telegram', attachments);
          await this.sendMessage(result.reply);
          this.onTurnSynced?.();
        }
      } catch (err: any) {
        if (!this.running || err?.name === 'AbortError') break;
        await new Promise(r => setTimeout(r, backoffMs));
        backoffMs = Math.min(20000, backoffMs * 1.5);
      }
    }
  }
}
