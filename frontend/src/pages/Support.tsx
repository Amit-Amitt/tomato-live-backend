import { useState } from 'react';
import { Bot, Send, ShieldCheck, UserRound } from 'lucide-react';
import { api, type SupportAnswer } from '../lib/api';
import { useSession } from '../lib/session';
import { Badge, Button, Card, Empty, ErrorNote, Input, SectionHeading } from '../components/ui';
import { shortId } from './shared';

type Message = { from: 'user'; text: string } | { from: 'assistant'; result: SupportAnswer };
export function Support() {
  const { actor, orderIds } = useSession();
  const [orderId, setOrderId] = useState('');
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ask = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!actor || !orderId || !question.trim()) return;
    const text = question.trim();
    setMessages((current) => [...current, { from: 'user', text }]);
    setQuestion('');
    setBusy(true);
    setError('');
    try {
      const result = await api<SupportAnswer>('/api/support/ask', {
        actor,
        method: 'POST',
        body: { order_id: orderId, question: text },
      });
      setMessages((current) => [...current, { from: 'assistant', result }]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Support unavailable');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SectionHeading
        eyebrow="AI assistance"
        title="Grounded order support"
        detail="Answers are assembled from authorized, current backend facts. Provider failures display a deterministic fallback."
      />
      <Card className="mx-auto flex max-w-4xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-5">
          <div className="flex items-center gap-3">
            <span className="rounded-xl bg-red-50 p-2.5 text-red-600">
              <Bot size={20} />
            </span>
            <div>
              <h3 className="font-bold">Order assistant</h3>
              <p className="text-xs text-slate-500">Ask where an order is or why it is late.</p>
            </div>
          </div>
          <Badge tone="green">
            <ShieldCheck size={13} className="mr-1" />
            Order scoped
          </Badge>
        </div>
        <div className="border-b border-slate-100 px-6 py-4">
          <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-500">
            Authorized order ID
          </label>
          <Input
            value={orderId}
            onChange={(event) => {
              setOrderId(event.target.value);
              setMessages([]);
            }}
            placeholder="Paste order UUID"
          />
          {orderIds.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {orderIds.slice(0, 5).map((id) => (
                <button
                  key={id}
                  onClick={() => {
                    setOrderId(id);
                    setMessages([]);
                  }}
                  className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs text-slate-600"
                >
                  {shortId(id)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="min-h-[330px] space-y-4 bg-[#fafbfc] p-6">
          {messages.length === 0 && (
            <Empty
              title="Start with an order question"
              detail="The backend checks your ownership before any AI tool reads order data."
            />
          )}
          {messages.map((message, index) => (
            <div
              key={index}
              className={`flex gap-3 ${message.from === 'user' ? 'justify-end' : ''}`}
            >
              {message.from === 'assistant' && (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600">
                  <Bot size={16} />
                </span>
              )}
              <div
                className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm ${message.from === 'user' ? 'bg-[#172431] text-white' : 'border border-slate-200 bg-white text-slate-700'}`}
              >
                {message.from === 'user' ? (
                  message.text
                ) : (
                  <>
                    <p>{message.result.answer}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Badge tone={message.result.mode === 'tool_grounded' ? 'green' : 'amber'}>
                        {message.result.mode === 'tool_grounded'
                          ? 'Verified tool response'
                          : 'Deterministic fallback'}
                      </Badge>
                      <Badge>{message.result.status}</Badge>
                      {message.result.fallback_reason && (
                        <span className="text-xs text-slate-400">
                          {message.result.fallback_reason}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
              {message.from === 'user' && (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                  <UserRound size={16} />
                </span>
              )}
            </div>
          ))}
          {busy && <p className="text-sm text-slate-500">Checking current order data…</p>}
          {error && <ErrorNote message={error} />}
        </div>
        <form onSubmit={ask} className="flex gap-3 border-t border-slate-100 p-5">
          <Input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Where is my order?"
            minLength={3}
            maxLength={1000}
            disabled={!actor || !orderId || busy}
          />
          <Button disabled={!actor || !orderId || busy || question.trim().length < 3}>
            <Send size={16} />
            <span className="hidden sm:inline">Ask</span>
          </Button>
        </form>
      </Card>
    </>
  );
}
