// Route-Handler wrapper for /api/* endpoints.
//
// Usage:
//   export const POST = withAuth(async (req, { session }) => {...}, { perm: ACCESS.dashboard });
//   export const PUT = withAuth<{ id: string }>(async (req, { session, params }) => {...});
//
// Behavior:
//   - 401 when there's no live session (none, or session.error is terminal — isLiveSession)
//   - 403 when the user lacks the required permission (can(), roles.ts)
//   - else: the handler runs with the session and Next's route params (already awaited)
//
// CONTRACT with apiFetch (lib/api/client.ts): the 401 here is a real JSON 401,
// NEVER an HTML redirect — that is the signal apiFetch keys off to refresh-and-
// retry-once. A 401 caused purely by access-token expiry resolves on the retry
// (by then /api/auth/session + middleware have refreshed the cookie). A 403 is
// NOT an expiry case (valid session, missing permission) and must stay a 403.

import type { NextRequest } from "next/server";
import { currentSession } from "@/lib/auth/current-session";
import { forbidden, unauthorized } from "@/lib/auth/deny";
import { can, type Permission } from "@/lib/auth/roles";
import { isLiveSession } from "@/lib/auth/session";
import type { Session } from "next-auth";

/** A route's dynamic segments, as Next names them: [id] → string, [...path] → string[]. */
export type RouteParams = Record<string, string | string[]>;

export interface WithAuthCtx<P extends RouteParams = Record<string, never>> {
  session: Session;
  /** Next's route params; {} for a route without dynamic segments. */
  params: P;
}

export interface WithAuthOptions {
  /** The permission the route needs — an ACCESS entry. */
  perm?: Permission;
}

/**
 * Gates an existing route handler on a permission and keeps its own signature (Next's
 * `(req, { params })`, params still a promise), for handlers written before withAuth or built by a
 * factory (lookupWrites). With several permissions any one of them is enough: an endpoint two
 * settings pages write through (item types: the item-types page and the packages page).
 * 401 / 403 exactly as withAuth answers them.
 */
export function withPerm<R extends Request, A extends unknown[]>(
  perm: Permission | readonly Permission[],
  handler: (req: R, ...rest: A) => Promise<Response>,
) {
  const perms: readonly Permission[] = Array.isArray(perm) ? perm : [perm as Permission];
  if (perms.length === 0) throw new Error("withPerm: at least one permission");
  return async (req: R, ...rest: A): Promise<Response> => {
    const session = await currentSession();
    if (!isLiveSession(session)) return unauthorized();
    if (!perms.some((p) => can(session.roles, p))) return forbidden(perms[0]);
    return handler(req, ...rest);
  };
}

export function withAuth<P extends RouteParams = Record<string, never>>(
  handler: (req: NextRequest, ctx: WithAuthCtx<P>) => Promise<Response>,
  options: WithAuthOptions = {},
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<P> }): Promise<Response> => {
    const session = await currentSession();
    if (!isLiveSession(session)) {
      return unauthorized();
    }
    if (options.perm && !can(session.roles, options.perm)) {
      return forbidden(options.perm);
    }
    const params = ((await routeCtx?.params) ?? {}) as P;
    return handler(req, { session, params });
  };
}
