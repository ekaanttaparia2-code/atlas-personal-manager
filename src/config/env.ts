import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface AtlasConfig {
  port: number;
  host: string;
  timezone: string;
  geminiApiKey?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  telegramEnabled: boolean;
  telegramBotToken?: string;
  telegramOwnerId?: string;
  newsTopics: string[];
}

export interface ProviderStatus {
  gemini: boolean;
  supabase: boolean;
  googleCalendar: boolean;
  telegram: boolean;
}

export function getProjectRoot(): string {
  if (process.env.ATLAS_APP_ROOT?.trim()) {
    return path.resolve(process.env.ATLAS_APP_ROOT.trim());
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  if (path.basename(currentDir) === 'dist') {
    return path.resolve(currentDir, '..');
  }
  return path.resolve(currentDir, '..', '..');
}

export function getWritableDataRoot(): string {
  return process.env.ATLAS_DATA_DIR?.trim()
    ? path.resolve(process.env.ATLAS_DATA_DIR.trim())
    : getProjectRoot();
}

function isRealValue(val?: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return !(
    lower.includes('your_') ||
    lower.includes('your-project-id') ||
    lower.includes('replace_with') ||
    lower === 'placeholder'
  );
}

export function loadConfig(customEnvPath?: string): AtlasConfig {
  const dataRoot = getWritableDataRoot();
  const envPath = customEnvPath || path.join(dataRoot, '.env');
  if (fs.existsSync(envPath) && typeof (process as any).loadEnvFile === 'function') {
    try {
      (process as any).loadEnvFile(envPath);
    } catch {
      // Optional when env vars are injected externally
    }
  }

  const port = Math.max(1024, Math.min(65535, Number(process.env.PORT) || 3100));
  const host = (process.env.HOST || '127.0.0.1').trim();
  const rawTopics = (process.env.NEWS_TOPICS || 'technology,ai,science,world')
    .split(',')
    .map(t => t.trim().toLowerCase())
    .filter(Boolean);

  return {
    port,
    host,
    timezone: (process.env.TIMEZONE || 'Asia/Kolkata').trim(),
    geminiApiKey: isRealValue(process.env.GEMINI_API_KEY) ? process.env.GEMINI_API_KEY!.trim() : undefined,
    supabaseUrl: isRealValue(process.env.SUPABASE_URL) ? process.env.SUPABASE_URL!.trim() : undefined,
    supabaseAnonKey: isRealValue(process.env.SUPABASE_ANON_KEY) ? process.env.SUPABASE_ANON_KEY!.trim() : undefined,
    googleClientId: isRealValue(process.env.GOOGLE_CLIENT_ID) ? process.env.GOOGLE_CLIENT_ID!.trim() : undefined,
    googleClientSecret: isRealValue(process.env.GOOGLE_CLIENT_SECRET) ? process.env.GOOGLE_CLIENT_SECRET!.trim() : undefined,
    googleRedirectUri: isRealValue(process.env.GOOGLE_REDIRECT_URI)
      ? process.env.GOOGLE_REDIRECT_URI!.trim()
      : `http://localhost:${port}/api/google/callback`,
    telegramEnabled: process.env.TELEGRAM_ENABLED !== 'false',
    telegramBotToken: isRealValue(process.env.TELEGRAM_BOT_TOKEN) ? process.env.TELEGRAM_BOT_TOKEN!.trim() : undefined,
    telegramOwnerId: isRealValue(process.env.TELEGRAM_OWNER_ID || process.env.TELEGRAM_USER_ID)
      ? (process.env.TELEGRAM_OWNER_ID || process.env.TELEGRAM_USER_ID)!.trim()
      : undefined,
    newsTopics: rawTopics.length > 0 ? rawTopics : ['technology', 'world']
  };
}

export function getProviderStatus(config: AtlasConfig): ProviderStatus {
  return {
    gemini: Boolean(config.geminiApiKey),
    supabase: Boolean(config.supabaseUrl && config.supabaseAnonKey),
    googleCalendar: Boolean(config.googleClientId && config.googleClientSecret),
    telegram: Boolean(config.telegramEnabled && config.telegramBotToken && config.telegramOwnerId)
  };
}

/**
 * Safely persists updated key=value pairs into `.env` while keeping existing lines and comments intact.
 */
export function saveEnvSettings(updates: Record<string, string>, customEnvPath?: string): void {
  const dataRoot = getWritableDataRoot();
  const envPath = customEnvPath || path.join(dataRoot, '.env');
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  const lines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)
    : ['# Atlas Personal Manager v2 Configuration'];

  const remaining = new Map<string, string>();
  for (const [k, v] of Object.entries(updates)) {
    const cleanKey = k.trim();
    if (!cleanKey) continue;
    const cleanVal = String(v ?? '').replace(/\r?\n/g, ' ').trim();
    remaining.set(cleanKey, cleanVal);
    process.env[cleanKey] = cleanVal;
  }

  const nextLines = lines.map(line => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match && remaining.has(match[1])) {
      const val = remaining.get(match[1])!;
      remaining.delete(match[1]);
      return `${match[1]}=${val}`;
    }
    return line;
  });

  for (const [k, v] of remaining.entries()) {
    nextLines.push(`${k}=${v}`);
  }

  const out = `${nextLines.join('\n').replace(/\n+$/, '')}\n`;
  const tmp = `${envPath}.tmp.${Date.now()}`;
  fs.writeFileSync(tmp, out, 'utf-8');
  fs.renameSync(tmp, envPath);
}
