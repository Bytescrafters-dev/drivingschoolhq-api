import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { BUSINESS_TIME_ZONE } from '../common/time/calendar-date.js';
import type { Env } from '../config/env.js';
import { StorageService } from './storage.service.js';

/**
 * Daily removal of abandoned uploads (PENDING for over 24 h). Attached
 * (AVAILABLE) files are never removed here.
 */
@Injectable()
export class StorageCleanupJob {
  private readonly logger = new Logger(StorageCleanupJob.name);
  private running = false;

  constructor(
    private readonly storage: StorageService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Cron('30 3 * * *', {
    name: 'storage-cleanup',
    timeZone: BUSINESS_TIME_ZONE,
  })
  async onSchedule(): Promise<void> {
    if (!this.config.get('JOBS_ENABLED', { infer: true }) || this.running) {
      return;
    }
    this.running = true;
    try {
      let total = 0;
      for (;;) {
        const removed = await this.storage.removeAbandonedUploads();
        total += removed;
        if (removed === 0) break;
      }
      if (total > 0) this.logger.log(`Removed ${total} abandoned uploads`);
    } catch (error) {
      this.logger.error('Removing abandoned uploads failed', error);
    } finally {
      this.running = false;
    }
  }
}
