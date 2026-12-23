import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { PrismaClient, type Prisma } from '@prisma/client';

const prisma = new PrismaClient();
const ROLLBACK = 'ROLLBACK_TEST_TRANSACTION';

type Transaction = Prisma.TransactionClient;

async function rolledBack(run: (tx: Transaction) => Promise<void>): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await run(tx);
      throw new Error(ROLLBACK);
    });
  } catch (error) {
    if (error instanceof Error && error.message === ROLLBACK) return;
    throw error;
  }
}

async function fixtures(tx: Transaction, capacity = 2) {
  const customer = await tx.user.create({
    data: { email: `${randomUUID()}@example.test`, role: 'CUSTOMER' },
  });
  const restaurantUser = await tx.user.create({
    data: { email: `${randomUUID()}@example.test`, role: 'RESTAURANT' },
  });
  const riderUser = await tx.user.create({
    data: { email: `${randomUUID()}@example.test`, role: 'RIDER' },
  });
  const restaurant = await tx.restaurant.create({
    data: {
      userId: restaurantUser.id,
      name: 'Test kitchen',
      latitude: '12.123456',
      longitude: '77.123456',
    },
  });
  const rider = await tx.rider.create({ data: { userId: riderUser.id, capacity } });
  const order = await makeOrder(tx, customer.id, restaurant.id);
  return { customer, restaurant, rider, order };
}

function makeOrder(tx: Transaction, customerId: string, restaurantId: string) {
  return tx.order.create({
    data: {
      customerId,
      restaurantId,
      status: 'READY',
      totalMinor: 1500n,
      deliveryLatitude: '12.223456',
      deliveryLongitude: '77.223456',
    },
  });
}

function makeOffer(tx: Transaction, orderId: string, riderId: string, attempt = 1) {
  return tx.dispatchOffer.create({
    data: { orderId, riderId, attempt, expiresAt: new Date(Date.now() + 30_000) },
  });
}

beforeAll(async () => prisma.$connect());
afterAll(async () => prisma.$disconnect());

describe('PostgreSQL domain constraints', () => {
  it('moves a reserved slot to an assigned slot and releases it once', async () => {
    await rolledBack(async (tx) => {
      const { order, rider } = await fixtures(tx, 1);
      const offer = await makeOffer(tx, order.id, rider.id);
      expect(await tx.rider.findUniqueOrThrow({ where: { id: rider.id } })).toMatchObject({
        reservedCapacity: 1,
        assignedCapacity: 0,
      });
      await tx.dispatchOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED' } });
      const assignment = await tx.assignment.create({
        data: { orderId: order.id, riderId: rider.id, offerId: offer.id },
      });
      expect(await tx.rider.findUniqueOrThrow({ where: { id: rider.id } })).toMatchObject({
        reservedCapacity: 0,
        assignedCapacity: 1,
      });
      await tx.assignment.update({
        where: { id: assignment.id },
        data: { releasedAt: new Date() },
      });
      expect(await tx.rider.findUniqueOrThrow({ where: { id: rider.id } })).toMatchObject({
        reservedCapacity: 0,
        assignedCapacity: 0,
      });
    });
  });

  it('allows only one pending offer per order', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { order, rider } = await fixtures(tx);
        await makeOffer(tx, order.id, rider.id);
        await makeOffer(tx, order.id, rider.id, 2);
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('blocks reservations when assigned plus reserved would exceed capacity', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { customer, restaurant, rider, order } = await fixtures(tx, 1);
        const offer = await makeOffer(tx, order.id, rider.id);
        await tx.dispatchOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED' } });
        await tx.assignment.create({
          data: { orderId: order.id, riderId: rider.id, offerId: offer.id },
        });
        const nextOrder = await makeOrder(tx, customer.id, restaurant.id);
        await makeOffer(tx, nextOrder.id, rider.id);
      }),
    ).rejects.toThrow(/riders_capacity_check/);
  });

  it('prevents direct counter edits and negative capacity', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { rider } = await fixtures(tx);
        await tx.rider.update({ where: { id: rider.id }, data: { reservedCapacity: -1 } });
      }),
    ).rejects.toThrow(/Rider capacity counters are maintained by triggers/);
    await expect(
      prisma.$transaction(async (tx) => {
        const { rider } = await fixtures(tx);
        await tx.rider.update({ where: { id: rider.id }, data: { capacity: 0 } });
      }),
    ).rejects.toThrow(/riders_capacity_check/);
  });

  it('refuses to accept an elapsed offer', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { order, rider } = await fixtures(tx);
        const offer = await tx.dispatchOffer.create({
          data: {
            orderId: order.id,
            riderId: rider.id,
            attempt: 1,
            expiresAt: new Date(Date.now() + 500),
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 600));
        await tx.dispatchOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED' } });
      }),
    ).rejects.toThrow(/Expired offer cannot be accepted/);
  });

  it('allows only one assignment per order', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { order, rider } = await fixtures(tx);
        const secondUser = await tx.user.create({
          data: { email: `${randomUUID()}@example.test`, role: 'RIDER' },
        });
        const secondRider = await tx.rider.create({ data: { userId: secondUser.id } });
        const first = await makeOffer(tx, order.id, rider.id);
        await tx.dispatchOffer.update({ where: { id: first.id }, data: { status: 'ACCEPTED' } });
        await tx.assignment.create({
          data: { orderId: order.id, riderId: rider.id, offerId: first.id },
        });
        const second = await makeOffer(tx, order.id, secondRider.id, 2);
        await tx.dispatchOffer.update({ where: { id: second.id }, data: { status: 'ACCEPTED' } });
        await tx.assignment.create({
          data: { orderId: order.id, riderId: secondRider.id, offerId: second.id },
        });
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('uniquely identifies webhook events and scopes idempotency keys to customers', async () => {
    await rolledBack(async (tx) => {
      const { customer, restaurant, order } = await fixtures(tx);
      const other = await tx.user.create({
        data: { email: `${randomUUID()}@example.test`, role: 'CUSTOMER' },
      });
      const otherOrder = await makeOrder(tx, other.id, restaurant.id);
      await tx.idempotencyKey.create({
        data: {
          customerId: customer.id,
          orderId: order.id,
          key: 'same-key',
          fingerprint: 'hash-a',
        },
      });
      await tx.idempotencyKey.create({
        data: {
          customerId: other.id,
          orderId: otherOrder.id,
          key: 'same-key',
          fingerprint: 'hash-b',
        },
      });
      await tx.webhookEvent.create({
        data: {
          eventId: randomUUID(),
          provider: 'mock',
          eventType: 'payment.succeeded',
          fingerprint: 'event-hash',
          orderId: order.id,
          amountMinor: 1500n,
        },
      });
      expect(await tx.idempotencyKey.count({ where: { key: 'same-key' } })).toBe(2);
    });
    await expect(
      prisma.$transaction(async (tx) => {
        const { order } = await fixtures(tx);
        await tx.webhookEvent.create({
          data: {
            eventId: 'duplicate-event',
            provider: 'mock',
            eventType: 'payment.succeeded',
            fingerprint: 'hash',
            orderId: order.id,
            amountMinor: 1500n,
          },
        });
        await tx.webhookEvent.create({
          data: {
            eventId: 'duplicate-event',
            provider: 'mock',
            eventType: 'payment.succeeded',
            fingerprint: 'hash',
            orderId: order.id,
            amountMinor: 1500n,
          },
        });
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      prisma.$transaction(async (tx) => {
        const { customer, order } = await fixtures(tx);
        await tx.idempotencyKey.create({
          data: {
            customerId: customer.id,
            orderId: order.id,
            key: 'repeat',
            fingerprint: 'hash-a',
          },
        });
        await tx.idempotencyKey.create({
          data: {
            customerId: customer.id,
            orderId: order.id,
            key: 'repeat',
            fingerprint: 'hash-b',
          },
        });
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one successful payment per order', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { order } = await fixtures(tx);
        await tx.payment.create({
          data: { orderId: order.id, provider: 'mock', status: 'SUCCEEDED', amountMinor: 1500n },
        });
        await tx.payment.create({
          data: { orderId: order.id, provider: 'mock', status: 'SUCCEEDED', amountMinor: 1500n },
        });
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('checks item arithmetic and valid delivery coordinates', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        const { order } = await fixtures(tx);
        await tx.orderItem.create({
          data: {
            orderId: order.id,
            name: 'Meal',
            quantity: 2,
            unitPriceMinor: 100n,
            lineTotalMinor: 199n,
          },
        });
      }),
    ).rejects.toThrow(/order_items_values_check/);
    await expect(
      prisma.$transaction(async (tx) => {
        const { customer, restaurant } = await fixtures(tx);
        await tx.order.create({
          data: {
            customerId: customer.id,
            restaurantId: restaurant.id,
            totalMinor: 100n,
            deliveryLatitude: '91',
            deliveryLongitude: '77',
          },
        });
      }),
    ).rejects.toThrow(/orders_values_check/);
  });

  it('stores status history and outbox events in the order transaction', async () => {
    await rolledBack(async (tx) => {
      const { customer, order } = await fixtures(tx);
      const history = await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          actorId: customer.id,
          toStatus: 'READY',
          reason: 'Restaurant prepared food',
        },
      });
      const event = await tx.outboxEvent.create({
        data: {
          aggregateType: 'order',
          aggregateId: order.id,
          eventType: 'order.ready',
          payload: { orderId: order.id },
        },
      });
      expect(history.sequence).toBeGreaterThan(0n);
      expect(event.publishedAt).toBeNull();
      expect(await tx.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
    });
  });
});
