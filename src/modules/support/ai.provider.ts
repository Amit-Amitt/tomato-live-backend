import OpenAI from 'openai';
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import type { AiMessage, AiProvider, ToolDefinition } from './support.types';

export type AiConfig = {
  apiKey?: string;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
};

export class OpenAiProvider implements AiProvider {
  private readonly client: OpenAI | null;
  constructor(private readonly config: AiConfig) {
    this.client = config.apiKey
      ? new OpenAI({ apiKey: config.apiKey, timeout: config.timeoutMs, maxRetries: 0 })
      : null;
  }

  async complete(messages: AiMessage[], tools: ToolDefinition[]) {
    if (!this.client) throw new Error('AI_NOT_CONFIGURED');
    const sdkMessages = messages.map((message): ChatCompletionMessageParam => {
      if (message.role === 'tool') return message;
      if (message.role === 'assistant')
        return {
          role: 'assistant',
          content: message.content,
          ...(message.tool_calls?.length
            ? {
                tool_calls: message.tool_calls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        };
      return message;
    });
    const sdkTools: ChatCompletionTool[] = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: true,
      },
    }));
    const result = await this.client.chat.completions.create(
      {
        model: this.config.model,
        messages: sdkMessages,
        tools: sdkTools,
        tool_choice: 'auto',
        max_completion_tokens: this.config.maxOutputTokens,
      },
      { timeout: this.config.timeoutMs },
    );
    const message = result.choices[0]?.message;
    if (!message) throw new Error('AI_EMPTY_RESPONSE');
    return {
      content: message.content,
      toolCalls: (message.tool_calls ?? [])
        .filter((call) => call.type === 'function')
        .map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
    };
  }
}
