export interface FunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface ToolCall {
  id?: string;
  name: string;
  args: Record<string, any>;
  thoughtSignature?: string;
}

export interface ChatAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string;
  attachments?: ChatAttachment[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ModelResponse {
  content: string;
  toolCalls?: ToolCall[];
  modelName: string;
}

export interface LlmStreamChunk {
  text?: string;
  toolCalls?: ToolCall[];
  modelName: string;
}

export interface LlmConfig {
  geminiApiKey?: string;
  fetchFn?: typeof fetch;
}

export const ALLOWED_ATTACHMENT_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif'
]);

// Ultra-fast ~700ms Flash Lite primary; standard Flash fallback on transient errors
const GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

export class LlmClient {
  private geminiKey?: string;
  private fetchFn: typeof fetch;

  constructor(config: LlmConfig) {
    this.geminiKey = config.geminiApiKey;
    this.fetchFn = config.fetchFn || globalThis.fetch;
  }

  public isConfigured(): boolean {
    return Boolean(this.geminiKey);
  }

  public setApiKey(key?: string): void {
    this.geminiKey = key?.trim() || undefined;
  }

  private buildGeminiContents(messages: ModelMessage[]) {
    const contents: any[] = [];
    let systemInstruction: { parts: { text: string }[] } | undefined;

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemInstruction = { parts: [{ text: msg.content || '' }] };
      } else if (msg.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [{
            functionResponse: {
              name: msg.toolName || 'tool',
              response: { output: msg.content || '' }
            }
          }]
        });
      } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const parts: any[] = [];
        if (msg.content) parts.push({ text: msg.content });
        for (const tc of msg.toolCalls) {
          const p: any = { functionCall: { name: tc.name, args: tc.args || {} } };
          if (tc.thoughtSignature) p.thoughtSignature = tc.thoughtSignature;
          parts.push(p);
        }
        contents.push({ role: 'model', parts });
      } else {
        const geminiRole = msg.role === 'assistant' ? 'model' : 'user';
        const parts: any[] = [];
        if (msg.content) parts.push({ text: msg.content });
        if (Array.isArray(msg.attachments)) {
          for (const att of msg.attachments) {
            const mime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
            if (ALLOWED_ATTACHMENT_MIMES.has(att.mimeType) && att.dataBase64) {
              parts.push({
                inlineData: {
                  mimeType: mime,
                  data: att.dataBase64
                }
              });
            }
          }
        }
        if (parts.length === 0) parts.push({ text: '' });

        const last = contents[contents.length - 1];
        if (
          last &&
          last.role === geminiRole &&
          !msg.attachments?.length &&
          !last.parts.some((p: any) => p.functionCall || p.functionResponse || p.inlineData)
        ) {
          last.parts.push(...parts);
        } else {
          contents.push({ role: geminiRole, parts });
        }
      }
    }

    if (contents.length > 0 && contents[0].role !== 'user') {
      contents.unshift({ role: 'user', parts: [{ text: 'Hello' }] });
    }
    return { contents, systemInstruction };
  }

  private buildPayload(messages: ModelMessage[], tools: FunctionDeclaration[]) {
    const { contents, systemInstruction } = this.buildGeminiContents(messages);
    const payload: Record<string, any> = {
      system_instruction: systemInstruction,
      contents,
      generationConfig: {
        temperature: 0.6,
        maxOutputTokens: 2048
      }
    };
    if (tools.length > 0) {
      payload.tools = [{ functionDeclarations: tools }];
    }
    return payload;
  }

  private async callGeminiModel(
    model: string,
    messages: ModelMessage[],
    tools: FunctionDeclaration[],
    signal?: AbortSignal
  ): Promise<ModelResponse> {
    if (!this.geminiKey) throw new Error('GEMINI_API_KEY is not configured.');
    const payload = this.buildPayload(messages, tools);

    const timeoutSignal = AbortSignal.timeout(35000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const res = await this.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.geminiKey
        },
        body: JSON.stringify(payload),
        signal: combinedSignal
      }
    );

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini (${model}) error ${res.status}: ${txt.slice(0, 260)}`);
    }

    const data: any = await res.json();
    const parts = data.candidates?.[0]?.content?.parts || [];
    let text = '';
    const toolCalls: ToolCall[] = [];
    for (const part of parts) {
      if (part.text) text += part.text;
      if (part.functionCall) {
        toolCalls.push({
          name: part.functionCall.name,
          args: part.functionCall.args || {},
          thoughtSignature: part.thoughtSignature || part.thought_signature
        });
      }
    }
    return {
      content: text,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      modelName: model
    };
  }

  public async *generateStream(
    messages: ModelMessage[],
    tools: FunctionDeclaration[] = [],
    signal?: AbortSignal
  ): AsyncIterable<LlmStreamChunk> {
    if (!this.geminiKey) {
      const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content || '';
      yield {
        text: `Add GEMINI_API_KEY in .env to run Gemini reasoning for: "${lastUser}".`,
        modelName: 'offline-fallback'
      };
      return;
    }

    const model = GEMINI_MODELS[0];
    const payload = this.buildPayload(messages, tools);
    const timeoutSignal = AbortSignal.timeout(35000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const res = await this.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.geminiKey
        },
        body: JSON.stringify(payload),
        signal: combinedSignal
      }
    );

    if (!res.ok || !res.body) {
      const fallback = await this.generate(messages, tools, signal);
      yield { text: fallback.content, toolCalls: fallback.toolCalls, modelName: fallback.modelName };
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const jsonText = line.slice(5).trim();
        if (!jsonText || jsonText === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonText);
          const parts = parsed.candidates?.[0]?.content?.parts || [];
          let chunkText = '';
          const chunkTools: ToolCall[] = [];
          for (const part of parts) {
            if (part.text) chunkText += part.text;
            if (part.functionCall) {
              chunkTools.push({
                name: part.functionCall.name,
                args: part.functionCall.args || {},
                thoughtSignature: part.thoughtSignature || part.thought_signature
              });
            }
          }
          if (chunkText || chunkTools.length > 0) {
            yield {
              text: chunkText || undefined,
              toolCalls: chunkTools.length > 0 ? chunkTools : undefined,
              modelName: model
            };
          }
        } catch {}
      }
    }
  }

  public async generate(
    messages: ModelMessage[],
    tools: FunctionDeclaration[] = [],
    signal?: AbortSignal
  ): Promise<ModelResponse> {
    if (!this.geminiKey) {
      const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content || '';
      return {
        content: `Add GEMINI_API_KEY in .env to run Gemini reasoning and PDF/photo analysis for: "${lastUser}".`,
        modelName: 'offline-fallback'
      };
    }

    let lastErr: any;
    for (const model of GEMINI_MODELS) {
      try {
        return await this.callGeminiModel(model, messages, tools, signal);
      } catch (err: any) {
        if (err?.name === 'AbortError' && signal?.aborted) throw err;
        lastErr = err;
      }
    }
    throw lastErr || new Error('Gemini request failed.');
  }
}
