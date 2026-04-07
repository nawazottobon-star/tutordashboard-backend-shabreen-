import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
async function main() {
  const result = await prisma.$queryRawUnsafe("SELECT column_name, data_type, udt_name FROM information_schema.columns WHERE table_name = 'cp_conversations'");
  console.log('Column types in cp_conversations:', JSON.stringify(result, null, 2));
  await prisma.$disconnect();
}
main();
