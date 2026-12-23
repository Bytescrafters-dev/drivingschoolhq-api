import { Injectable } from '@nestjs/common';
import { PracticalSessionStatus } from '../../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../../prisma/transaction-manager.js';
import type { TrainingUse } from '../booking-period.js';
import type { VehicleTrainingUseRepository } from '../interfaces/vehicle-training-use.repository.js';

@Injectable()
export class PrismaVehicleTrainingUseRepository implements VehicleTrainingUseRepository {
  constructor(private readonly tx: TransactionManager) {}

  async openForVehicles(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<TrainingUse[]> {
    if (vehicleIds.length === 0) return [];
    const rows = await this.tx.client.practicalTrainingSession.findMany({
      where: {
        tenantId,
        vehicleId: { in: vehicleIds },
        status: {
          in: [
            PracticalSessionStatus.SCHEDULED,
            PracticalSessionStatus.IN_PROGRESS,
          ],
        },
      },
      select: {
        id: true,
        vehicleId: true,
        branchId: true,
        status: true,
        scheduledStartAt: true,
        scheduledEndAt: true,
        actualStartAt: true,
      },
      orderBy: [{ scheduledStartAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      sessionId: r.id,
      vehicleId: r.vehicleId!,
      branchId: r.branchId,
      live: r.status === PracticalSessionStatus.IN_PROGRESS,
      scheduledStartAt: r.scheduledStartAt,
      scheduledEndAt: r.scheduledEndAt,
      actualStartAt: r.actualStartAt,
    }));
  }
}
