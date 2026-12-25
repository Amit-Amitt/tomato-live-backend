import { Prisma, type PrismaClient } from '@prisma/client';

export type InvariantAudit = {
  checkedOrders: number;
  checkedRiders: number;
  doubleAssignments: number;
  duplicatePendingOffers: number;
  capacityViolations: number;
  counterMismatches: number;
  terminalActiveOffers: number;
  unpaidAdvancedOrders: number;
  duplicateSuccessfulPayments: number;
  invalidTransitions: number;
  orphanRecords: number;
  violations: string[];
};

// A consistent PostgreSQL snapshot avoids false mismatches while the worker is active.
export async function auditInvariants(
  prisma: PrismaClient,
  orderIds: string[],
  riderIds: string[],
): Promise<InvariantAudit> {
  return prisma.$transaction(
    async (tx) => {
      const [orders, offers, assignments, payments, histories] = await Promise.all([
        tx.order.findMany({
          where: { id: { in: orderIds } },
          select: { id: true, status: true, totalMinor: true },
        }),
        tx.dispatchOffer.findMany({
          where: { orderId: { in: orderIds } },
          select: { id: true, orderId: true, riderId: true, status: true },
        }),
        tx.assignment.findMany({
          where: { orderId: { in: orderIds } },
          select: { id: true, orderId: true, riderId: true, releasedAt: true },
        }),
        tx.payment.findMany({
          where: { orderId: { in: orderIds } },
          select: { orderId: true, status: true, amountMinor: true },
        }),
        tx.orderStatusHistory.findMany({
          where: { orderId: { in: orderIds } },
          orderBy: { sequence: 'asc' },
          select: { orderId: true, fromStatus: true, toStatus: true },
        }),
      ]);
      const referencedRiderIds = [
        ...new Set([
          ...riderIds,
          ...offers.map((row) => row.riderId),
          ...assignments.map((row) => row.riderId),
        ]),
      ];
      const [riders, allPending, allActive] = await Promise.all([
        tx.rider.findMany({
          where: { id: { in: referencedRiderIds } },
          select: { id: true, capacity: true, reservedCapacity: true, assignedCapacity: true },
        }),
        tx.dispatchOffer.groupBy({
          by: ['riderId'],
          where: { riderId: { in: referencedRiderIds }, status: 'PENDING' },
          _count: true,
        }),
        tx.assignment.groupBy({
          by: ['riderId'],
          where: { riderId: { in: referencedRiderIds }, releasedAt: null },
          _count: true,
        }),
      ]);
      const existingRiders = new Set(riders.map((rider) => rider.id));
      const existingOrders = new Set(orders.map((order) => order.id));
      const countBy = (ids: string[]) =>
        ids.reduce((map, id) => map.set(id, (map.get(id) ?? 0) + 1), new Map<string, number>());
      const assignedByOrder = countBy(assignments.map((row) => row.orderId));
      const pending = offers.filter((row) => row.status === 'PENDING');
      const pendingByOrder = countBy(pending.map((row) => row.orderId));
      const pendingByRider = new Map(allPending.map((row) => [row.riderId, row._count]));
      const activeByRider = new Map(allActive.map((row) => [row.riderId, row._count]));
      const paidByOrder = countBy(
        payments.filter((row) => row.status === 'SUCCEEDED').map((row) => row.orderId),
      );
      const terminal = new Set(
        orders
          .filter((row) => ['DELIVERED', 'CANCELLED'].includes(row.status))
          .map((row) => row.id),
      );
      const allowed: Record<string, string[]> = {
        PLACED: ['ACCEPTED', 'CANCELLED'],
        ACCEPTED: ['READY', 'CANCELLED'],
        READY: ['PICKED_UP', 'CANCELLED'],
        PICKED_UP: ['DELIVERED'],
        DELIVERED: [],
        CANCELLED: [],
      };
      let invalidTransitions = 0;
      for (const order of orders) {
        const timeline = histories.filter((row) => row.orderId === order.id);
        let previous: string | null = null;
        for (const entry of timeline) {
          if (
            entry.fromStatus !== previous ||
            (previous === null
              ? entry.toStatus !== 'PLACED'
              : !allowed[previous]?.includes(entry.toStatus))
          )
            invalidTransitions++;
          previous = entry.toStatus;
        }
        if (!timeline.length || previous !== order.status) invalidTransitions++;
      }
      const result: InvariantAudit = {
        checkedOrders: orders.length,
        checkedRiders: riders.length,
        doubleAssignments: [...assignedByOrder.values()].filter((count) => count > 1).length,
        duplicatePendingOffers: [...pendingByOrder.values()].filter((count) => count > 1).length,
        capacityViolations: riders.filter(
          (row) =>
            row.reservedCapacity < 0 ||
            row.assignedCapacity < 0 ||
            row.reservedCapacity + row.assignedCapacity > row.capacity,
        ).length,
        counterMismatches: riders.filter(
          (row) =>
            row.reservedCapacity !== (pendingByRider.get(row.id) ?? 0) ||
            row.assignedCapacity !== (activeByRider.get(row.id) ?? 0),
        ).length,
        terminalActiveOffers: pending.filter((row) => terminal.has(row.orderId)).length,
        unpaidAdvancedOrders: orders.filter(
          (row) =>
            ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'].includes(row.status) &&
            (!paidByOrder.get(row.id) ||
              !payments.some(
                (payment) =>
                  payment.orderId === row.id &&
                  payment.status === 'SUCCEEDED' &&
                  payment.amountMinor === row.totalMinor,
              )),
        ).length,
        duplicateSuccessfulPayments: [...paidByOrder.values()].filter((count) => count > 1).length,
        invalidTransitions,
        orphanRecords:
          offers.filter(
            (row) => !existingOrders.has(row.orderId) || !existingRiders.has(row.riderId),
          ).length +
          assignments.filter(
            (row) => !existingOrders.has(row.orderId) || !existingRiders.has(row.riderId),
          ).length,
        violations: [],
      };
      result.violations = Object.entries(result)
        .filter(
          ([key, value]) =>
            !['checkedOrders', 'checkedRiders', 'violations'].includes(key) &&
            typeof value === 'number' &&
            value > 0,
        )
        .map(([key, value]) => `${key}=${value}`);
      return result;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
