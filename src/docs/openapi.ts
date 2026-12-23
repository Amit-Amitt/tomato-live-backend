export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '0.1.0',
    description: 'Phase 1 foundation. Business routes will be documented when implemented.',
  },
  paths: {
    '/health': {
      get: {
        summary: 'Check PostgreSQL and Redis readiness',
        responses: {
          '200': { description: 'Both dependencies are available' },
          '503': { description: 'One or more dependencies are unavailable' },
        },
      },
    },
  },
};
