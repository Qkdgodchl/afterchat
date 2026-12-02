import { PrismaClient } from "@prisma/client";

let client: PrismaClient | undefined;

export function getDb(): PrismaClient {
  client ??= new PrismaClient();
  return client;
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.$disconnect();
    client = undefined;
  }
}
