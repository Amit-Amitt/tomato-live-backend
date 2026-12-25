import type { Principal } from '../auth/auth.service';
import { AppError } from '../../shared/errors';
import { toolArgumentsSchema } from './support.schema';
import { supportSystemPrompt } from './support.prompt';
import { supportToolDefinitions, SupportTools } from './support.tools';
import type { AiMessage, AiProvider, SupportAsk, ToolName } from './support.types';

export class SupportService {
  constructor(
    private readonly tools: SupportTools,
    private readonly provider: AiProvider,
    private readonly maxIterations: number,
  ) {}

  async ask(input: SupportAsk, actor: Principal) {
    // Authorize before sending either the question or order identifier to the provider.
    const status = (await this.tools.execute('get_order_status', input.order_id, actor)) as {
      status: string;
      payment_status: string;
      rider_assigned: boolean;
    };
    const wantsDelay = /\b(late|delay|slow|waiting|why)\b/i.test(input.question);
    const facts: Record<string, unknown> = { get_order_status: status };
    const messages: AiMessage[] = [
      { role: 'system', content: supportSystemPrompt },
      {
        role: 'user',
        content: JSON.stringify({ order_id: input.order_id, question: input.question }),
      },
    ];
    let fallbackReason: string | null = null;
    let completed = false;
    try {
      for (let iteration = 0; iteration < this.maxIterations; iteration++) {
        const response = await this.provider.complete(messages, supportToolDefinitions);
        if (!response.toolCalls.length) {
          // A tool-free response is not trusted as a factual source.
          completed = response.content !== null && Object.keys(facts).length > 1;
          if (!completed) fallbackReason = 'NO_VERIFIED_TOOL_CALLS';
          break;
        }
        if (
          response.toolCalls.length > 8 ||
          response.toolCalls.some(
            (call) => !call.id || call.id.length > 128 || call.arguments.length > 4096,
          )
        )
          throw new AppError(502, 'AI_TOOL_ERROR', 'Invalid AI tool arguments');
        messages.push({
          role: 'assistant',
          content: response.content,
          tool_calls: response.toolCalls,
        });
        for (const call of response.toolCalls) {
          if (!supportToolDefinitions.some((tool) => tool.name === call.name))
            throw new AppError(502, 'AI_TOOL_ERROR', 'Unknown AI tool');
          let args: { order_id: string };
          try {
            args = toolArgumentsSchema.parse(JSON.parse(call.arguments));
          } catch {
            throw new AppError(502, 'AI_TOOL_ERROR', 'Invalid AI tool arguments');
          }
          if (args.order_id !== input.order_id)
            throw new AppError(502, 'AI_TOOL_ERROR', 'AI tool order mismatch');
          const result = await this.tools.execute(call.name as ToolName, input.order_id, actor);
          facts[call.name] = result;
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
        if (iteration === this.maxIterations - 1) fallbackReason = 'TOOL_ITERATION_LIMIT';
      }
      if (!completed && !fallbackReason) fallbackReason = 'TOOL_ITERATION_LIMIT';
    } catch (error) {
      if (error instanceof AppError && error.code === 'AI_TOOL_ERROR')
        fallbackReason =
          error.message === 'AI tool order mismatch'
            ? 'CROSS_ORDER_TOOL_CALL'
            : 'INVALID_TOOL_CALL';
      else fallbackReason = 'AI_UNAVAILABLE';
    }
    // Current server reads are the final authority; model prose is never copied into this field.
    const current = (await this.tools.execute(
      'get_order_status',
      input.order_id,
      actor,
    )) as typeof status;
    let delay: unknown = null;
    if (wantsDelay)
      delay = await this.tools.execute('classify_delay_reason', input.order_id, actor);
    let eta: unknown = null;
    let location: unknown = null;
    if (/\b(where|location|rider)\b/i.test(input.question))
      location = await this.tools.execute('get_rider_location', input.order_id, actor);
    if (/\b(where|when|eta|arriv|deliver)\b/i.test(input.question))
      eta = await this.tools.execute('get_order_eta', input.order_id, actor);
    const etaFact = eta as { eta_seconds: number | null } | null;
    const locationFact = location as {
      availability: string;
      location: { lat: number; lng: number } | null;
    } | null;
    const delayFact = delay as { reason_code: string; inferred: boolean } | null;
    const parts = [
      `Order ${input.order_id} is ${current.status}.`,
      `Payment is ${current.payment_status}.`,
    ];
    if (!current.rider_assigned && current.status === 'READY')
      parts.push('A rider has not been assigned yet.');
    if (locationFact?.availability === 'FRESH' && locationFact.location)
      parts.push(
        `The rider's latest available location is ${locationFact.location.lat.toFixed(5)}, ${locationFact.location.lng.toFixed(5)}.`,
      );
    else if (locationFact && current.rider_assigned)
      parts.push('The rider location is currently unavailable.');
    if (etaFact)
      parts.push(
        etaFact.eta_seconds === null
          ? 'A delivery ETA is unavailable.'
          : `Estimated delivery is in about ${Math.ceil(etaFact.eta_seconds / 60)} minutes.`,
      );
    if (delayFact)
      parts.push(
        delayFact.reason_code === 'UNKNOWN'
          ? 'The available data does not establish a delay reason.'
          : delayFact.reason_code === 'NO_DELAY'
            ? 'The available data does not show a delay beyond the configured threshold.'
            : `${delayFact.inferred ? 'The likely delay category' : 'The observed delay category'} is ${delayFact.reason_code.toLowerCase().replaceAll('_', ' ')}.`,
      );
    return {
      order_id: input.order_id,
      status: current.status,
      answer: parts.join(' '),
      mode: completed ? 'tool_grounded' : 'fallback',
      fallback_reason: completed ? null : fallbackReason,
      delay,
      eta,
      location,
    };
  }
}
