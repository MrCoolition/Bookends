import type { AdminBootstrap } from "../admin/contracts";
import { isEngagementDate } from "../admin/engagement";
import { byName, compareNames } from "../alphabetical";
import type { PlanningCommitment } from "../forecast/types";

export type ClosingPerson = {
  resourceId: string;
  name: string;
  rollOff: string;
  nextDay: string;
  status: "open" | "partial" | "covered" | "later";
  nextStart: string | null;
  committedPercent: number;
  targetPercent: number;
  evidence: "commitment" | "planned";
};

export type ClosingBookend = {
  missionId: string;
  missionName: string;
  clientName: string;
  start: string;
  end: string;
  daysLeft: number;
  source: "signed" | "direct" | "commitment";
  people: ClosingPerson[];
  needsPlacement: number;
};

type Window = Pick<PlanningCommitment, "start" | "end" | "allocationPercent">;
const day = 86_400_000;
const toTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

function allocationOn(windows: Window[], date: string) {
  return windows.reduce((sum, window) => window.start <= date && date <= window.end ? sum + window.allocationPercent : sum, 0);
}

function append<Key, Value>(groups: Map<Key, Value[]>, key: Key, value: Value) {
  const list = groups.get(key);
  if (list) list.push(value);
  else groups.set(key, [value]);
}

/** End dates are inclusive. Selections describe the proposed lineup. Only
 * actual, engagement-linked commitments can cover someone's next placement. */
export function closingBookends(data: AdminBootstrap, asOf: string, horizonDays = 90): ClosingBookend[] {
  if (!isEngagementDate(asOf) || !Number.isFinite(horizonDays) || horizonDays < 0) return [];
  const clients = new Map(data.clients.filter(client => client.active).map(client => [client.id, client.name]));
  const people = new Map(data.resources.filter(person => person.active).map(person => [person.id, person]));
  const eligible = data.missions.filter(mission => mission.active && clients.has(mission.clientId) && mission.engagement && !mission.engagement.pipeline && mission.engagement.status !== "complete");
  const eligibleIds = new Set(eligible.map(mission => mission.id));
  const byMission = new Map<string, PlanningCommitment[]>();
  const byPerson = new Map<string, PlanningCommitment[]>();
  for (const booking of data.forecast?.commitments ?? []) {
    if (!booking.missionId || !eligibleIds.has(booking.missionId) || !people.has(booking.resourceId)) continue;
    append(byMission, booking.missionId, booking);
    append(byPerson, booking.resourceId, booking);
  }

  const result: ClosingBookend[] = [];
  for (const mission of eligible) {
    const plan = mission.engagement!;
    const daysLeft = (toTime(plan.end) - toTime(asOf)) / day;
    if (plan.start > asOf || daysLeft < 0 || daysLeft > horizonDays) continue;
    const commitments = new Map<string, Window[]>();
    for (const booking of byMission.get(mission.id) ?? []) {
      if (booking.end >= plan.start && booking.start <= plan.end) append(commitments, booking.resourceId, booking);
    }
    if (plan.status !== "signed" && plan.source !== "direct" && !commitments.size) continue;
    const selections = new Map<string, Window[]>();
    for (const role of plan.roles) {
      for (const resourceId of role.selectedResourceIds ?? []) append(selections, resourceId, role);
    }
    const crew: ClosingPerson[] = [];
    for (const resourceId of new Set([...commitments.keys(), ...selections.keys()])) {
      const person = people.get(resourceId);
      if (!person) continue;
      // An explicit commitment takes precedence over a proposed selection.
      const windows = commitments.get(resourceId) ?? selections.get(resourceId)!;
      const last = windows.reduce((latest, window) => window.end > latest ? window.end : latest, "");
      const rollOff = last < plan.end ? last : plan.end;
      if (rollOff < asOf) continue;
      const nextDay = new Date(toTime(rollOff) + day).toISOString().split("T")[0];
      const allBookings = byPerson.get(resourceId) ?? [];
      const otherBookings = allBookings.filter(booking => booking.missionId !== mission.id);
      // Include continuing work on both sides. An unchanged 50% parallel
      // booking cannot replace the other 50% that ends on this engagement.
      const targetPercent = Math.min(100, allocationOn(windows, rollOff) + allocationOn(otherBookings, rollOff));
      const committedPercent = Math.min(100, allocationOn(allBookings, nextDay));
      const nextStart = allBookings.reduce<string | null>((first, booking) =>
        booking.start > nextDay && (!first || booking.start < first) ? booking.start : first, null);
      const covered = committedPercent + 0.000001 >= targetPercent;
      const status = covered ? "covered" : committedPercent > 0 ? "partial" : nextStart ? "later" : "open";
      crew.push({ resourceId, name: person.name, rollOff, nextDay, status, nextStart, committedPercent, targetPercent, evidence: commitments.has(resourceId) ? "commitment" : "planned" });
    }
    crew.sort((a, b) => byName({ name: a.name, id: a.resourceId }, { name: b.name, id: b.resourceId }));
    result.push({ missionId: mission.id, missionName: mission.name, clientName: clients.get(mission.clientId)!, start: plan.start, end: plan.end, daysLeft,
      source: plan.status === "signed" ? "signed" : plan.source === "direct" ? "direct" : "commitment", people: crew, needsPlacement: crew.filter(person => person.status !== "covered").length });
  }
  return result.sort((a, b) => a.daysLeft - b.daysLeft || compareNames(a.clientName, b.clientName) || compareNames(a.missionName, b.missionName) || a.missionId.localeCompare(b.missionId));
}
