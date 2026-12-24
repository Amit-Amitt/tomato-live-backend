/** Print an authorized SSE order stream. Set TRACKING_JWT in the environment. */
function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

async function main(): Promise<void> {
  const orderId = option('--order-id');
  const baseUrl = option('--base-url') ?? 'http://localhost:3000';
  const token = process.env.TRACKING_JWT;
  if (!orderId || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(orderId) || !token)
    throw new Error('Provide --order-id UUID and TRACKING_JWT in the environment');
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const url = new URL(`/api/orders/${orderId}/track`, baseUrl);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  if (!response.ok || !response.body)
    throw new Error(`Tracking request failed with HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(':')) continue;
        const event = frame.match(/^event: (.+)$/m)?.[1] ?? 'message';
        const data = frame.match(/^data: (.+)$/m)?.[1] ?? '{}';
        try {
          const value = JSON.parse(data) as Record<string, unknown>;
          console.log(
            JSON.stringify({
              event,
              order_id: value.order_id,
              status: value.status,
              lat: value.lat ?? (value.rider_location as { lat?: number } | null)?.lat,
              lng: value.lng ?? (value.rider_location as { lng?: number } | null)?.lng,
              eta_seconds: value.eta_seconds,
              estimated_arrival_at: value.estimated_arrival_at,
            }),
          );
        } catch {
          console.log(JSON.stringify({ event, data }));
        }
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    reader.releaseLock();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Tracking failed');
  process.exitCode = 1;
});
