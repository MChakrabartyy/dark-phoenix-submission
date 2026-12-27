// Lets an account process videos on your Modal, AWS and Gemini accounts, or stops it.
//   node approve-user.js someone@example.com
//   node approve-user.js someone@example.com --revoke
import { PrismaClient } from "@prisma/client";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig("..");

const [email, flag] = process.argv.slice(2);
if (!email || (flag && flag !== "--revoke")) {
  console.error("Usage: node approve-user.js EMAIL [--revoke]");
  process.exit(1);
}

const prisma = new PrismaClient();
try {
  const user = await prisma.user.update({
    where: { email },
    data: { approved: flag !== "--revoke" },
  });
  console.log(`${user.email}: approved = ${user.approved}`);
} finally {
  await prisma.$disconnect();
}
