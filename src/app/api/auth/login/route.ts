import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { encrypt } from '@/lib/auth';
import { verifyPassword } from '@/lib/passwords';
import { cookies } from 'next/headers';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { username, password } = body ?? {};
  if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
    return NextResponse.json({ error: 'Enter your username and password.' }, { status: 400 });
  }

  let stage = 'lookup';
  try {
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true, username: true, password: true, role: true, shopId: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
    }

    stage = 'verify';
    const isValid = await verifyPassword(password, user.password);
    if (!isValid) {
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
    }

    stage = 'session';
    const sessionData = {
      userId: user.id,
      username: user.username,
      role: user.role,
      shopId: user.shopId
    };

    const token = await encrypt(sessionData);

    const cookieStore = await cookies();
    cookieStore.set('printdesk_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 // 24 hours
    });

    return NextResponse.json({ 
      success: true,
      redirectUrl: user.role === 'PLATFORM_ADMIN' ? '/admin' : (user.shopId ? `/owner/${user.shopId}` : '/admin')
    });
  } catch (error) {
    console.error('Login failed', { stage, error: error instanceof Error ? error.name : 'UnknownError' });
    return NextResponse.json({ error: 'Sign-in is temporarily unavailable. Please try again.' }, { status: 503 });
  }
}
