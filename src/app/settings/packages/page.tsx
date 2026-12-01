import { redirect } from "next/navigation";
import { settingsPackagesHref } from "@/app/lib/links";

/**
 * The package types moved into הגדרות › סוגי פריטים ומארזים (/settings/item-types). An old link or
 * bookmark lands there, on the same package type when it named one (?type={id}).
 */
export default async function PackagesSettingsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const type = Number((await searchParams).type);
  redirect(settingsPackagesHref(Number.isInteger(type) && type > 0 ? type : null));
}
