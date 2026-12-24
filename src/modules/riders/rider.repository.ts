import type { PrismaClient } from '@prisma/client';

export class RiderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async exists(id: string): Promise<boolean> {
    return (await this.prisma.rider.count({ where: { id } })) > 0;
  }

  async eligible(ids: string[]) {
    if (!ids.length) return [];
    return this.prisma.rider.findMany({
      where: { id: { in: ids }, available: true },
      select: { id: true, capacity: true, reservedCapacity: true, assignedCapacity: true },
    });
  }
}
