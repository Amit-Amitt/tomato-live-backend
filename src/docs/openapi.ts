export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '0.1.0',
    description:
      'Authentication, evaluation actors, orders, signed payments, rider locations, dispatch, live tracking, and AI support. Monetary values are integer minor units. Rate-limited routes return 429 with Retry-After and the standard error envelope; auth and AI routes return 503 if rate-limit Redis is unavailable. Evaluation actors, payment webhooks, GPS updates, offer polling, and SSE tracking are exempt.',
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      SupportAsk: {
        type: 'object',
        required: ['order_id', 'question'],
        additionalProperties: false,
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          question: { type: 'string', minLength: 3, maxLength: 1000 },
        },
      },
      DelayClassification: {
        type: 'object',
        required: [
          'order_id',
          'reason_code',
          'evidence',
          'elapsed_seconds',
          'threshold_seconds',
          'inferred',
          'classified_at',
        ],
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          reason_code: {
            type: 'string',
            enum: [
              'PAYMENT_PENDING',
              'RESTAURANT_ACCEPTANCE_DELAY',
              'RESTAURANT_PREPARATION_DELAY',
              'NO_AVAILABLE_RIDER',
              'RIDER_ASSIGNMENT_DELAY',
              'RIDER_OFFLINE',
              'PICKUP_DELAY',
              'DELIVERY_DELAY',
              'NO_DELAY',
              'UNKNOWN',
            ],
          },
          evidence: { type: 'array', items: { type: 'string' } },
          elapsed_seconds: { type: 'integer', minimum: 0 },
          threshold_seconds: { type: 'integer', nullable: true },
          inferred: { type: 'boolean' },
          classified_at: { type: 'string', format: 'date-time' },
        },
      },
      SupportAnswer: {
        type: 'object',
        required: [
          'order_id',
          'status',
          'answer',
          'mode',
          'fallback_reason',
          'delay',
          'eta',
          'location',
        ],
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          answer: { type: 'string' },
          mode: { type: 'string', enum: ['tool_grounded', 'fallback'] },
          fallback_reason: { type: 'string', nullable: true },
          delay: { allOf: [{ $ref: '#/components/schemas/DelayClassification' }], nullable: true },
          eta: { type: 'object', nullable: true },
          location: { type: 'object', nullable: true },
        },
      },
      TrackingSnapshot: {
        type: 'object',
        required: [
          'order_id',
          'status',
          'payment_status',
          'restaurant',
          'delivery',
          'rider_id',
          'rider_location',
          'rider_online',
          'rider_last_seen',
          'eta_seconds',
          'estimated_arrival_at',
          'eta_calculated_at',
          'eta_is_estimate',
          'created_at',
          'updated_at',
          'status_updated_at',
          'assigned_at',
          'released_at',
        ],
        properties: {
          order_id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          restaurant: { $ref: '#/components/schemas/Coordinate' },
          delivery: { $ref: '#/components/schemas/Coordinate' },
          rider_id: { type: 'string', format: 'uuid', nullable: true },
          rider_location: { allOf: [{ $ref: '#/components/schemas/Coordinate' }], nullable: true },
          rider_online: { type: 'boolean', nullable: true },
          rider_last_seen: { type: 'string', format: 'date-time', nullable: true },
          eta_seconds: {
            type: 'integer',
            minimum: 0,
            nullable: true,
            description: 'Estimated seconds until delivery; null when unavailable',
          },
          estimated_arrival_at: { type: 'string', format: 'date-time', nullable: true },
          eta_calculated_at: { type: 'string', format: 'date-time' },
          eta_is_estimate: { type: 'boolean', enum: [true] },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          status_updated_at: { type: 'string', format: 'date-time', nullable: true },
          assigned_at: { type: 'string', format: 'date-time', nullable: true },
          released_at: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      Coordinate: {
        type: 'object',
        required: ['lat', 'lng'],
        additionalProperties: false,
        properties: { lat: { type: 'number' }, lng: { type: 'number' } },
      },
      PaymentWebhookEvent: {
        type: 'object',
        required: ['id', 'type', 'data'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', example: 'evt_123' },
          type: { type: 'string', enum: ['payment.succeeded'] },
          data: {
            type: 'object',
            required: ['order_id', 'amount'],
            additionalProperties: false,
            properties: {
              order_id: { type: 'string', format: 'uuid' },
              amount: {
                type: 'integer',
                minimum: 0,
                description: 'Integer minor units, equal to the stored order total',
              },
            },
          },
        },
      },
      CreateOrder: {
        type: 'object',
        required: ['restaurant_id', 'items', 'delivery_lat', 'delivery_lng'],
        additionalProperties: false,
        properties: {
          restaurant_id: { type: 'string', format: 'uuid' },
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: {
              type: 'object',
              required: ['name', 'quantity', 'unit_price'],
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                quantity: { type: 'integer', minimum: 1, maximum: 100 },
                unit_price: {
                  type: 'integer',
                  minimum: 0,
                  description: 'Price in integer minor units',
                },
              },
            },
          },
          delivery_lat: { type: 'number', minimum: -90, maximum: 90 },
          delivery_lng: { type: 'number', minimum: -180, maximum: 180 },
        },
      },
      Order: {
        type: 'object',
        required: [
          'id',
          'status',
          'total',
          'payment_status',
          'items',
          'restaurant',
          'assignment',
          'created_at',
          'updated_at',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          total: { type: 'integer', description: 'Server-calculated total in integer minor units' },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          items: { type: 'array', items: { type: 'object' } },
          restaurant: { type: 'object' },
          assignment: { type: 'object', nullable: true },
          delivery_lat: { type: 'number' },
          delivery_lng: { type: 'number' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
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
    '/api/support/ask': {
      post: {
        summary: 'Ask a verified order support question',
        security: [{ bearerAuth: [] }],
        description:
          'Customer owner, owning restaurant, assigned rider, or admin may ask. The model may call get_order_status, get_rider_location, get_order_eta, and classify_delay_reason with a required order_id. Every call is validated and bound to the authorized order. The server assembles the final factual answer from current reads; model prose is never authoritative. Missing key, rate limit, timeout, provider failure, invalid tool call, or iteration limit produces mode=fallback with a reason. ETA is approximate and may be unavailable.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SupportAsk' },
              example: {
                order_id: '4d580171-9eb1-4a82-9fed-1afad2ef6226',
                question: 'Where is my order?',
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Verified support answer',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/SupportAnswer' } },
            },
          },
          '400': {
            description: 'Invalid input',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '401': { description: 'Missing or invalid JWT' },
          '403': { description: 'Order access denied' },
          '404': { description: 'Order not found' },
          '429': { description: 'Actor AI limit exceeded; Retry-After header' },
          '503': { description: 'Rate-limit Redis unavailable' },
        },
      },
    },
    '/api/support/orders/{orderId}/delay': {
      get: {
        summary: 'Classify an order delay for operations',
        security: [{ bearerAuth: [] }],
        description:
          'Admin or owning restaurant only. Deterministic classification from order state, payment, offers, assignment, and rider heartbeat. An inferred cause is marked inferred=true; no traffic or food preparation fault is asserted. No classification rows are persisted.',
        parameters: [
          {
            name: 'orderId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Delay classification',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/DelayClassification' } },
            },
          },
          '400': { description: 'Invalid order ID' },
          '401': { description: 'Missing or invalid JWT' },
          '403': { description: 'Insufficient permissions' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Stream authorized order tracking with Server-Sent Events',
        security: [{ bearerAuth: [] }],
        description:
          'Send the Bearer JWT in the Authorization header. Customer owner, owning restaurant, assigned rider, or admin may subscribe. An order.snapshot arrives immediately; live changes are sent as order.status.updated, rider.assigned, rider.location.updated, rider.online.updated, eta.updated, order.delivered, and order.cancelled. Every data frame includes JSON and ends with a blank line. Heartbeats are SSE comments. Delivered and cancelled streams send a final snapshot and close. Redis Pub/Sub is ephemeral: reconnect for a fresh authoritative snapshot; historical event replay and durable event IDs are not provided. Use fetch or curl because native EventSource cannot set a Bearer header.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Open SSE stream. First event is order.snapshot.',
            content: {
              'text/event-stream': {
                schema: { type: 'string' },
                example:
                  'event: order.snapshot\ndata: {"order_id":"4d580171-9eb1-4a82-9fed-1afad2ef6226","status":"READY"}\n\n',
              },
            },
          },
          '400': { description: 'Invalid order ID' },
          '401': { description: 'Missing or invalid JWT' },
          '403': { description: 'Actor cannot read this order' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List valid pending offers for the authenticated rider',
        security: [{ bearerAuth: [] }],
        description:
          'RIDER JWT for the same rider ID. Only PENDING offers with database expiresAt in the future for READY orders are returned. The response uses the exact evaluator field names.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Current offers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['offers'],
                  additionalProperties: false,
                  properties: {
                    offers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['offer_id', 'order_id'],
                        additionalProperties: false,
                        properties: {
                          offer_id: { type: 'string', format: 'uuid' },
                          order_id: { type: 'string', format: 'uuid' },
                        },
                      },
                    },
                  },
                },
                example: {
                  offers: [
                    {
                      offer_id: '4d580171-9eb1-4a82-9fed-1afad2ef6226',
                      order_id: '7ed2f107-987e-46c6-af47-c39352f08c70',
                    },
                  ],
                },
              },
            },
          },
          '400': { description: 'Invalid rider ID' },
          '401': { description: 'Missing or invalid JWT' },
          '403': { description: 'Wrong role or rider ID' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept one unexpired offer atomically',
        security: [{ bearerAuth: [] }],
        description:
          'RIDER JWT for the same rider ID. No request body. Before expiresAt, an acceptance transfers one reserved capacity slot to an assigned slot in a PostgreSQL transaction. A repeated acceptance returns the same assignment. The order remains READY until the assigned rider explicitly marks PICKED_UP.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          {
            name: 'offerId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Assignment created or replayed',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['assignment_id', 'order_id', 'rider_id'],
                  additionalProperties: false,
                  properties: {
                    assignment_id: { type: 'string', format: 'uuid' },
                    order_id: { type: 'string', format: 'uuid' },
                    rider_id: { type: 'string', format: 'uuid' },
                  },
                },
              },
            },
          },
          '400': { description: 'Invalid rider or offer ID' },
          '401': { description: 'Missing or invalid JWT' },
          '403': { description: 'Wrong role, rider ID, or offer owner' },
          '404': { description: 'Offer does not exist' },
          '409': { description: 'Offer closed or expired, or order no longer READY' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Update the authenticated rider location and heartbeat',
        description:
          'RIDER JWT for the same rider ID. Send GPS updates every 5 seconds. Redis GEO stores the latest position; a heartbeat expires after RIDER_OFFLINE_SECONDS (default 60). The server records the timestamp. No PostgreSQL location history is written. Pub/Sub location events are ephemeral.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                additionalProperties: false,
                properties: {
                  lat: { type: 'number', minimum: -85.05112878, maximum: 85.05112878 },
                  lng: { type: 'number', minimum: -180, maximum: 180 },
                },
              },
              example: { lat: 22.3039, lng: 70.8022 },
            },
          },
        },
        responses: {
          '200': {
            description: 'Latest location stored',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['riderId', 'timestamp'],
                  additionalProperties: false,
                  properties: {
                    riderId: { type: 'string', format: 'uuid' },
                    timestamp: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          '400': {
            description: 'Invalid rider ID or coordinates',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '401': { description: 'Missing or invalid token' },
          '403': { description: 'Wrong role or rider ID' },
          '404': { description: 'Rider does not exist' },
          '503': { description: 'Redis location storage unavailable' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Receive a signed mock payment event',
        description:
          'Signature authentication only; no bearer token. X-Signature is t=<Unix seconds>,v1=<hex HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "<t>.<raw request bytes>")>. Timestamps within PAYMENT_WEBHOOK_TOLERANCE_SECONDS (default 300) are accepted. Valid duplicate event IDs and new IDs for an already-paid order receive the same acknowledgement without another payment update. Conflicting event ID reuse returns 409. Unsupported event types return 400. A valid event for a cancelled order is recorded unprocessed for reconciliation; it does not make the payment successful or change order status.',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            schema: { type: 'string', example: 't=1798020000,v1=<64 hexadecimal characters>' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PaymentWebhookEvent' },
              example: {
                id: 'evt_123',
                type: 'payment.succeeded',
                data: { order_id: '4d580171-9eb1-4a82-9fed-1afad2ef6226', amount: 500 },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Authenticated event acknowledged',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['received'],
                  additionalProperties: false,
                  properties: { received: { type: 'boolean', enum: [true] } },
                },
                example: { received: true },
              },
            },
          },
          '400': { description: 'Invalid JSON or event fields, including unsupported type' },
          '401': { description: 'Missing, invalid, or stale signature' },
          '404': { description: 'Order not found' },
          '409': { description: 'Amount mismatch, event ID conflict, or no pending payment' },
          '413': { description: 'Body exceeds 64 KiB' },
          '415': { description: 'JSON content type required' },
        },
      },
    },
    '/api/orders': {
      post: {
        summary: 'Create an order idempotently',
        security: [{ bearerAuth: [] }],
        description:
          'CUSTOMER only. Same customer, key, and normalized body replays the stored 201 response. A different body with the same key returns 409. A pending payment is created atomically.',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: {
              type: 'string',
              minLength: 1,
              maxLength: 128,
              pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$',
            },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateOrder' },
              example: {
                restaurant_id: '7ed2f107-987e-46c6-af47-c39352f08c70',
                items: [{ name: 'Meal', quantity: 2, unit_price: 125 }],
                delivery_lat: 22.3039,
                delivery_lng: 70.8022,
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Order created or replayed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Order' },
                example: {
                  id: '4d580171-9eb1-4a82-9fed-1afad2ef6226',
                  status: 'PLACED',
                  total: 250,
                  payment_status: 'PENDING',
                  items: [
                    {
                      id: '43f284b3-4ad5-47b2-8acc-79e841357e19',
                      name: 'Meal',
                      quantity: 2,
                      unit_price: 125,
                      line_total: 250,
                    },
                  ],
                  restaurant: {
                    id: '7ed2f107-987e-46c6-af47-c39352f08c70',
                    name: 'Kitchen',
                    lat: 22.3039,
                    lng: 70.8022,
                  },
                  assignment: null,
                  delivery_lat: 22.3039,
                  delivery_lng: 70.8022,
                  created_at: '2026-12-23T10:00:00.000Z',
                  updated_at: '2026-12-23T10:00:00.000Z',
                },
              },
            },
          },
          '400': { description: 'Invalid body or Idempotency-Key' },
          '401': { description: 'Missing or invalid token' },
          '403': { description: 'Customer role required' },
          '404': { description: 'Restaurant not found' },
          '409': { description: 'Idempotency conflict' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        summary: 'Read an authorized order',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Order detail',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
          },
          '401': { description: 'Missing or invalid token' },
          '403': { description: 'Not the customer, owning restaurant, assigned rider, or admin' },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Apply an authorized order state transition',
        security: [{ bearerAuth: [] }],
        description:
          'PLACED → ACCEPTED (owning restaurant, verified successful payment) → READY (owning restaurant) → PICKED_UP → DELIVERED (assigned rider). Customer may cancel PLACED or ACCEPTED; owning restaurant or admin may cancel before PICKED_UP. Identical authorized retries return current state without a new history or outbox event.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                additionalProperties: false,
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                },
              },
              example: { status: 'READY' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Updated or replayed order',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
          },
          '400': { description: 'Invalid path or body' },
          '401': { description: 'Missing or invalid token' },
          '403': { description: 'Role or ownership denied' },
          '404': { description: 'Order not found' },
          '409': { description: 'Illegal transition or successful payment required' },
        },
      },
    },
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
          '429': { description: 'IP auth limit exceeded; Retry-After header' },
          '503': { description: 'Rate-limit Redis unavailable' },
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
          '429': { description: 'IP auth limit exceeded; Retry-After header' },
          '503': { description: 'Rate-limit Redis unavailable' },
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
