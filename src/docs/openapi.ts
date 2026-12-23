export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '0.1.0',
    description: 'Authentication and evaluation actor APIs.',
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Actor: {
        type: 'object',
        required: ['id', 'token'],
        additionalProperties: false,
        properties: { id: { type: 'string', format: 'uuid' }, token: { type: 'string' } },
      },
      RiderActor: {
        type: 'object',
        required: ['id', 'token', 'capacity'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', format: 'uuid' },
          token: { type: 'string' },
          capacity: { type: 'integer' },
        },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} },
          },
        },
      },
    },
  },
  paths: {
    '/api/auth/register': {
      post: {
        summary: 'Register a customer',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                additionalProperties: false,
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 12 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Customer created' },
          '400': { description: 'Invalid input' },
          '409': { description: 'Email exists' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Exchange credentials for a JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                additionalProperties: false,
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Token and public user details' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        summary: 'Return the authenticated actor ID and role',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Authenticated actor' },
          '401': { description: 'Missing or invalid bearer token' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Create evaluation actors; available only when EVAL_MODE=true',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['riders', 'restaurants', 'customers', 'near', 'rider_capacity'],
                additionalProperties: false,
                properties: {
                  riders: { type: 'integer', minimum: 0, maximum: 1000 },
                  restaurants: { type: 'integer', minimum: 0, maximum: 1000 },
                  customers: { type: 'integer', minimum: 0, maximum: 1000 },
                  near: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    additionalProperties: false,
                    properties: {
                      lat: { type: 'number', minimum: -90, maximum: 90 },
                      lng: { type: 'number', minimum: -180, maximum: 180 },
                    },
                  },
                  rider_capacity: { type: 'integer', minimum: 1, maximum: 100 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Created evaluation actors',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['riders', 'restaurants', 'customers'],
                  additionalProperties: false,
                  properties: {
                    riders: { type: 'array', items: { $ref: '#/components/schemas/RiderActor' } },
                    restaurants: { type: 'array', items: { $ref: '#/components/schemas/Actor' } },
                    customers: { type: 'array', items: { $ref: '#/components/schemas/Actor' } },
                  },
                },
              },
            },
          },
          '400': { description: 'Invalid input' },
          '404': { description: 'Evaluation mode disabled' },
        },
      },
    },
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
