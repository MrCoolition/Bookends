import { compareNames } from "../alphabetical";
import type { AdminBootstrap, AdminClient, AdminMission } from "../admin/contracts";
import { isEngagementDate, type EngagementPlan } from "../admin/engagement";
import type { PlanningCommitment } from "../forecast/types";
import { assessEngagementBookends } from "../scheduling/engagement-bookends";
import { closingBookends } from "./closing-bookends";

const DAY = 86_400_000;
const day = (date: string) => Date.parse(date + "T00:00:00Z") / DAY;
const iso = (value: number) => new Date(value * DAY).toISOString().slice(0, 10);

export function shiftPortfolioMonth(date: string, offset: number): string {
  const month = new Date(date.slice(0, 7) + "-01T00:00:00Z");
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 10);
}

export type PortfolioPerson = {
  id: string; name: string; end: string; evidence: "booked" | "proposed";
  nextMissionId: string | null; nextName: string | null; nextStart: string | null; nextPercent: number | null; gapDays: number | null;
  possibleNextMissionId: string | null; possibleNextName: string | null; possibleNextStart: string | null; possibleNextKind: "potential" | "planned" | null;
  possibleEligibleStart: string | null; possibleTimingStatus: "clear" | "delayed" | "blocked" | null;
  coverage: "covered" | "partial" | "later" | "open"; coveredPercent: number; targetPercent: number;
};
export type PortfolioTiming = { phase: "start" | "end"; roleName: string; requested: string; aligned: string | null; label: string };
export type PortfolioRow = {
  id: string; name: string; clientName: string; start: string; end: string;
  kind: "signed" | "delivery" | "planned" | "potential" | "completed"; demo: boolean; extensionOf?: string;
  left: number; width: number; startsInView: boolean; endsInView: boolean;
  roles: string[]; people: PortfolioPerson[]; timing: PortfolioTiming[]; closing: boolean;
};
type Project = AdminMission & { engagement: EngagementPlan };
type Assignment = { missionId: string; name: string; resourceId: string; start: string; end: string; percent: number; booked: boolean; potential: boolean };

function assignmentIndex(projects: Project[], commitments: PlanningCommitment[], activePeople: Set<string>) {
  const byMission = new Map<string, Map<string, Assignment[]>>();
  const byPerson = new Map<string, Assignment[]>();
  const projectById = new Map(projects.map(project => [project.id, project]));
  function add(item: Assignment) {
    if (!activePeople.has(item.resourceId) || item.start > item.end) return;
    const crew = byMission.get(item.missionId) ?? new Map<string, Assignment[]>();
    const seats = crew.get(item.resourceId) ?? [];
    seats.push(item);
    crew.set(item.resourceId, seats);
    byMission.set(item.missionId, crew);
    if (projectById.get(item.missionId)?.engagement.status === "complete") return;
    const assignments = byPerson.get(item.resourceId) ?? [];
    assignments.push(item);
    byPerson.set(item.resourceId, assignments);
  }
  for (const booking of commitments) {
    const project = booking.missionId && projectById.get(booking.missionId);
    if (!project || project.engagement.pipeline) continue;
    // A project timeline only shows work within that engagement's own dates.
    const start = booking.start < project.engagement.start ? project.engagement.start : booking.start;
    const end = booking.end > project.engagement.end ? project.engagement.end : booking.end;
    add({ missionId: project.id, name: project.name, resourceId: booking.resourceId, start, end, percent: booking.allocationPercent, booked: true, potential: false });
  }
  for (const project of projects) {
    for (const role of project.engagement.roles) {
      for (const resourceId of role.selectedResourceIds ?? []) {
        add({ missionId: project.id, name: project.name, resourceId, start: role.start, end: role.end, percent: role.allocationPercent, booked: false, potential: Boolean(project.engagement.pipeline) });
      }
    }
  }
  return { byMission, byPerson };
}

function percentOn(seats: Assignment[], date: string) {
  return seats.reduce((sum, seat) => seat.start <= date && seat.end >= date ? sum + seat.percent : sum, 0);
}

function personDetail(id: string, name: string, seats: Assignment[], allAssignments: Assignment[], includePotential: boolean,
  timingByProject: Map<string, PortfolioTiming[]>): PortfolioPerson {
  const bookings = seats.filter(seat => seat.booked);
  const current = bookings.length ? bookings : seats;
  const end = current.reduce((latest, seat) => latest > seat.end ? latest : seat.end, "");
  const followingDay = iso(day(end) + 1);
  const others = allAssignments.filter(seat => seat.missionId !== seats[0].missionId && (includePotential || !seat.potential));
  const otherBookings = others.filter(seat => seat.booked);
  const next = others.filter(seat => seat.end >= followingDay);
  next.sort((a, b) => a.start.localeCompare(b.start) || compareNames(a.name, b.name) || a.missionId.localeCompare(b.missionId));
  const booked = next.find(seat => seat.booked);
  const bookedIds = new Set(next.filter(seat => seat.booked).map(seat => seat.missionId));
  const possible = next.find(seat => !seat.booked && !bookedIds.has(seat.missionId));
  const intake = possible && timingByProject.get(possible.missionId)?.find(item => item.phase === "start" && item.requested === possible.start);
  const firstDay = booked && (booked.start > followingDay ? booked.start : followingDay);
  const nextPercent = booked && firstDay ? next.reduce((sum, seat) =>
    seat.booked && seat.missionId === booked.missionId && seat.start <= firstDay && seat.end >= firstDay ? sum + seat.percent : sum, 0) : null;
  const targetPercent = Math.min(100, percentOn(current, end) + percentOn(otherBookings, end));
  const coveredPercent = Math.min(100, percentOn(otherBookings, followingDay));
  const coverage = coveredPercent + 0.000001 >= targetPercent ? "covered" : coveredPercent > 0 ? "partial" : booked ? "later" : "open";
  return { id, name, end, evidence: bookings.length ? "booked" : "proposed",
    targetPercent, coveredPercent, coverage,
    nextMissionId: booked?.missionId ?? null, nextName: booked?.name ?? null, nextStart: booked?.start ?? null, nextPercent,
    gapDays: booked ? Math.max(0, day(booked.start) - day(end) - 1) : null,
    possibleNextMissionId: possible?.missionId ?? null, possibleNextName: possible?.name ?? null, possibleNextStart: possible?.start ?? null,
    possibleNextKind: possible ? possible.potential ? "potential" : "planned" : null,
    possibleEligibleStart: intake?.aligned ?? null, possibleTimingStatus: !intake ? null : !intake.aligned ? "blocked" : intake.aligned === intake.requested ? "clear" : "delayed" };
}

function clientTiming(client: AdminClient, plan: EngagementPlan, today: string): PortfolioTiming[] {
  if (plan.status === "complete" || plan.end < today) return [];
  const close = plan.pipeline?.expectedClose;
  const readyOn = close && close > today ? close : today;
  const timing: PortfolioTiming[] = [];
  for (const role of assessEngagementBookends(client, plan, readyOn)) {
    for (const phase of ["start", "end"] as const) {
      const check = role[phase];
      const rules = check.checks.filter(rule => rule.enforcement === "required");
      if (check.requestedDate < today || (!rules.length && check.status !== "blocked")) continue;
      timing.push({ phase, roleName: role.roleName, requested: check.requestedDate, aligned: check.eligibleDate,
        label: rules.map(rule => rule.name).join(", ") || "Review client windows" });
    }
  }
  return timing;
}

/** A single UTC calendar scale. Dates are inclusive, so a one-day engagement
 * and the last day of each visible month each occupy their full calendar day. */
export function portfolioTimeline(data: AdminBootstrap, today: string, firstMonth: string, monthCount: number, includePotential = true) {
  const start = shiftPortfolioMonth(firstMonth, 0);
  const count = Number.isFinite(monthCount) ? Math.max(1, Math.min(36, Math.trunc(monthCount))) : 6;
  const firstDay = day(start), afterLast = day(shiftPortfolioMonth(start, count));
  const end = iso(afterLast - 1);
  const pct = (days: number) => 100 * days / (afterLast - firstDay);
  const months = Array.from({ length: count }, (_, index) => {
    const date = shiftPortfolioMonth(start, index);
    return { date, left: pct(day(date) - firstDay), width: pct(day(shiftPortfolioMonth(date, 1)) - day(date)) };
  });
  const clients = new Map(data.clients.filter(client => client.active).map(client => [client.id, client]));
  const names = new Map(data.resources.filter(person => person.active).map(person => [person.id, person.name]));
  const projects = data.missions.filter((item): item is Project => Boolean(item.active && clients.has(item.clientId) && item.engagement &&
    isEngagementDate(item.engagement.start) && isEngagementDate(item.engagement.end) && item.engagement.pipeline?.stage !== "lost"));
  const { byMission, byPerson } = assignmentIndex(projects, data.forecast?.commitments ?? [], new Set(names.keys()));
  // An engagement outside the visible months can still be the next landing.
  // Evaluate each client's required windows once for that project.
  const timingByProject = new Map(projects.filter(project => includePotential || !project.engagement.pipeline)
    .map(project => [project.id, clientTiming(clients.get(project.clientId)!, project.engagement, today)]));
  const closingIds = new Set(closingBookends(data, today).map(item => item.missionId));
  const rows: PortfolioRow[] = [];
  for (const project of projects) {
    const plan = project.engagement;
    if (plan.start > end || plan.end < start || (!includePotential && plan.pipeline)) continue;
    const client = clients.get(project.clientId)!;
    const crew = byMission.get(project.id);
    const people = Array.from(crew ?? [], ([id, seats]) => personDetail(id, names.get(id)!, seats, byPerson.get(id) ?? [], includePotential, timingByProject))
      .sort((a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id));
    const clippedStart = Math.max(firstDay, day(plan.start));
    const clippedEnd = Math.min(afterLast, day(plan.end) + 1);
    rows.push({ id: project.id, name: project.name, clientName: client.name, start: plan.start, end: plan.end,
      kind: plan.status === "complete" ? "completed" : plan.pipeline ? "potential" : plan.status === "signed" ? "signed" : people.some(person => person.evidence === "booked") ? "delivery" : "planned",
      demo: /\(demo\)\s*$/i.test(project.name), extensionOf: plan.extensionOf, closing: closingIds.has(project.id),
      left: pct(clippedStart - firstDay), width: pct(clippedEnd - clippedStart), startsInView: plan.start >= start, endsInView: plan.end <= end,
      roles: [...new Set(plan.roles.map(role => role.name))].sort(compareNames), people, timing: timingByProject.get(project.id) ?? [] });
  }
  rows.sort((a, b) => compareNames(a.clientName, b.clientName) || compareNames(a.name, b.name) || a.id.localeCompare(b.id));
  return { start, end, months, todayLeft: today >= start && today <= end ? pct(day(today) - firstDay) : null, rows };
}
