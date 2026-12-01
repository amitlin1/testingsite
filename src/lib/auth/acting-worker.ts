import { currentSession } from "@/lib/auth/current-session";
import { identityOf } from "@/lib/auth/identity";
import { ACCESS, can } from "@/lib/auth/roles";
import { isLiveSession } from "@/lib/auth/session";

/**
 * The worker a write is recorded under when its body names one (item attachments: worker_id), by
 * the rule of "עבודה בשם עובד אחר" (ACCESS.actAsOtherWorker, the users page's panel) and the
 * pickers' lock (components/useWorkerLock.ts): who holds it keeps the worker the body names; a
 * login with an employee number is that worker, whatever was sent; a login with none picks by
 * hand, so the body's worker stands. Without a live session the body's worker stands too: the
 * middleware lets no request without one reach these routes, so only an in-process call (a test)
 * gets here signed out; a failed lookup propagates. The worker as the registry stores it.
 */
export async function actingWorkerId(submitted: string | null): Promise<string | null> {
  const session = await currentSession();
  if (!isLiveSession(session) || can(session.roles, ACCESS.actAsOtherWorker)) return submitted;
  const { workerId } = identityOf(session);
  return workerId != null ? String(workerId) : submitted;
}
