import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log("--- USERS TABLE COLUMNS ---");
  const userCols: any[] = await prisma.$queryRaw`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'users'
    ORDER BY ordinal_position;
  `;
  userCols.forEach(c => console.log(`${c.column_name}: ${c.data_type}`));

  console.log("\n--- TUTORS TABLE COLUMNS ---");
  const tutorCols: any[] = await prisma.$queryRaw`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'tutors'
    ORDER BY ordinal_position;
  `;
  tutorCols.forEach(c => console.log(`${c.column_name}: ${c.data_type}`));
}

main()
  .catch(e => console.error(e))
  .finally(async () => {
    await prisma.$disconnect();
  });
