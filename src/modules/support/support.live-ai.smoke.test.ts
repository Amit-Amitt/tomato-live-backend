import { randomUUID } from 'node:crypto';
import { OpenAiProvider } from './ai.provider';
import { supportToolDefinitions } from './support.tools';

const enabled = process.env.LIVE_AI_SMOKE_TEST === 'true' && Boolean(process.env.OPENAI_API_KEY);
(enabled ? describe : describe.skip)('optional live OpenAI tool-calling smoke test', () => {
  it('receives a real model-selected function call', async () => {
    const id = randomUUID();
    const provider = new OpenAiProvider({
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
      timeoutMs: 15000,
      maxOutputTokens: 150,
    });
    const result = await provider.complete(
      [
        {
          role: 'system',
          content:
            'Call get_order_status for the supplied order_id. Do not answer before using the tool.',
        },
        { role: 'user', content: JSON.stringify({ order_id: id, question: 'Where is my order?' }) },
      ],
      supportToolDefinitions,
    );
    expect(result.toolCalls).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'get_order_status' })]),
    );
  }, 20000);
});
