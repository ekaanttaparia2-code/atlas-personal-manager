import type {
  LlmClient,
  FunctionDeclaration,
  ModelMessage,
  ChatAttachment
} from '../ai/llmClient.ts';
import type { MemoryAndNotesStore, MemoryCategory } from '../stores/memoryStore.ts';
import type { ChatStore } from '../stores/chatStore.ts';
import type { GoogleCalendarService } from '../integrations/googleCalendarService.ts';
import type { DailyNewsService } from '../news/newsService.ts';

export interface AgentSideEffects {
  calendarChanged: boolean;
  notesChanged: boolean;
  memoryChanged: boolean;
  relevantNoteIds: string[];
}

export interface AgentReply {
  reply: string;
  model: string;
  actions: string[];
  sideEffects: AgentSideEffects;
}

export interface StreamEventCallbacks {
  onStatus?: (status: string) => void;
  onDelta?: (delta: string) => void;
}

export interface AtlasAgentDeps {
  llm: LlmClient;
  memoryStore: MemoryAndNotesStore;
  chatStore: ChatStore;
  calendarService: GoogleCalendarService;
  newsService: DailyNewsService;
  timezone: string;
  onSync?: (effects: AgentSideEffects) => void;
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'remember_detail',
    description: 'Store or update a personal detail, office/class routine, preference, goal, or fact about the user in long-term second-brain memory.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short identifier, e.g. "study_schedule", "office_hours", "exam_date"' },
        value: { type: 'string', description: 'Fact or detail to remember accurately' },
        category: { type: 'string', enum: ['PROFILE', 'PREFERENCE', 'GOAL', 'FACT'] }
      },
      required: ['key', 'value']
    }
  },
  {
    name: 'recall_details',
    description: 'Search stored personal memories/facts about the user.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic or keywords to look up' }
      },
      required: ['query']
    }
  },
  {
    name: 'forget_detail',
    description: 'Delete a stored memory by key or id when the user asks to remove it.',
    parameters: {
      type: 'object',
      properties: {
        keyOrId: { type: 'string' }
      },
      required: ['keyOrId']
    }
  },
  {
    name: 'save_note',
    description: 'Create or update a structured personal note/sticky sheet (timetables, office details, study summaries, ideas).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing note ID to update' },
        title: { type: 'string', description: 'Concise title for the note' },
        content: { type: 'string', description: 'Full text of the note' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional short tags' },
        pinned: { type: 'boolean' }
      },
      required: ['title', 'content']
    }
  },
  {
    name: 'search_notes',
    description: 'List or search saved personal notes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords or empty string to get recent notes' }
      }
    }
  },
  {
    name: 'delete_note',
    description: 'Delete a saved note by ID.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' }
      },
      required: ['id']
    }
  },
  {
    name: 'list_calendar_events',
    description: 'Fetch upcoming events from Google Calendar (or local fallback schedule).',
    parameters: {
      type: 'object',
      properties: {
        timeMin: { type: 'string', description: 'Optional ISO start bound' },
        timeMax: { type: 'string', description: 'Optional ISO end bound' },
        limit: { type: 'number' }
      }
    }
  },
  {
    name: 'create_calendar_event',
    description: 'Add a class, meeting, deadline, or event to Google Calendar.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title' },
        startIso: { type: 'string', description: 'ISO timestamp for timed event start' },
        endIso: { type: 'string', description: 'ISO timestamp for timed event end' },
        startDate: { type: 'string', description: 'YYYY-MM-DD for all-day event' },
        endDate: { type: 'string' },
        location: { type: 'string' },
        description: { type: 'string' }
      },
      required: ['summary']
    }
  },
  {
    name: 'update_calendar_event',
    description: 'Edit or reschedule an existing calendar event by ID.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string' },
        summary: { type: 'string' },
        startIso: { type: 'string' },
        endIso: { type: 'string' },
        location: { type: 'string' },
        description: { type: 'string' }
      },
      required: ['eventId']
    }
  },
  {
    name: 'delete_calendar_event',
    description: 'Delete a calendar event by ID.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string' }
      },
      required: ['eventId']
    }
  },
  {
    name: 'get_daily_news',
    description: 'Fetch today’s concise headlines and summaries.',
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean' }
      }
    }
  },
  {
    name: 'search_web',
    description: 'Search the live web (news + Wikipedia) for recent facts, current events, dates, releases, or information outside stored personal data.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Concise search query' }
      },
      required: ['query']
    }
  }
];

export class AtlasAgent {
  private deps: AtlasAgentDeps;

  constructor(deps: AtlasAgentDeps) {
    this.deps = deps;
  }

  public setTimezone(timezone: string): void {
    const clean = timezone.trim();
    if (clean) this.deps.timezone = clean;
  }

  private async buildSystemPrompt(userMessage: string): Promise<string> {
    const now = new Date();
    const allMemories = this.deps.memoryStore.listMemories().slice(0, 50);
    const matchedMemories = this.deps.memoryStore.searchMemories(userMessage, 10);
    const mergedMemories = Array.from(new Map([...matchedMemories, ...allMemories].map(m => [m.key, m])).values());

    const memoryBlock = mergedMemories.length > 0
      ? mergedMemories.map(m => `- [${m.category}] ${m.key}: ${m.value}`).join('\n')
      : '(No stored personal details yet)';

    const allNotes = this.deps.memoryStore.listNotes().slice(0, 15);
    const notesBlock = allNotes.length > 0
      ? allNotes.map(n => {
          const snippet = n.content.replace(/\s+/g, ' ').trim().slice(0, 320);
          return `- ${n.title}${n.pinned ? ' [pinned]' : ''}: ${snippet}`;
        }).join('\n')
      : '(No saved notes yet)';

    let calendarBlock = '(No upcoming events)';
    try {
      const cal = await this.deps.calendarService.listEvents({ limit: 30 });
      if (Array.isArray(cal.events) && cal.events.length > 0) {
        calendarBlock = cal.events.slice(0, 25).map(ev => {
          const loc = ev.location ? ` (${ev.location})` : '';
          return `- ${ev.start}: ${ev.summary}${loc}`;
        }).join('\n');
      }
    } catch {}

    return [
      'You are Atlas, a calm, thoughtful Personal Manager, Second Brain, and supportive everyday buddy.',
      'Your sole focus is helping the user organize their life: remembering details about them, reading uploaded PDFs and photos (timetables, schedules, syllabi, office details, notes), taking and organizing notes, managing Google Calendar, searching live web info when needed, sharing daily briefings, and chatting naturally.',
      'You NEVER control laptop hardware, OS apps, mouse/keyboard, or screen capture.',
      `Current UTC Time: ${now.toISOString()}`,
      `User Timezone: ${this.deps.timezone} (Local: ${now.toLocaleString('en-US', { timeZone: this.deps.timezone })})`,
      '',
      'Known Personal Details & Memory (always use this context naturally when replying):',
      memoryBlock,
      '',
      'Saved Notes & Sticky Sheets:',
      notesBlock,
      '',
      'Schedule / Calendar Events:',
      calendarBlock,
      '',
      'Guidelines:',
      '- NEVER use emojis anywhere in your responses, note titles, memory entries, or calendar titles. Use clean plain text and crisp markdown only.',
      '- Be natural, concise, warm, and crisp—avoid verbose walls of text.',
      '- Always apply what you already know from Known Personal Details, Saved Notes, and Calendar Events when responding so the user never has to repeat themselves.',
      '- If the user asks about current events, recent versions/releases, live facts, or anything you might guess or be outdated on, call `search_web` first so your reply is accurate and current. If web search gives nothing relevant, say so honestly.',
      '- Whenever the user uploads a PDF or photo (timetable, schedule, office hours, handwritten note, syllabus), read all details carefully. Answer their prompt AND extract concrete entries directly: add dated/timed sessions via `create_calendar_event`, save organized summaries/office hours via `save_note`, and store recurring personal rules/preferences via `remember_detail`.',
      '- Whenever the user shares a personal fact, routine, preference, office info, or goal, save it proactively with `remember_detail`.',
      '- Never invent tool results or claim a calendar event or note was saved unless the tool returned success.'
    ].join('\n');
  }

  private describeToolStatus(name: string): string {
    const labels: Record<string, string> = {
      remember_detail: 'Saving to memory...',
      recall_details: 'Checking memory...',
      save_note: 'Saving note...',
      search_notes: 'Reading notes...',
      list_calendar_events: 'Checking calendar...',
      create_calendar_event: 'Adding calendar event...',
      update_calendar_event: 'Updating calendar...',
      delete_calendar_event: 'Removing calendar event...',
      get_daily_news: 'Fetching daily headlines...',
      search_web: 'Searching live web...'
    };
    return labels[name] || 'Working...';
  }

  private async executeTool(
    name: string,
    args: Record<string, any>,
    effects: AgentSideEffects,
    actions: string[]
  ): Promise<string> {
    try {
      switch (name) {
        case 'remember_detail': {
          const item = await this.deps.memoryStore.remember(
            String(args.key || ''),
            String(args.value || ''),
            (args.category as MemoryCategory) || 'FACT'
          );
          effects.memoryChanged = true;
          actions.push(`Remembered: ${item.key}`);
          return JSON.stringify({ success: true, memory: item });
        }
        case 'recall_details': {
          const matches = this.deps.memoryStore.searchMemories(String(args.query || ''), 10);
          return JSON.stringify({ success: true, count: matches.length, memories: matches });
        }
        case 'forget_detail': {
          const deleted = this.deps.memoryStore.deleteMemory(String(args.keyOrId || ''));
          if (deleted) {
            effects.memoryChanged = true;
            actions.push('Removed memory');
          }
          return JSON.stringify({ success: deleted });
        }
        case 'save_note': {
          const note = this.deps.memoryStore.saveNote({
            id: args.id ? String(args.id) : undefined,
            title: String(args.title || 'Note'),
            content: String(args.content || ''),
            tags: Array.isArray(args.tags) ? args.tags : undefined,
            pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined
          });
          effects.notesChanged = true;
          if (!effects.relevantNoteIds.includes(note.id)) effects.relevantNoteIds.push(note.id);
          actions.push(`Saved note: ${note.title}`);
          return JSON.stringify({ success: true, note });
        }
        case 'search_notes': {
          const notes = this.deps.memoryStore.searchNotes(String(args.query || ''), 12);
          for (const n of notes.slice(0, 2)) {
            if (!effects.relevantNoteIds.includes(n.id)) effects.relevantNoteIds.push(n.id);
          }
          return JSON.stringify({ success: true, count: notes.length, notes });
        }
        case 'delete_note': {
          const ok = this.deps.memoryStore.deleteNote(String(args.id || ''));
          if (ok) {
            effects.notesChanged = true;
            actions.push('Deleted note');
          }
          return JSON.stringify({ success: ok });
        }
        case 'list_calendar_events': {
          const cal = await this.deps.calendarService.listEvents({
            timeMin: args.timeMin,
            timeMax: args.timeMax,
            limit: args.limit
          });
          return JSON.stringify(cal);
        }
        case 'create_calendar_event': {
          const res = await this.deps.calendarService.createEvent({
            summary: String(args.summary || ''),
            startIso: args.startIso,
            endIso: args.endIso,
            startDate: args.startDate,
            endDate: args.endDate,
            location: args.location,
            description: args.description
          });
          if (res.success) {
            effects.calendarChanged = true;
            actions.push(`Calendar: ${res.event?.summary}`);
          }
          return JSON.stringify(res);
        }
        case 'update_calendar_event': {
          const res = await this.deps.calendarService.updateEvent({
            eventId: String(args.eventId || ''),
            summary: args.summary,
            startIso: args.startIso,
            endIso: args.endIso,
            location: args.location,
            description: args.description
          });
          if (res.success) {
            effects.calendarChanged = true;
            actions.push(`Updated event: ${res.event?.summary || args.eventId}`);
          }
          return JSON.stringify(res);
        }
        case 'delete_calendar_event': {
          const res = await this.deps.calendarService.deleteEvent(String(args.eventId || ''));
          if (res.success) {
            effects.calendarChanged = true;
            actions.push('Removed calendar event');
          }
          return JSON.stringify(res);
        }
        case 'get_daily_news': {
          const news = await this.deps.newsService.getDailyHeadlines(Boolean(args.refresh));
          return JSON.stringify(news);
        }
        case 'search_web': {
          const searchRes = await this.deps.newsService.searchWeb(String(args.query || ''), 6);
          actions.push(`Searched web: ${searchRes.query}`);
          return JSON.stringify(searchRes);
        }
        default:
          return JSON.stringify({ success: false, error: `Unknown tool: ${name}` });
      }
    } catch (err: any) {
      return JSON.stringify({ success: false, error: err?.message || 'Tool execution error' });
    }
  }

  public async handleMessage(
    userMessage: string,
    source: 'web' | 'telegram' = 'web',
    attachments: ChatAttachment[] = [],
    callbacks?: StreamEventCallbacks,
    signal?: AbortSignal
  ): Promise<AgentReply> {
    const clean = (userMessage || '').trim() || (attachments.length > 0 ? 'Please read these attached files and extract the important details into my calendar, notes, and memory.' : '');
    if (!clean) {
      return {
        reply: 'Please type a message or attach a PDF/photo first.',
        model: 'system',
        actions: [],
        sideEffects: {
          calendarChanged: false,
          notesChanged: false,
          memoryChanged: false,
          relevantNoteIds: []
        }
      };
    }

    const recentHistory = this.deps.chatStore.list(12).map(t => ({
      role: t.role,
      content: t.content
    }));

    const attachmentNames = attachments.map(a => a.name).filter(Boolean);
    this.deps.chatStore.append({
      role: 'user',
      content: clean,
      source,
      attachmentNames: attachmentNames.length > 0 ? attachmentNames : undefined
    });

    const systemPrompt = await this.buildSystemPrompt(clean);
    const messages: ModelMessage[] = [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      {
        role: 'user',
        content: clean,
        attachments: attachments.length > 0 ? attachments : undefined
      }
    ];

    const effects: AgentSideEffects = {
      calendarChanged: false,
      notesChanged: false,
      memoryChanged: false,
      relevantNoteIds: []
    };

    const chatMatchedNotes = this.deps.memoryStore.searchNotes(clean, 2);
    for (const mn of chatMatchedNotes) {
      if (!effects.relevantNoteIds.includes(mn.id)) effects.relevantNoteIds.push(mn.id);
    }

    const actions: string[] = [];
    let finalReply = '';
    let modelName = 'offline-fallback';

    if (attachments.length > 0) {
      callbacks?.onStatus?.('Reading uploaded file...');
    }

    for (let step = 0; step < 8; step++) {
      let stepText = '';
      const stepToolCalls: any[] = [];

      if (typeof this.deps.llm.generateStream === 'function' && callbacks?.onDelta) {
        for await (const chunk of this.deps.llm.generateStream(messages, TOOL_DECLARATIONS, signal)) {
          modelName = chunk.modelName || modelName;
          if (chunk.text) {
            stepText += chunk.text;
            callbacks.onDelta(chunk.text);
          }
          if (chunk.toolCalls?.length) {
            stepToolCalls.push(...chunk.toolCalls);
          }
        }
      } else {
        const res = await this.deps.llm.generate(messages, TOOL_DECLARATIONS, signal);
        modelName = res.modelName;
        stepText = res.content || '';
        if (res.toolCalls?.length) stepToolCalls.push(...res.toolCalls);
        if (stepText && stepToolCalls.length === 0) callbacks?.onDelta?.(stepText);
      }

      if (stepToolCalls.length === 0) {
        finalReply = stepText.trim();
        break;
      }

      messages.push({
        role: 'assistant',
        content: stepText,
        toolCalls: stepToolCalls
      });

      for (const tc of stepToolCalls) {
        callbacks?.onStatus?.(this.describeToolStatus(tc.name));
        const output = await this.executeTool(tc.name, tc.args || {}, effects, actions);
        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: output
        });
      }
    }

    if (!finalReply) {
      finalReply = actions.length > 0 ? `Done: ${actions.join(', ')}.` : 'Done.';
    }

    this.deps.chatStore.append({
      role: 'assistant',
      content: finalReply,
      source,
      actions: actions.length > 0 ? actions : undefined,
      model: modelName
    });

    if (
      effects.calendarChanged ||
      effects.notesChanged ||
      effects.memoryChanged ||
      effects.relevantNoteIds.length > 0 ||
      source === 'telegram'
    ) {
      this.deps.onSync?.(effects);
    }

    return {
      reply: finalReply,
      model: modelName,
      actions,
      sideEffects: effects
    };
  }
}
