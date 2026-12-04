import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { getCloudflareContext } from '@opennextjs/cloudflare';

const globalForPrisma = global as unknown as { prisma: PrismaClient };

const poolOptions = { connectionString: process.env.DATABASE_URL };

function workerPool(): Pool {
  const pools = new WeakMap<object, Pool>();
  const run = (method: 'query' | 'connect') => (...args: unknown[]) => {
    const request = getCloudflareContext();
    let pool = pools.get(request);
    if (!pool) {
      pool = new Pool({ ...poolOptions, maxUses: 1, connectionTimeoutMillis: 8_000 });
      pools.set(request, pool);
    }
    return Reflect.apply(pool[method], pool, args);
  };
  const query = run('query');
  const connect = run('connect');

  // Reuse Prisma's compiled queries, but scope sockets and pending connections to one Worker request.
  return new Proxy(new Pool(poolOptions), {
    get(target, key, receiver) {
      if (key === 'query') return query;
      if (key === 'connect') return connect;
      return Reflect.get(target, key, receiver);
    },
  });
}

const pool = process.env.PRINT_WEB_HOST === 'cloudflare' ? workerPool() : new Pool(poolOptions);
const adapter = new PrismaPg(pool);

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({ adapter });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
