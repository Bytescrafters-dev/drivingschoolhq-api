import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { RegulatoryVersionStatus } from '../../src/generated/prisma/enums.js';
import { createPlatformAdmin } from './platform-fixtures.js';

export const SEEDED_TYPE_CODES = [
  'FIRST_LIGHT_LICENCE',
  'EXTEND_LIGHT_CLASS',
  'FIRST_HEAVY_LICENCE',
  'EXTEND_HEAVY_CLASS',
] as const;

/**
 * Publishes the seeded version 1 drafts directly (in force a minute ago), the
 * way a platform admin would after review. Returns version ids by type code.
 */
export async function publishSeededVersions(
  prisma: PrismaClient,
  codes: readonly string[] = SEEDED_TYPE_CODES,
): Promise<Record<string, string>> {
  const admin = await createPlatformAdmin(prisma);
  const now = Date.now();
  const ids: Record<string, string> = {};
  for (const code of codes) {
    const version = await prisma.licenceApplicationTypeVersion.findFirstOrThrow(
      {
        where: { applicationType: { code }, versionNumber: 1 },
        select: { id: true },
      },
    );
    await prisma.licenceApplicationTypeVersion.update({
      where: { id: version.id },
      data: {
        status: RegulatoryVersionStatus.PUBLISHED,
        effectiveFrom: new Date(now - 60_000),
        publishedAt: new Date(now - 60_000),
        publishedById: admin.id,
        changeSummary: 'Published for tests',
      },
    });
    ids[code] = version.id;
  }
  return ids;
}

export async function applicationTypeId(
  prisma: PrismaClient,
  code: string,
): Promise<string> {
  return (
    await prisma.licenceApplicationType.findUniqueOrThrow({
      where: { code },
      select: { id: true },
    })
  ).id;
}
