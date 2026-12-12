import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface GoogleTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAtMs: number;
  email?: string;
  connectedAt: string;
}

export interface CalendarEventItem {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
  htmlLink?: string;
  source: 'google' | 'local';
}

export interface GoogleCalendarConfig {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  storageDir?: string;
  fetchFn?: typeof fetch;
}

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email'
];

export class GoogleCalendarService {
  private clientId: string;
  private clientSecret: string;
  private redirectUri?: string;
  private tokenFile: string;
  private localEventsFile: string;
  private fetchFn: typeof fetch;
  private tokens: GoogleTokens | null = null;
  private localEvents: CalendarEventItem[] = [];
  private reconnectReason?: string;

  constructor(config: GoogleCalendarConfig = {}) {
    this.clientId = (config.clientId || '').trim();
    this.clientSecret = (config.clientSecret || '').trim();
    this.redirectUri = config.redirectUri?.trim();
    const dir = config.storageDir || './data';
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.tokenFile = path.join(dir, 'atlas_google_tokens.json');
    this.localEventsFile = path.join(dir, 'atlas_local_calendar.json');
    this.fetchFn = config.fetchFn || globalThis.fetch;
    this.loadDisk();
  }

  private loadDisk(): void {
    if (fs.existsSync(this.tokenFile)) {
      try {
        this.tokens = JSON.parse(fs.readFileSync(this.tokenFile, 'utf-8'));
      } catch {
        this.tokens = null;
      }
    }
    if (fs.existsSync(this.localEventsFile)) {
      try {
        const list = JSON.parse(fs.readFileSync(this.localEventsFile, 'utf-8'));
        if (Array.isArray(list)) this.localEvents = list;
      } catch {
        this.localEvents = [];
      }
    }
  }

  private saveTokens(): void {
    if (!this.tokens) return;
    fs.writeFileSync(this.tokenFile, JSON.stringify(this.tokens, null, 2), 'utf-8');
  }

  private saveLocalEvents(): void {
    fs.writeFileSync(this.localEventsFile, JSON.stringify(this.localEvents, null, 2), 'utf-8');
  }

  public isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  public setClientCredentials(clientId: string, clientSecret: string): void {
    this.clientId = clientId.trim();
    this.clientSecret = clientSecret.trim();
  }

  public isConnected(): boolean {
    return Boolean(this.tokens?.accessToken);
  }

  public getStatus() {
    return {
      configured: this.isConfigured(),
      connected: this.isConnected(),
      email: this.tokens?.email,
      reconnectReason: this.reconnectReason
    };
  }

  public buildAuthUrl(redirectUri?: string): string {
    if (!this.isConfigured()) {
      throw new Error('Google Calendar OAuth client credentials are not configured in .env.');
    }
    const effective = redirectUri || this.redirectUri || 'http://localhost:3100/api/google/callback';
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: effective,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state: 'atlas-calendar'
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  public async exchangeCode(code: string, redirectUri?: string): Promise<{ success: boolean; email?: string; error?: string }> {
    if (!this.isConfigured()) {
      return { success: false, error: 'Google OAuth credentials missing.' };
    }
    const effective = redirectUri || this.redirectUri || 'http://localhost:3100/api/google/callback';
    try {
      const body = new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: effective,
        grant_type: 'authorization_code'
      });
      const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      const data: any = await res.json();
      if (!res.ok || !data.access_token) {
        return { success: false, error: data.error_description || data.error || 'OAuth code exchange failed.' };
      }
      const email = await this.fetchUserEmail(data.access_token);
      this.tokens = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || this.tokens?.refreshToken,
        expiresAtMs: Date.now() + ((Number(data.expires_in) || 3600) * 1000) - 60_000,
        email,
        connectedAt: new Date().toISOString()
      };
      this.reconnectReason = undefined;
      this.saveTokens();
      return { success: true, email };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Google OAuth exchange failed' };
    }
  }

  public disconnect(): void {
    this.tokens = null;
    this.reconnectReason = undefined;
    try {
      if (fs.existsSync(this.tokenFile)) fs.unlinkSync(this.tokenFile);
    } catch {}
  }

  private async fetchUserEmail(token: string): Promise<string | undefined> {
    try {
      const res = await this.fetchFn('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return undefined;
      const data: any = await res.json();
      return typeof data.email === 'string' ? data.email : undefined;
    } catch {
      return undefined;
    }
  }

  private async ensureAccessToken(): Promise<string> {
    if (!this.tokens) throw new Error('Google Calendar is not connected.');
    if (this.tokens.accessToken && Date.now() < this.tokens.expiresAtMs) {
      return this.tokens.accessToken;
    }
    if (!this.tokens.refreshToken || !this.isConfigured()) {
      this.reconnectReason = 'Google login expired. Click Connect Google Calendar to reconnect.';
      this.disconnect();
      throw new Error(this.reconnectReason);
    }
    const body = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.tokens.refreshToken,
      grant_type: 'refresh_token'
    });
    const res = await this.fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    const data: any = await res.json();
    if (!res.ok || !data.access_token) {
      const errCode = String(data.error || '').toLowerCase();
      if (errCode === 'invalid_grant' || errCode === 'unauthorized_client') {
        this.reconnectReason = 'Google login was revoked or expired. Reconnect once.';
        this.disconnect();
      }
      throw new Error(data.error_description || data.error || 'Failed to refresh Google access token');
    }
    this.tokens.accessToken = data.access_token;
    this.tokens.expiresAtMs = Date.now() + ((Number(data.expires_in) || 3600) * 1000) - 60_000;
    this.saveTokens();
    return this.tokens.accessToken;
  }

  public async listEvents(args: { timeMin?: string; timeMax?: string; limit?: number } = {}): Promise<{
    connected: boolean;
    email?: string;
    events: CalendarEventItem[];
    error?: string;
  }> {
    const limit = Math.min(250, Math.max(1, args.limit || 100));
    const defaultMinMs = Date.now() - 35 * 86400_000;
    const timeMinMs = args.timeMin ? new Date(args.timeMin).getTime() : defaultMinMs;
    const localFiltered = this.localEvents
      .filter(ev => new Date(ev.end || ev.start).getTime() >= timeMinMs)
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

    if (!this.isConnected()) {
      return {
        connected: false,
        events: localFiltered.slice(0, limit)
      };
    }

    try {
      const token = await this.ensureAccessToken();
      const params = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: String(limit),
        timeMin: args.timeMin || new Date(defaultMinMs).toISOString()
      });
      if (args.timeMax) params.set('timeMax', args.timeMax);

      const res = await this.fetchFn(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data: any = await res.json();
      if (!res.ok) {
        return {
          connected: true,
          email: this.tokens?.email,
          events: localFiltered.slice(0, limit),
          error: data.error?.message || `Google Calendar error (${res.status})`
        };
      }
      const googleEvents: CalendarEventItem[] = (Array.isArray(data.items) ? data.items : []).map((ev: any) => ({
        id: ev.id,
        summary: ev.summary || '(Untitled Event)',
        start: ev.start?.dateTime || ev.start?.date || '',
        end: ev.end?.dateTime || ev.end?.date || '',
        location: ev.location || undefined,
        description: ev.description || undefined,
        htmlLink: ev.htmlLink || undefined,
        source: 'google'
      }));
      const merged = [...googleEvents, ...localFiltered]
        .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
        .slice(0, limit);
      return {
        connected: true,
        email: this.tokens?.email,
        events: merged
      };
    } catch (err: any) {
      return {
        connected: this.isConnected(),
        email: this.tokens?.email,
        events: localFiltered.slice(0, limit),
        error: err?.message
      };
    }
  }

  public async createEvent(args: {
    summary: string;
    startIso?: string;
    endIso?: string;
    startDate?: string;
    endDate?: string;
    location?: string;
    description?: string;
  }): Promise<{ success: boolean; event?: CalendarEventItem; error?: string }> {
    const summary = (args.summary || '').trim();
    if (!summary) return { success: false, error: 'Event title is required.' };

    const startVal = args.startDate
      ? args.startDate
      : (args.startIso || new Date(Date.now() + 3600_000).toISOString());
    const endVal = args.endDate
      ? args.endDate
      : (args.endIso || (args.startDate
        ? (() => {
            const d = new Date(`${args.startDate}T00:00:00Z`);
            d.setUTCDate(d.getUTCDate() + 1);
            return d.toISOString().slice(0, 10);
          })()
        : new Date(new Date(startVal).getTime() + 45 * 60_000).toISOString()));

    if (!this.isConnected()) {
      const localEv: CalendarEventItem = {
        id: `local_${randomUUID()}`,
        summary,
        start: startVal,
        end: endVal,
        location: args.location?.trim() || undefined,
        description: args.description?.trim() || undefined,
        source: 'local'
      };
      this.localEvents.push(localEv);
      this.saveLocalEvents();
      return { success: true, event: localEv };
    }

    try {
      const token = await this.ensureAccessToken();
      const payload: Record<string, any> = { summary };
      if (args.startDate) {
        payload.start = { date: args.startDate };
        payload.end = { date: endVal };
      } else {
        payload.start = { dateTime: startVal };
        payload.end = { dateTime: endVal };
      }
      if (args.location) payload.location = args.location;
      if (args.description) payload.description = args.description;

      const res = await this.fetchFn('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      const data: any = await res.json();
      if (!res.ok) {
        return { success: false, error: data.error?.message || `Calendar API error (${res.status})` };
      }
      return {
        success: true,
        event: {
          id: data.id,
          summary: data.summary || summary,
          start: data.start?.dateTime || data.start?.date || startVal,
          end: data.end?.dateTime || data.end?.date || endVal,
          location: data.location,
          description: data.description,
          htmlLink: data.htmlLink,
          source: 'google'
        }
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to create calendar event' };
    }
  }

  public async updateEvent(args: {
    eventId: string;
    summary?: string;
    startIso?: string;
    endIso?: string;
    location?: string;
    description?: string;
  }): Promise<{ success: boolean; event?: CalendarEventItem; error?: string }> {
    const id = (args.eventId || '').trim();
    if (!id) return { success: false, error: 'Missing eventId.' };

    if (id.startsWith('local_') || !this.isConnected()) {
      const idx = this.localEvents.findIndex(e => e.id === id);
      if (idx < 0) return { success: false, error: 'Local event not found.' };
      const cur = this.localEvents[idx];
      if (args.summary !== undefined) cur.summary = args.summary.trim();
      if (args.startIso !== undefined) cur.start = args.startIso;
      if (args.endIso !== undefined) cur.end = args.endIso;
      if (args.location !== undefined) cur.location = args.location;
      if (args.description !== undefined) cur.description = args.description;
      this.saveLocalEvents();
      return { success: true, event: cur };
    }

    try {
      const token = await this.ensureAccessToken();
      const payload: Record<string, any> = {};
      if (args.summary !== undefined) payload.summary = args.summary;
      if (args.location !== undefined) payload.location = args.location;
      if (args.description !== undefined) payload.description = args.description;
      if (args.startIso) {
        payload.start = { dateTime: args.startIso };
        payload.end = { dateTime: args.endIso || new Date(new Date(args.startIso).getTime() + 45 * 60_000).toISOString() };
      } else if (args.endIso) {
        payload.end = { dateTime: args.endIso };
      }

      const res = await this.fetchFn(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        }
      );
      const data: any = await res.json();
      if (!res.ok) return { success: false, error: data.error?.message || 'Failed to update event' };
      return {
        success: true,
        event: {
          id: data.id,
          summary: data.summary,
          start: data.start?.dateTime || data.start?.date,
          end: data.end?.dateTime || data.end?.date,
          location: data.location,
          htmlLink: data.htmlLink,
          source: 'google'
        }
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Update failed' };
    }
  }

  public async deleteEvent(eventId: string): Promise<{ success: boolean; error?: string }> {
    const id = (eventId || '').trim();
    if (!id) return { success: false, error: 'Missing eventId.' };

    const localIdx = this.localEvents.findIndex(e => e.id === id);
    if (localIdx >= 0) {
      this.localEvents.splice(localIdx, 1);
      this.saveLocalEvents();
      return { success: true };
    }

    if (!this.isConnected()) return { success: false, error: 'Event not found.' };
    try {
      const token = await this.ensureAccessToken();
      const res = await this.fetchFn(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data: any = await res.json().catch(() => ({}));
        return { success: false, error: data.error?.message || `Failed to delete (${res.status})` };
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to delete event' };
    }
  }
}
