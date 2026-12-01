import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalAdminStore } from "../lib/admin/local";
import type { AdminMission } from "../lib/admin/contracts";
import type { EngagementPlan } from "../lib/admin/engagement";
import { emptyForecast, type PlanningCommitment } from "../lib/forecast/types";
import { closingBookends } from "../lib/studio/closing-bookends";

const start = "2026-08-01", end = "2026-12-31", today = "2026-12-01";
function mission(id: string, overrides: Partial<EngagementPlan> = {}): AdminMission {
  return { id, name: id, clientId: "client", active: true, revision: 1, engagement: { version: 1, source: "direct", status: "draft", sowReference: "", signedOn: null, outcomes: "", start, end,
    roles: [{ id: "role", name: "Delivery", headcount: 3, skills: [], responsibilities: "", allocationPercent: 100, start, end, selectedResourceIds: ["a", "b", "c"] }], ...overrides } };
}

function fixture() {
  const { data } = createLocalAdminStore();
  data.clients.push({ id: "client", name: "Client", code: "C", active: true, revision: 1, contactEmail: "", contactName: "", notes: "" });
  for (const id of ["c", "b", "a"]) data.resources.push({ id, name: id.toUpperCase(), active: true, revision: 1, home: "", ownerId: "" });
  data.missions.push(mission("current"), mission("next", { end: "2027-06-30" }));
  data.forecast = emptyForecast();
  return data;
}

function booking(resourceId: string, missionId: string | null, start: string, end: string, allocationPercent = 100): PlanningCommitment {
  return { id: `${resourceId}-${missionId}-${start}`, name: "Commitment", resourceId, missionId, start, end, allocationPercent };
}

test("an active engagement prompts extension review with an inclusive countdown and one row per active person", () => {
  const data = fixture();
  const current = data.missions[0].engagement!;
  current.roles.push({ ...current.roles[0], id: "prior", end: "2026-11-20" });
  data.resources[0].active = false;
  const [closing] = closingBookends(data, today);
  assert.equal(closing.daysLeft, 30);
  assert.equal(closing.needsPlacement, 2);
  assert.deepEqual(closing.people.map(person => [person.name, person.nextDay, person.evidence, person.status]), [["A", "2027-01-01", "planned", "open"], ["B", "2027-01-01", "planned", "open"]]);
  assert.equal(closingBookends(data, today, 29).length, 0);
  assert.equal(closingBookends(data, end, 0)[0].daysLeft, 0);
  assert.equal(closingBookends(data, "2027-01-01").length, 0);
});

test("counts recorded partial coverage, a delayed start and an overlapping full handoff separately", () => {
  const data = fixture();
  data.forecast!.commitments = [booking("a", "current", start, end, 50), booking("a", "next", start, "2027-06-30", 50), booking("b", "next", "2027-01-05", "2027-06-30"), booking("c", "next", "2026-12-30", "2027-06-30")];
  const [closing] = closingBookends(data, today);
  assert.equal(closing.needsPlacement, 2);
  assert.deepEqual(closing.people.map(person => [person.name, person.committedPercent, person.targetPercent, person.status, person.nextStart]), [
    ["A", 50, 100, "partial", null], ["B", 0, 100, "later", "2027-01-05"], ["C", 100, 100, "covered", null],
  ]);
});

test("uses recorded individual roll-offs; leave, proposed future selections and archived work cannot hide an open placement", () => {
  const data = fixture();
  data.missions.push({ ...mission("archive"), active: false }, mission("pipeline", { source: "sow", pipeline: { stage: "proposal", confidence: 90, expectedClose: null } }), mission("complete", { status: "complete" }));
  data.forecast!.commitments = [booking("a", "current", start, "2026-12-15"), booking("b", "current", start, "2026-11-30"), booking("a", null, "2026-12-16", "2027-01-31"), booking("a", "archive", "2026-12-16", "2027-01-31"), booking("c", "pipeline", "2027-01-01", "2027-03-31")];
  const rows = closingBookends(data, today);
  assert.deepEqual(rows.map(row => row.missionId), ["current"]);
  assert.deepEqual(rows[0].people.map(person => [person.name, person.rollOff, person.status, person.evidence]), [["A", "2026-12-15", "open", "commitment"], ["C", end, "open", "planned"]]);
  data.clients[0].active = false;
  assert.equal(closingBookends(data, today).length, 0);
});
