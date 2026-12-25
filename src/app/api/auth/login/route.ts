import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { passwordStamp } from '@/lib/admin-session';
import { ATTEMPT_WINDOW_MINUTES, countAttempt, SIGN_IN_LIMITS } from '@/lib/attempt-limits';
import { encrypt } from '@/lib/auth';
import { clientNetwork } from '@/lib/client-network';
import { verifyPassword } from '@/lib/passwords';
import { cookies } from 'next/headers';

const invalid = () => NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
const locked = () => NextResponse.json(
  { error: `Too many sign-in attempts. Try again in ${ATTEMPT_WINDOW_MINUTES} minutes.` },
  { status: 429, headers: { 'Retry-After': String(ATTEMPT_WINDOW_MINUTES * 60) } },
);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = body?.password;
  if (!username || username.length > 100 || typeof password !== 'string' || !password || password.length > 200) {
    return NextResponse.json({ error: 'Enter your username and password.' }, { status: 400 });
  }

  let stage = 'limit';
  try {
    const network = clientNetwork(req.headers);
    if (!network) throw new Error('The caller’s network is unknown.');
    const attempt = await countAttempt(prisma, 'sign-in', network, username.toLowerCase(), SIGN_IN_LIMITS);
    if (attempt.blocked) return locked();

    stage = 'lookup';
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true, username: true, password: true, role: true, shopId: true },
    });
    // The admin username is easy to guess, so attempts from other networks must never lock the admin out.
    if (attempt.accountBlocked && user?.role !== 'PLATFORM_ADMIN') return locked();
    if (!user) return invalid();

    stage = 'verify';
    if (!await verifyPassword(password, user.password)) return invalid();

    stage = 'session';
    const token = await encrypt({
      userId: user.id,
      username: user.username,
      role: user.role,
      shopId: user.shopId,
      passwordStamp: passwordStamp(user.password),
    });
    await attempt.clear();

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
