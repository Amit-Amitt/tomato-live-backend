import { readFile } from 'node:fs/promises';

type Rider = { id: string; token: string };
type Options = {
  baseUrl: string;
  riders: number;
  durationSeconds: number;
  lat: number;
  lng: number;
  existing?: string;
  pauseIndices: Set<number>;
  pauseAfterSeconds: number;
  pauseSeconds: number;
  concurrency: number;
};

function options(): Options {
  const args = process.argv.slice(2);
  const get = (name: string, fallback: string) => {
    const index = args.indexOf(`--${name}`);
    return index < 0 ? fallback : (args[index + 1] ?? fallback);
  };
  const number = (name: string, fallback: number) => {
    const parsed = Number(get(name, String(fallback)));
    if (!Number.isFinite(parsed)) throw new Error(`Invalid --${name}`);
    return parsed;
  };
  const pauseIndices = new Set(get('pause-indices', '').split(',').filter(Boolean).map(Number));
  const result = {
    baseUrl: get('base-url', 'http://localhost:3000').replace(/\/$/, ''),
    riders: number('riders', 100),
    durationSeconds: number('duration-seconds', 60),
    lat: number('lat', 22.3039),
    lng: number('lng', 70.8022),
    existing: get('existing', '') || undefined,
    pauseIndices,
    pauseAfterSeconds: number('pause-after-seconds', 15),
    pauseSeconds: number('pause-seconds', 65),
    concurrency: number('concurrency', 20),
  };
  if (
    !Number.isInteger(result.riders) ||
    result.riders < 1 ||
    result.riders > 1000 ||
    !Number.isInteger(result.concurrency) ||
    result.concurrency < 1 ||
    result.durationSeconds < 0 ||
    result.pauseSeconds < 0
  )
    throw new Error('Invalid simulator configuration');
  return result;
}

async function main() {
  const config = options();
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  let riders: Rider[];
  if (config.existing) {
    const input: unknown = JSON.parse(await readFile(config.existing, 'utf8'));
    if (
      !Array.isArray(input) ||
      !input.every((r) => r && typeof r.id === 'string' && typeof r.token === 'string')
    )
      throw new Error('--existing must name a JSON array of {id, token}');
    riders = input;
  } else {
    const response = await fetch(`${config.baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        riders: config.riders,
        restaurants: 0,
        customers: 0,
        near: { lat: config.lat, lng: config.lng },
        rider_capacity: 2,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Evaluation actor creation failed: HTTP ${response.status}`);
    const result = (await response.json()) as { riders: Rider[] };
    riders = result.riders;
  }
  const positions = riders.map(() => ({
    lat: config.lat + (Math.random() - 0.5) * 0.01,
    lng: config.lng + (Math.random() - 0.5) * 0.01,
  }));
  const latencies: number[] = [];
  let successes = 0;
  let failures = 0;
  const started = Date.now();
  let nextTick = started;
  while (!controller.signal.aborted && Date.now() - started < config.durationSeconds * 1000) {
    const elapsed = (Date.now() - started) / 1000;
    let cursor = 0;
    const worker = async () => {
      while (cursor < riders.length && !controller.signal.aborted) {
        const index = cursor++;
        if (
          config.pauseIndices.has(index) &&
          elapsed >= config.pauseAfterSeconds &&
          elapsed < config.pauseAfterSeconds + config.pauseSeconds
        )
          continue;
        const rider = riders[index];
        const position = positions[index];
        if (!rider || !position) continue;
        position.lat = Math.max(
          -85.05112878,
          Math.min(85.05112878, position.lat + (Math.random() - 0.5) * 0.0002),
        );
        position.lng = Math.max(-180, Math.min(180, position.lng + (Math.random() - 0.5) * 0.0002));
        const before = performance.now();
        try {
          const response = await fetch(`${config.baseUrl}/api/riders/${rider.id}/location`, {
            method: 'POST',
            headers: { authorization: `Bearer ${rider.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(position),
            signal: controller.signal,
          });
          latencies.push(performance.now() - before);
          if (response.ok) successes++;
          else failures++;
        } catch {
          if (!controller.signal.aborted) failures++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(config.concurrency, riders.length) }, worker));
    nextTick += 5000;
    const delay = Math.max(0, nextTick - Date.now());
    if (delay)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        controller.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
  }
  latencies.sort((a, b) => a - b);
  const average = latencies.length
    ? latencies.reduce((sum, n) => sum + n, 0) / latencies.length
    : 0;
  const p95 = latencies.length ? latencies[Math.ceil(latencies.length * 0.95) - 1] : 0;
  console.log(
    JSON.stringify({
      riders: riders.length,
      successes,
      failures,
      averageLatencyMs: Number(average.toFixed(1)),
      p95LatencyMs: Number((p95 ?? 0).toFixed(1)),
      interrupted: controller.signal.aborted,
    }),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Simulator failed');
  process.exitCode = 1;
});
