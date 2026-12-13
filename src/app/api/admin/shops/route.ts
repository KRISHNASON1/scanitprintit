import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { adminOwnerPasswordError, adminShopText } from '@/lib/admin-form-validation';
import { prisma } from '@/lib/prisma';
import { getPlatformAdmin } from '@/lib/admin-session';
import { hashPassword } from '@/lib/passwords';
import { indiaDay, indiaMidnight, isShopPlan } from '@/lib/shop-finance';
import { defaultShopPricing } from '@/lib/shop-trial';

function slugify(text: string) {
  return text
    .toString()
    .toLowerCase()
    .replace(/\s+/g, '-')           // Replace spaces with -
    .replace(/[^\w\-]+/g, '')       // Remove all non-word chars
    .replace(/\-\-+/g, '-')         // Replace multiple - with single -
    .replace(/^-+/, '')             // Trim - from start of text
    .replace(/-+$/, '');            // Trim - from end of text
}

export async function POST(req: NextRequest) {
  try {
    const admin = await getPlatformAdmin();
    if (!admin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body: Record<string, unknown> | null = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Enter the shop and owner details.' }, { status: 400 });
    }
    const { ownerPassword, plan, firstDue } = body;
    const name = adminShopText(body.name, 120);
    const ownerUsername = adminShopText(body.ownerUsername, 100);
    if (!name || !ownerUsername) {
      return NextResponse.json({ error: 'Enter a shop name of up to 120 characters and an owner username of up to 100.' }, { status: 400 });
    }
    const passwordError = adminOwnerPasswordError(ownerPassword);
    if (typeof ownerPassword !== 'string' || passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }
    const hasPlan = plan !== undefined && plan !== '';
    const dueAt = indiaMidnight(firstDue);
    if (hasPlan ? !isShopPlan(plan) || !dueAt : firstDue !== undefined && firstDue !== '') {
      return NextResponse.json({ error: 'Choose a valid plan and first payment date' }, { status: 400 });
    }

    // Check if user username already exists
    const existingUser = await prisma.user.findUnique({ where: { username: ownerUsername } });
    if (existingUser) {
      return NextResponse.json({ error: 'Username is already registered' }, { status: 400 });
    }

    // Generate unique slug
    const base = slugify(name) || 'print-shop';
    let slug = base;
    let existing = await prisma.shop.findUnique({ where: { slug } });
    let counter = 1;
    while (existing) {
      slug = `${base}-${counter}`;
      existing = await prisma.shop.findUnique({ where: { slug } });
      counter++;
    }

    const hashedPassword = await hashPassword(ownerPassword);

    const shop = await prisma.shop.create({
      data: {
        name,
        slug,
        status: 'ACTIVE',
        ...(isShopPlan(plan) && dueAt ? {
          billingPlan: plan, billingDueAt: dueAt, billingAnchorDay: Number(indiaDay(dueAt).slice(-2)),
          billingEntries: { create: { plan, nextDueAt: dueAt, recordedBy: admin.id } },
        } : {}),
        pricingTiers: {
          create: [...defaultShopPricing],
        },
        user: {
          create: {
            username: ownerUsername,
            password: hashedPassword,
            role: 'SHOP_OWNER'
          }
        }
      },
      include: {
        _count: {
          select: { orders: true }
        },
        agents: { select: { status: true, lastSeenAt: true } },
        user: {
          select: { username: true }
        }
      }
    });

    return NextResponse.json({ success: true, shop });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'That username or shop link was just taken. Review the details and try again.' }, { status: 409 });
    }
    console.error('Shop creation error:', error);
    return NextResponse.json({ error: 'Failed to create shop' }, { status: 500 });
  }
}
