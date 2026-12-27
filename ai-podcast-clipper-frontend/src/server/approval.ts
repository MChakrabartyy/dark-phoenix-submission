import { auth } from "~/server/auth";
import { db } from "~/server/db";

/** Returns the signed-in user's id, or throws unless the owner has approved them. */
export async function requireApprovedUser() {
  const session = await auth();
  if (!session?.user?.id) throw new Error("Unauthorized");

  const user = await db.user.findUniqueOrThrow({
    where: { id: session.user.id },
    select: { approved: true },
  });
  if (!user.approved) throw new Error("This account is not approved");

  return session.user.id;
}
