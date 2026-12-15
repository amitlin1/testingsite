import { prisma, type TransactionClient } from "@/lib/db";
import { HttpError } from "@/lib/http/errors";
import { ItemStatus, StationStatus, WAITING_STATUSES } from "@/lib/item-status";
import { recordTransition } from "@/app/lib/metrics/ledger/record";
import type { Actor } from "./actor";
import type { StartedRow } from "./contract";
import { movesAsGroup, releaseGroup, startGroup } from "./group";

/** A test starting or stopping at a station (POST /api/testing/start-test, release-test). */
export type StartRelease = {
  itemId: bigint;
  stationId: number;
  actor: Actor;
};

/** The station, and what testing there means: a research station tests items "in research" and
 *  hands them back "waiting for research". */
async function stationOf(tx: TransactionClient, stationId: number) {
  const s = await tx.test_stations.findUnique({
    where: { test_station_id: stationId },
    select: { is_research: true, test_station_type_id: true },
  });
  if (!s) throw new HttpError(404, "Station not found");
  const isResearch = s.is_research === true;
  return {
    typeId: s.test_station_type_id,
    isResearch,
    inTest: isResearch ? ItemStatus.InResearch : ItemStatus.InTest,
    waiting: isResearch ? ItemStatus.AwaitResearch : ItemStatus.Queued,
  };
}

/** Why a start matched no row: 404 for no such item, else 409 saying what it waits for. */
async function refuseStart(
  tx: TransactionClient, itemId: bigint, station: { isResearch: boolean },
): Promise<never> {
  const found = await tx.item_routes.findUnique({ where: { item_id: itemId }, select: { current_status: true } });
  if (!found) throw new HttpError(404, "Item not found");
  if (!(WAITING_STATUSES as readonly number[]).includes(found.current_status)) {
    throw new HttpError(409, "הפריט כבר לא ממתין לבדיקה. רענן את הרשימה.", { code: "NOT_WAITING" });
  }
  throw new HttpError(
    409,
    station.isResearch
      ? "הפריט לא ממתין למחקר, ולכן אי אפשר להתחיל אותו בעמדת מחקר."
      : "הפריט לא ממתין לעמדה מהסוג הזה. התחל אותו בעמדה של השלב הנוכחי שלו.",
    { code: "WRONG_STATION" },
  );
}

/**
 * A waiting item (a box: with its items) is in test at the station; the station is active.
 * Only an item waiting for THIS station: a research station takes an item waiting for research,
 * any other station a queued item whose current route step is the station's type — the queue rule
 * (queue-rule.ts) — so a scan at the wrong station never moves an item between the research flow
 * and its route. Anything else: 409, nothing written.
 */
export async function startTest({ itemId, stationId, actor }: StartRelease): Promise<StartedRow> {
  const now = new Date();
  const started = await prisma.$transaction(async (tx) => {
    const station = await stationOf(tx, stationId);
    const [row] = await tx.$queryRaw<{
      item_id: bigint;
      current_status: number;
      processing_start_time: Date | null;
      test_station_id: number | null;
      current_route_step: number;
    }[]>`
      UPDATE item_routes ir
      SET current_status = ${station.inTest},
          processing_start_time = ${now}::timestamp,
          test_station_id = ${stationId}
      WHERE ir.item_id = ${itemId}
        AND ir.current_status = ${station.waiting}
        AND ir.finished_at IS NULL
        AND (${station.isResearch}::boolean OR EXISTS (
              SELECT 1 FROM testing_routes tr
               WHERE tr.item_type_id = ir.item_type_id AND tr.route_number = ir.route_number
                 AND tr.route_steps[ir.current_route_step] = ${station.typeId}))
      RETURNING ir.item_id, ir.current_status, ir.processing_start_time, ir.test_station_id, ir.current_route_step
    `;
    if (!row) await refuseStart(tx, itemId, station);

    await tx.test_stations.update({
      where: { test_station_id: stationId },
      data: { status: StationStatus.Active },
    });

    // Call site #2 (§4.5), in the SAME transaction as the item_routes UPDATE (§4.8). The station is
    // the updated row's, not the body's; occurred_at is the DB's.
    await recordTransition(tx, {
      key: { actionId: actor.actionId },
      itemId,
      toState: station.isResearch ? "in_research" : "testing",
      stepNo: row.current_route_step,
      stationId: row.test_station_id,
      stationTypeId: station.typeId,
      workerId: actor.workerId,
      workerName: actor.workerName,
      reason: "test_started",
    });

    const startedPackageItems = (await movesAsGroup(tx, itemId, station))
      ? await startGroup(tx, { packageId: itemId, stationId, stationTypeId: station.typeId, actor }, now)
      : [];
    return { row, startedPackageItems };
  });

  const { row, startedPackageItems } = started;
  return {
    item_id: row.item_id.toString(),
    current_status: row.current_status,
    processing_start_time: row.processing_start_time ? new Date(row.processing_start_time).toISOString() : null,
    test_station_id: row.test_station_id,
    current_route_step: row.current_route_step,
    startedPackageItems,
  };
}

/**
 * A test started but abandoned before a result (the window closed or cancelled) goes back to
 * waiting; the station is free again. No-op if the item already moved on (a result submitted in
 * the same moment the client sent this): the WHERE only matches the in-test / in-research row,
 * and only at the station asking — a stale window at another station frees neither the item nor
 * its own station (the station that holds the item stays active).
 */
export async function releaseTest({ itemId, stationId, actor }: StartRelease): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const station = await stationOf(tx, stationId);
    const released = await tx.$queryRaw<{ item_id: bigint; current_route_step: number }[]>`
      UPDATE item_routes
      SET current_status = ${station.waiting},
          processing_start_time = NULL,
          queue_start_time = NOW()
      WHERE item_id = ${itemId}
        AND current_status = ${station.inTest}
        AND test_station_id = ${stationId}
      RETURNING item_id, current_route_step
    `;
    if (released.length === 0) return;

    await tx.test_stations.update({
      where: { test_station_id: stationId },
      data: { status: StationStatus.Free },
    });

    // Call site #3 (§4.5), in the SAME transaction as the UPDATE (§4.8). A queued interval's
    // station_type_id is the type the item still waits for; queued_research carries NULL by
    // definition (§3.6); station_id is NULL for waiting states. The worker is on the event for the
    // audit trail: isi_apply_one leaves entered_by_worker_* NULL on a waiting interval.
    await recordTransition(tx, {
      key: { actionId: actor.actionId },
      itemId,
      toState: station.isResearch ? "queued_research" : "queued",
      stepNo: released[0].current_route_step,
      stationTypeId: station.isResearch ? null : station.typeId,
      workerId: actor.workerId,
      workerName: actor.workerName,
      reason: "released_by_user",
    });

    if (await movesAsGroup(tx, itemId, station)) {
      await releaseGroup(tx, { packageId: itemId, stationId, stationTypeId: station.typeId, actor });
    }
  });
}
