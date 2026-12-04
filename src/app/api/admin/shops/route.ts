import { NextRequest, NextResponse } from 'next/server';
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

    const { name, ownerUsername, ownerPassword, plan, firstDue } = await req.json();

    if (typeof name !== 'string' || !name.trim() || typeof ownerUsername !== 'string' ||
        !ownerUsername.trim() || typeof ownerPassword !== 'string' || !ownerPassword.trim()) {
      return NextResponse.json({ error: 'Shop name, owner username, and password are required' }, { status: 400 });
    }
    const dueAt = indiaMidnight(firstDue);
    if (plan && (!isShopPlan(plan) || !dueAt)) {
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
    console.error('Shop creation error:', error);
    return NextResponse.json({ error: 'Failed to create shop' }, { status: 500 });
  }
}
