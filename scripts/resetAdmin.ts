import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/passwords';

async function main() {
  const password = process.env.DEFAULT_ADMIN_PASSWORD;
  if (!password || password.length < 16 || Buffer.byteLength(password) > 72) {
    throw new Error('Set DEFAULT_ADMIN_PASSWORD to a new password with at least 16 characters and at most 72 bytes.');
  }
  const hashedPassword = await hashPassword(password);
  
  const admin = await prisma.user.upsert({
    where: { username: 'admin' },
    update: { 
      password: hashedPassword,
      role: 'PLATFORM_ADMIN'
    },
    create: {
      username: 'admin',
      password: hashedPassword,
      role: 'PLATFORM_ADMIN'
    }
  });
  
  console.log('Admin user upserted successfully:', admin.username);
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
