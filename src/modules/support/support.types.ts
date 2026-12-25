import type { z } from 'zod';
import type { supportAskSchema } from './support.schema';

export type SupportAsk = z.infer<typeof supportAskSchema>;
export type ToolName =
  | 'get_order_status'
  | 'get_rider_location'
  | 'get_order_eta'
  | 'classify_delay_reason';
export type ToolCall = { id: string; name: string; arguments: string };
export type AiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type AiResponse = { content: string | null; toolCalls: ToolCall[] };
export type AiProvider = {
  complete(messages: AiMessage[], tools: ToolDefinition[]): Promise<AiResponse>;
};
export type ToolDefinition = {
  name: ToolName;
  description: string;
  parameters: {
    type: 'object';
    properties: { order_id: { type: 'string'; format: 'uuid' } };
    required: ['order_id'];
    additionalProperties: false;
  };
};
export type DelayReason =
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_ACCEPTANCE_DELAY'
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'NO_AVAILABLE_RIDER'
  | 'RIDER_ASSIGNMENT_DELAY'
  | 'RIDER_OFFLINE'
  | 'PICKUP_DELAY'
  | 'DELIVERY_DELAY'
  | 'NO_DELAY'
  | 'UNKNOWN';
export type DelayResult = {
  order_id: string;
  reason_code: DelayReason;
  evidence: string[];
  elapsed_seconds: number;
  threshold_seconds: number | null;
  inferred: boolean;
  classified_at: string;
};
export type DelayThresholds = {
  paymentSeconds: number;
  acceptanceSeconds: number;
  preparationSeconds: number;
  assignmentSeconds: number;
  pickupSeconds: number;
  deliverySeconds: number;
};
