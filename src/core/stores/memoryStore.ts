import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export type MemoryCategory = 'PROFILE' | 'PREFERENCE' | 'GOAL' | 'FACT';

export interface PersonalMemory {
  id: string;
  key: string;
  value: string;
  category: MemoryCategory;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

const STOPWORDS = new Set([
  'the', 'is', 'are', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for',
  'my', 'me', 'you', 'about', 'what', 'when', 'where', 'how', 'do', 'i', 'it'
]);

function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .split(/[\s._-]+/)
    .filter(t => t.length > 1 && !STOPWORDS.has(t));
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export interface MemoryStoreOptions {
  storageDir?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

/**
 * Second-brain persistent store for personal facts/preferences and structured notes.
 * Persists locally in JSON and optionally mirrors memories to Supabase PostgreSQL.
 */
export class MemoryAndNotesStore {
  private memoryFile: string;
  private notesFile: string;
  private memories = new Map<string, PersonalMemory>();
  private notes = new Map<string, PersonalNote>();
  private supabaseUrl?: string;
  private supabaseAnonKey?: string;

  constructor(options: MemoryStoreOptions = {}) {
    const dir = options.storageDir || './data';
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.memoryFile = path.join(dir, 'atlas_memory.json');
    this.notesFile = path.join(dir, 'atlas_notes.json');
    this.supabaseUrl = options.supabaseUrl?.replace(/\/+$/, '');
    this.supabaseAnonKey = options.supabaseAnonKey;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (fs.existsSync(this.memoryFile)) {
      try {
        const items: PersonalMemory[] = JSON.parse(fs.readFileSync(this.memoryFile, 'utf-8'));
        for (const item of items) {
          if (item?.key) this.memories.set(item.key, item);
        }
      } catch (err) {
        console.warn('[MemoryStore] Failed to load memories:', err);
      }
    }
    if (fs.existsSync(this.notesFile)) {
      try {
        const items: PersonalNote[] = JSON.parse(fs.readFileSync(this.notesFile, 'utf-8'));
        for (const note of items) {
          if (note?.id) this.notes.set(note.id, note);
        }
      } catch (err) {
        console.warn('[MemoryStore] Failed to load notes:', err);
      }
    }
  }

  private async mirrorMemoryToSupabase(entry: PersonalMemory): Promise<void> {
    if (!this.supabaseUrl || !this.supabaseAnonKey) return;
    try {
      await fetch(`${this.supabaseUrl}/rest/v1/memories?on_conflict=key`, {
        method: 'POST',
        headers: {
          apikey: this.supabaseAnonKey,
          Authorization: `Bearer ${this.supabaseAnonKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates'
        },
        body: JSON.stringify({
          key: `atlas:${entry.key}`,
          value: entry.value,
          category: 'EXPLICIT_KNOWLEDGE',
          confidence: 1.0,
          provenance: 'USER_EXPLICIT',
          is_deleted: false,
          metadata: { atlasCategory: entry.category },
          updated_at: entry.updatedAt
        }),
        signal: AbortSignal.timeout(2500)
      });
    } catch {
      // Local store already persisted safely
    }
  }

  public async remember(key: string, value: string, category: MemoryCategory = 'FACT'): Promise<PersonalMemory> {
    const cleanKey = key.trim().toLowerCase().replace(/\s+/g, '_').slice(0, 80);
    const cleanVal = value.trim();
    if (!cleanKey || !cleanVal) {
      throw new Error('Both memory key and value are required.');
    }

    const now = new Date().toISOString();
    const existing = this.memories.get(cleanKey);
    const record: PersonalMemory = {
      id: existing?.id || randomUUID(),
      key: cleanKey,
      value: cleanVal,
      category,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    this.memories.set(cleanKey, record);
    atomicWriteJson(this.memoryFile, Array.from(this.memories.values()));
    void this.mirrorMemoryToSupabase(record);
    return record;
  }

  public listMemories(): PersonalMemory[] {
    return Array.from(this.memories.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  public searchMemories(query: string, limit = 8): PersonalMemory[] {
    const qLower = (query || '').trim().toLowerCase();
    if (!qLower) return this.listMemories().slice(0, limit);
    const tokens = tokenize(qLower);

    return Array.from(this.memories.values())
      .map(m => {
        let score = 0;
        const k = m.key.toLowerCase();
        const v = m.value.toLowerCase();
        if (k.includes(qLower)) score += 5;
        if (v.includes(qLower)) score += 3;
        for (const t of tokens) {
          if (k.includes(t)) score += 2.5;
          if (v.includes(t)) score += 1.5;
        }
        return { m, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(x => x.m);
  }

  public deleteMemory(idOrKey: string): boolean {
    const target = (idOrKey || '').trim();
    if (this.memories.delete(target)) {
      atomicWriteJson(this.memoryFile, Array.from(this.memories.values()));
      return true;
    }
    for (const [k, v] of this.memories.entries()) {
      if (v.id === target || k === target.toLowerCase()) {
        this.memories.delete(k);
        atomicWriteJson(this.memoryFile, Array.from(this.memories.values()));
        return true;
      }
    }
    return false;
  }

  public saveNote(args: { id?: string; title: string; content: string; tags?: string[]; pinned?: boolean }): PersonalNote {
    const title = (args.title || '').trim() || 'Quick Note';
    const content = (args.content ?? '').toString().trim();
    if (!title && !content) throw new Error('Note title or content is required.');

    const now = new Date().toISOString();
    const existing = args.id ? this.notes.get(args.id) : undefined;
    const note: PersonalNote = {
      id: existing?.id || randomUUID(),
      title,
      content,
      tags: Array.isArray(args.tags) ? args.tags.map(t => t.trim().toLowerCase()).filter(Boolean) : (existing?.tags || []),
      pinned: typeof args.pinned === 'boolean' ? args.pinned : (existing?.pinned ?? false),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    this.notes.set(note.id, note);
    atomicWriteJson(this.notesFile, Array.from(this.notes.values()));
    return note;
  }

  public listNotes(): PersonalNote[] {
    return Array.from(this.notes.values()).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }

  public searchNotes(query: string, limit = 10): PersonalNote[] {
    const qLower = (query || '').trim().toLowerCase();
    if (!qLower) return this.listNotes().slice(0, limit);
    const tokens = tokenize(qLower);

    return Array.from(this.notes.values())
      .map(n => {
        let score = 0;
        const text = `${n.title} ${n.content} ${n.tags.join(' ')}`.toLowerCase();
        if (text.includes(qLower)) score += 4;
        for (const t of tokens) {
          if (n.title.toLowerCase().includes(t)) score += 2.5;
          if (n.content.toLowerCase().includes(t)) score += 1.5;
          if (n.tags.some(tag => tag.includes(t))) score += 2;
        }
        return { n, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(x => x.n);
  }

  public deleteNote(id: string): boolean {
    if (this.notes.delete(id)) {
      atomicWriteJson(this.notesFile, Array.from(this.notes.values()));
      return true;
    }
    return false;
  }
}
