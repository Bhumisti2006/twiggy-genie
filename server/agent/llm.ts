import { GoogleGenAI, Type, type FunctionDeclaration, type Content, type Part } from '@google/genai';
import { CONFIG } from '../config.js';

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  tool_call_id?: string;
  tool_name?: string;
  raw_parts?: Part[];
}

export interface LlmResponse {
  text: string;
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  rawParts?: Part[];
  inputTokens: number;
  outputTokens: number;
  provider: string;
  model: string;
  estimatedCostUsd: number;
}

export interface ActiveProviderInfo {
  provider: 'gemini' | 'groq' | 'openrouter' | 'openai' | 'none';
  model: string;
}

export function getActiveProvider(): ActiveProviderInfo {
  if (CONFIG.llm.geminiApiKey) {
    return { provider: 'gemini', model: CONFIG.llm.geminiModel };
  }
  if (CONFIG.llm.groqApiKey) {
    return { provider: 'groq', model: CONFIG.llm.groqModel };
  }
  if (CONFIG.llm.openrouterApiKey) {
    return { provider: 'openrouter', model: CONFIG.llm.openrouterModel };
  }
  if (CONFIG.llm.openaiApiKey) {
    return { provider: 'openai', model: CONFIG.llm.openaiModel };
  }
  return { provider: 'none', model: 'unconfigured' };
}

function estimateCostUsd(provider: string, model: string, inputTokens: number, outputTokens: number): number {
  // Approximate per-1M token pricing in USD (2025/2026 standard rates)
  let inRate = 0.15;
  let outRate = 0.6;
  if (provider === 'gemini' || model.includes('gemini-2.5-flash')) {
    inRate = 0.15;
    outRate = 0.6;
  } else if (provider === 'groq') {
    inRate = 0.59;
    outRate = 0.79;
  } else if (model.includes('gpt-4o-mini')) {
    inRate = 0.15;
    outRate = 0.6;
  }
  return Number(((inputTokens * inRate + outputTokens * outRate) / 1_000_000).toFixed(6));
}

function jsonSchemaToGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const typeMap: Record<string, Type> = {
    object: Type.OBJECT,
    string: Type.STRING,
    number: Type.NUMBER,
    integer: Type.INTEGER,
    boolean: Type.BOOLEAN,
    array: Type.ARRAY,
  };

  const rawType = typeof schema.type === 'string' ? schema.type : 'object';
  const out: Record<string, unknown> = {
    type: typeMap[rawType] || Type.STRING,
  };

  if (typeof schema.description === 'string') {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum)) {
    out.enum = schema.enum;
  }
  if (rawType === 'object' && schema.properties && typeof schema.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) {
      props[k] = jsonSchemaToGeminiSchema(v);
    }
    out.properties = props;
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      out.required = schema.required;
    }
  }
  if (rawType === 'array' && schema.items && typeof schema.items === 'object') {
    out.items = jsonSchemaToGeminiSchema(schema.items as Record<string, unknown>);
  }
  return out;
}

async function callGemini(
  systemPrompt: string,
  messages: AgentMessage[],
  tools: McpToolSchema[]
): Promise<LlmResponse> {
  const ai = new GoogleGenAI({ apiKey: CONFIG.llm.geminiApiKey });
  const model = CONFIG.llm.geminiModel;

  const functionDeclarations: FunctionDeclaration[] = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: jsonSchemaToGeminiSchema(t.inputSchema) as unknown as FunctionDeclaration['parameters'],
  }));

  const contents: Content[] = [];
  for (const msg of messages) {
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: msg.content }] });
    } else if (msg.role === 'assistant') {
      if (msg.raw_parts && msg.raw_parts.length > 0) {
        contents.push({ role: 'model', parts: msg.raw_parts });
      } else {
        const parts: Part[] = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            parts.push({ functionCall: { name: tc.name, args: tc.args } });
          }
        }
        if (parts.length > 0) {
          contents.push({ role: 'model', parts });
        }
      }
    } else if (msg.role === 'tool') {
      let parsedResp: Record<string, unknown>;
      try {
        const p = JSON.parse(msg.content);
        parsedResp = typeof p === 'object' && p !== null && !Array.isArray(p) ? p : { result: p };
      } catch {
        parsedResp = { result: msg.content };
      }
      // Merge consecutive tool responses into one user turn as required by Gemini API
      const last = contents[contents.length - 1];
      const part: Part = {
        functionResponse: {
          name: msg.tool_name || 'tool',
          response: parsedResp,
        },
      };
      if (last && last.role === 'user' && last.parts?.every((p) => 'functionResponse' in p)) {
        last.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }
  }

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: systemPrompt,
      temperature: 0.2,
      ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
    },
  });

  const candidateParts = response.candidates?.[0]?.content?.parts || [];
  const text = candidateParts
    .filter((p) => typeof p.text === 'string' && !(p as { thought?: boolean }).thought)
    .map((p) => p.text)
    .join('')
    .trim();

  const toolCalls = (response.functionCalls || []).map((fc, idx) => ({
    id: fc.id || `call_${Date.now()}_${idx}`,
    name: fc.name || '',
    args: (fc.args as Record<string, unknown>) || {},
  }));

  const inputTokens = response.usageMetadata?.promptTokenCount || 0;
  const outputTokens = response.usageMetadata?.candidatesTokenCount || 0;

  return {
    text,
    toolCalls,
    rawParts: candidateParts,
    inputTokens,
    outputTokens,
    provider: 'gemini',
    model,
    estimatedCostUsd: estimateCostUsd('gemini', model, inputTokens, outputTokens),
  };
}

async function callOpenAiCompatible(
  provider: 'groq' | 'openrouter' | 'openai',
  baseUrl: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  messages: AgentMessage[],
  tools: McpToolSchema[]
): Promise<LlmResponse> {
  const openAiMessages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];

  for (const msg of messages) {
    if (msg.role === 'user') {
      openAiMessages.push({ role: 'user', content: msg.content });
    } else if (msg.role === 'assistant') {
      const m: Record<string, unknown> = { role: 'assistant', content: msg.content || null };
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        m.tool_calls = msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args) },
        }));
      }
      openAiMessages.push(m);
    } else if (msg.role === 'tool') {
      openAiMessages.push({
        role: 'tool',
        tool_call_id: msg.tool_call_id || 'call_0',
        content: msg.content,
      });
    }
  }

  const openAiTools = tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: openAiMessages,
      ...(openAiTools.length > 0 ? { tools: openAiTools, tool_choice: 'auto' } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${provider} API error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const choice = data.choices?.[0]?.message;
  const text = choice?.content || '';
  const toolCalls = (choice?.tool_calls || []).map((tc) => {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(tc.function.arguments || '{}');
    } catch {
      args = {};
    }
    return { id: tc.id, name: tc.function.name, args };
  });

  const inputTokens = data.usage?.prompt_tokens || 0;
  const outputTokens = data.usage?.completion_tokens || 0;

  return {
    text,
    toolCalls,
    inputTokens,
    outputTokens,
    provider,
    model,
    estimatedCostUsd: estimateCostUsd(provider, model, inputTokens, outputTokens),
  };
}

async function withRateLimitRetry<T>(fn: () => Promise<T>, maxRetries = 4): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = /429|503|RESOURCE_EXHAUSTED|UNAVAILABLE|rate limit|quota|high demand|overloaded/i.test(msg);
      if (!isTransient || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const retryMatch = msg.match(/retry in\s+([\d.]+)s/i) || msg.match(/retryDelay":"(\d+)s"/i);
      const waitSec = retryMatch ? Math.min(Number(retryMatch[1]) + 2, 65) : Math.min(8 * attempt, 45);
      await new Promise((r) => setTimeout(r, waitSec * 1000));
    }
  }
}

export async function callLlmWithTools(
  systemPrompt: string,
  messages: AgentMessage[],
  tools: McpToolSchema[]
): Promise<LlmResponse> {
  const active = getActiveProvider();
  if (active.provider === 'gemini') {
    return withRateLimitRetry(() => callGemini(systemPrompt, messages, tools));
  }
  if (active.provider === 'groq') {
    return withRateLimitRetry(() =>
      callOpenAiCompatible(
        'groq',
        'https://api.groq.com/openai/v1',
        CONFIG.llm.groqApiKey,
        CONFIG.llm.groqModel,
        systemPrompt,
        messages,
        tools
      )
    );
  }
  if (active.provider === 'openrouter') {
    return withRateLimitRetry(() =>
      callOpenAiCompatible(
        'openrouter',
        'https://openrouter.ai/api/v1',
        CONFIG.llm.openrouterApiKey,
        CONFIG.llm.openrouterModel,
        systemPrompt,
        messages,
        tools
      )
    );
  }
  if (active.provider === 'openai') {
    return withRateLimitRetry(() =>
      callOpenAiCompatible(
        'openai',
        'https://api.openai.com/v1',
        CONFIG.llm.openaiApiKey,
        CONFIG.llm.openaiModel,
        systemPrompt,
        messages,
        tools
      )
    );
  }
  throw new Error(
    'No LLM API key configured. Set GEMINI_API_KEY (or GROQ_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY) in twiggy-genie/.env.'
  );
}
