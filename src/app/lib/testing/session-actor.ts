import { currentSession } from "@/lib/auth/current-session";
import { isLiveSession } from "@/lib/auth/session";
import { parseActor, workerOfSession, type Actor, type ActorRoute } from "./actor";

/**
 * The actor of a testing write, from its body and the signed-in user (workerOfSession): the
 * worker is the body's only for who may act as another worker.
 *
 * Without a live session the body's actor stands: no request reaches /api/testing without one
 * (the middleware's ROLE_PROTECTED entry answers 401 / 403 first), so that only happens to a
 * handler called in-process with a signed-out stub (a test). A failed session lookup is an
 * error, never "signed out": it propagates (500) rather than trusting the body.
 */
export async function requestActor(body: Record<string, unknown>, route: ActorRoute): Promise<Actor> {
  return sessionWorker(parseActor(body, route));
}

/** An actor already read from a body, under the same rule. */
export async function sessionWorker(actor: Actor): Promise<Actor> {
  const session = await currentSession();
  return isLiveSession(session) ? workerOfSession(session, actor) : actor;
}
