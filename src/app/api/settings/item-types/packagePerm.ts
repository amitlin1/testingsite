import { currentSession } from "@/lib/auth/current-session";
import { ACCESS, can, type Permission } from "@/lib/auth/roles";
import { HttpError } from "@/lib/http/errors";

/**
 * The item-types routes let in whoever edits item types OR package types (withPerm with both): one
 * endpoint serves both settings pages. A PACKAGE type, though, is packagesSettings' alone — its
 * name, its delete, the flag that makes a type one — as the settings page shows it (canEditBoxes).
 * Without this, a user with item-types only, hidden from those controls on screen, could still
 * rename or delete a package type by calling the route. `alsoAllowed`: the shipment forms'
 * exception — whoever takes shipments may CREATE a missing package type there.
 * Throws a 403 HttpError naming the role that grants it, as withAuth's own refusal does.
 */
export async function assertCanEditPackageType(alsoAllowed?: Permission): Promise<void> {
  const roles = (await currentSession())?.roles;
  if (can(roles, ACCESS.packagesSettings)) return;
  if (alsoAllowed && can(roles, alsoAllowed)) return;
  throw new HttpError(403, "Forbidden", { extra: { required: ACCESS.packagesSettings.role } });
}
