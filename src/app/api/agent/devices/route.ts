import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { describeDevice, deviceSelect, MAX_SHOP_DEVICES, parseDevice, parsePrintModes } from '@/lib/shop-devices';

const noStore = { 'Cache-Control': 'private, no-store' };
const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

async function listDevices(shopId: string, currentAgentId: string) {
  const devices = await prisma.agent.findMany({ where: { shopId }, select: deviceSelect, orderBy: { createdAt: 'asc' } });
  return NextResponse.json(
    { success: true, maxDevices: MAX_SHOP_DEVICES, devices: devices.map(device => describeDevice(device, currentAgentId)) },
    { headers: noStore },
  );
}

/** The PCs signed in with this shop's Shop ID. */
export async function GET(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return unauthorized();
  return listDevices(agent.shopId, agent.id);
}

/** This PC's own settings: which orders it prints, and its name. */
export async function PATCH(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return unauthorized();
  const body: { printModes?: unknown; deviceName?: unknown } | null = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (body.printModes === undefined && body.deviceName === undefined) ||
      (body.deviceName !== undefined && (typeof body.deviceName !== 'string' || !body.deviceName.trim()))) {
    return NextResponse.json({ error: 'Choose a print mode or enter a device name.' }, { status: 400 });
  }
  const printModes = body?.printModes === undefined ? undefined : parsePrintModes(body.printModes);
  if (printModes === null) return NextResponse.json({ error: 'Choose black & white, colour, or both.' }, { status: 400 });
  const { deviceName } = parseDevice(body);
  await prisma.agent.update({
    where: { id: agent.id },
    data: { ...(printModes ? { printModes } : {}), ...(deviceName ? { deviceName } : {}) },
  });
  return listDevices(agent.shopId, agent.id);
}

/**
 * Signs a PC out of the shop and frees its slot: this PC when no id is given (the app calls
 * this when the owner signs out), or another of the shop's PCs. That PC stops receiving
 * orders at once; an order it already claimed can then be retried from any PC.
 */
export async function DELETE(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return unauthorized();
  const id = new URL(request.url).searchParams.get('id') ?? agent.id;
  if (!id.trim()) return NextResponse.json({ error: 'Choose a PC to sign out.' }, { status: 400 });
  const removed = await prisma.agent.deleteMany({ where: { id, shopId: agent.shopId } });
  if (!removed.count) return NextResponse.json({ error: 'That PC is no longer signed in.' }, { status: 404 });
  if (id === agent.id) return NextResponse.json({ success: true, devices: [] }, { headers: noStore });
  return listDevices(agent.shopId, agent.id);
}
