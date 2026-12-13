import type { Prisma, PrintMode } from '@prisma/client';
import { agentIsOnline } from '@/lib/agent-presence';

/** How many Windows PCs can be signed in with one Shop ID at the same time. */
export const MAX_SHOP_DEVICES = 3;

/** Apps older than multi-device support send no device id; they all share this one slot per shop. */
export const LEGACY_DEVICE_ID = 'legacy';

const ALL_MODES: PrintMode[] = ['BW', 'COLOR'];

export type DeviceDetails = { deviceId: string; deviceName: string | null };

/** Reads the device id and name a sign-in, pairing or trial request carries. */
export function parseDevice(body: { deviceId?: unknown; deviceName?: unknown } | null | undefined): DeviceDetails {
  const id = typeof body?.deviceId === 'string' ? body.deviceId.trim().toLowerCase() : '';
  const name = typeof body?.deviceName === 'string'
    ? body.deviceName.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().replace(/\s+/gu, ' ').slice(0, 60)
    : '';
  return {
    deviceId: /^[a-f0-9-]{16,64}$/.test(id) ? id : LEGACY_DEVICE_ID,
    deviceName: name || null,
  };
}

/** Normalize a supported set of print modes, or reject the entire selection. */
export function parsePrintModes(value: unknown): PrintMode[] | null {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null;
  if (!list?.length) return null;
  const requested = list.map(item => typeof item === 'string' ? item.trim().toUpperCase() : '');
  if (requested.some(item => !ALL_MODES.some(mode => mode === item))) return null;
  return ALL_MODES.filter(mode => requested.includes(mode));
}

/** The print type of an order. Orders saved without one are black & white. */
export function orderPrintMode(settings: unknown): PrintMode {
  return settings && typeof settings === 'object' && (settings as { mode?: unknown }).mode === 'COLOR' ? 'COLOR' : 'BW';
}

export const deviceSelect = {
  id: true, deviceId: true, deviceName: true, printModes: true, status: true, lastSeenAt: true, createdAt: true,
} satisfies Prisma.AgentSelect;
type DeviceRow = Prisma.AgentGetPayload<{ select: typeof deviceSelect }>;

export function describeDevice(device: DeviceRow, currentAgentId?: string) {
  return {
    id: device.id,
    name: device.deviceName || (device.deviceId === LEGACY_DEVICE_ID ? 'Windows PC (older app)' : 'Windows PC'),
    printModes: device.printModes,
    online: agentIsOnline(device),
    lastSeenAt: device.lastSeenAt,
    current: device.id === currentAgentId,
  };
}

export class DeviceLimitReached extends Error {
  constructor(readonly devices: ReturnType<typeof describeDevice>[]) {
    super(`This Shop ID is already signed in on ${MAX_SHOP_DEVICES} PCs.`);
  }
}

/**
 * Signs a PC in to a shop inside the caller's transaction. Signing in again on the same PC
 * reuses its slot; a new PC takes a free slot or, when `replaceAgentId` names one of the
 * shop's PCs, that PC's slot. The shop row is locked first so two PCs signing in at once
 * can never take more than MAX_SHOP_DEVICES slots between them.
 * Throws DeviceLimitReached when every slot is taken.
 */
export async function linkDevice(
  tx: Prisma.TransactionClient,
  shopId: string,
  device: DeviceDetails,
  tokenHash: string,
  replaceAgentId?: string | null,
) {
  await tx.$queryRaw`SELECT id FROM "Shop" WHERE id = ${shopId} FOR UPDATE`;
  const now = new Date();
  const data = { tokenHash, status: 'ONLINE' as const, lastSeenAt: now, ...(device.deviceName ? { deviceName: device.deviceName } : {}) };

  const existing = await tx.agent.findUnique({ where: { shopId_deviceId: { shopId, deviceId: device.deviceId } }, select: { id: true } });
  if (existing) return tx.agent.update({ where: { id: existing.id }, data, select: { id: true } });

  const devices = await tx.agent.findMany({ where: { shopId }, select: deviceSelect, orderBy: { lastSeenAt: 'desc' } });
  if (devices.length >= MAX_SHOP_DEVICES) {
    const replaced = replaceAgentId ? devices.find(row => row.id === replaceAgentId) : undefined;
    if (!replaced) throw new DeviceLimitReached(devices.map(row => describeDevice(row)));
    await tx.agent.delete({ where: { id: replaced.id } });
  }
  return tx.agent.create({ data: { shopId, deviceId: device.deviceId, ...data }, select: { id: true } });
}
