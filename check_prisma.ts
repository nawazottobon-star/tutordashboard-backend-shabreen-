import { prisma } from './src/services/prisma.js';

const keys = Object.keys(prisma).filter(k => !k.startsWith('$'));
console.log(JSON.stringify(keys, null, 2));
process.exit(0);
