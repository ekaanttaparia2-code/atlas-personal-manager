import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source: 'web' | 'telegram' | 'system';
  timestamp: string;
  actions?: string[];
  attachmentNames?: string[];
  model?: string;
}

export class ChatStore {
  private filePath: string;
  private turns: ChatTurn[] = [];
  private readonly maxTurns = 200;

  constructor(storageDir: string = './data') {
    if (!fs.existsSync(storageDir)) fs.mkdirSync(storageDir, { recursive: true });
    this.filePath = path.join(storageDir, 'atlas_chat.json');
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const list: ChatTurn[] = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (Array.isArray(list)) this.turns = list.slice(-this.maxTurns);
    } catch (err) {
      console.warn('[ChatStore] Failed to load chat history:', err);
    }
  }

  private persist(): void {
    const tmp = `${this.filePath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(this.turns, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  public append(turn: Omit<ChatTurn, 'id' | 'timestamp'>): ChatTurn {
    const saved: ChatTurn = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      ...turn
    };
    this.turns.push(saved);
    if (this.turns.length > this.maxTurns) {
      this.turns = this.turns.slice(-this.maxTurns);
    }
    this.persist();
    return saved;
  }

  public list(limit = 60): ChatTurn[] {
    return this.turns.slice(-limit);
  }

  public clear(): void {
    this.turns = [];
    this.persist();
  }
}
