export type DispatchConfig = {
  radiusKm: number;
  offerTimeoutSeconds: number;
  retryDelayMs: number;
  workerConcurrency: number;
  outboxPollIntervalMs: number;
  recoveryIntervalMs: number;
};

export type AssignmentResponse = {
  assignment_id: string;
  order_id: string;
  rider_id: string;
};
