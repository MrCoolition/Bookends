import assert from "node:assert/strict";
import { test } from "node:test";
import type { AdminMission } from "../lib/admin/contracts";
import { createLocalAdminStore } from "../lib/admin/local";
import { emptyForecast } from "../lib/forecast/types";
import { portfolioTimeline, shiftPortfolioMonth } from "../lib/studio/portfolio-timeline";

function mission(id: string, start: string, end: string, people: string[] = []): AdminMission {
  return { id, name: id, clientId: "north", active: true, revision: 1, engagement: {
    version: 1, source: "direct", status: "draft", start, end, signedOn: null, sowReference: "", outcomes: "",
    roles: [{ id: id + "-role", name: "Engineer", start, end, allocationPercent: 100, headcount: Math.max(1, people.length),
      responsibilities: "", skills: [], selectedResourceIds: people }],
  } };
}

function fixture(...missions: AdminMission[]) {
  const { data } = createLocalAdminStore();
  data.clients = [{ id: "north", name: "North", code: "N", revision: 1, active: true, notes: "", contactName: "", contactEmail: "" }];
  data.resources = ["Alex", "Casey", "Jules"].map(name => ({ id: name, name, home: "", ownerId: "", active: true, revision: 1 }));
  data.missions = missions;
  data.forecast = emptyForecast();
  return data;
}

test("inclusive portfolio bars share an exact calendar scale across year and leap-month boundaries", () => {
  const data = fixture(mission("Left edge", "2023-10-01", "2023-12-01"), mission("Right edge", "2024-02-29", "2024-05-01"),
    mission("Outside", "2024-03-01", "2024-03-31"));
  const view = portfolioTimeline(data, "2024-01-01", "2023-12-18", 3);
  assert.deepEqual(view.months.map(month => month.date), ["2023-12-01", "2024-01-01", "2024-02-01"]);
  assert.equal(shiftPortfolioMonth("2024-03-31", -1), "2024-02-01");
  assert.equal(view.todayLeft, 3100 / 91);
  assert.deepEqual(view.rows.map(row => [row.left, row.width, row.startsInView, row.endsInView]), [
    [0, 100 / 91, false, true], [9000 / 91, 100 / 91, true, false],
  ]);
});

test("individual handoffs distinguish booked partial and delayed coverage from proposed people on another opportunity", () => {
  const current = mission("Discovery", "2026-12-01", "2027-01-17", ["Alex", "Casey", "Jules"]);
  const later = mission("Delivery (Demo)", "2027-01-18", "2027-04-30", ["Alex", "Casey"]);
  const potential = mission("Expansion", "2027-01-22", "2027-06-30", ["Jules"]);
  Object.assign(potential.engagement!, { source: "sow", pipeline: { stage: "qualified", confidence: 70, expectedClose: null } });
  const lost = structuredClone(potential);
  lost.id = "Lost";
  lost.engagement!.pipeline!.stage = "lost";
  const data = fixture(current, later, potential, lost);
  for (const [resourceId, start, percent] of [["Alex", "2027-01-18", 60], ["Casey", "2027-02-01", 100]] as const) {
    data.forecast!.commitments.push({ id: resourceId, resourceId, missionId: later.id, name: later.name, start, end: "2027-04-30", allocationPercent: percent });
  }
  const visible = portfolioTimeline(data, "2026-12-01", "2026-12-01", 2).rows;
  assert.equal(visible.length, 3);
  assert.deepEqual(visible.map(row => [row.name, row.kind, row.demo]), [["Delivery (Demo)", "delivery", true], ["Discovery", "planned", false], ["Expansion", "potential", false]]);
  const [alex, casey, jules] = visible.find(row => row.name === "Discovery")!.people;
  assert.deepEqual([alex.nextName, alex.nextPercent, alex.gapDays, alex.coverage], ["Delivery (Demo)", 60, 0, "partial"]);
  assert.deepEqual([casey.nextStart, casey.nextPercent, casey.gapDays], ["2027-02-01", 100, 14]);
  assert.deepEqual([jules.nextName, jules.nextPercent, jules.possibleNextName, jules.possibleNextStart], [null, null, "Expansion", "2027-01-22"]);
  const bookedOnly = portfolioTimeline(data, "2026-12-01", "2026-12-01", 2, false);
  assert.equal(bookedOnly.rows.some(row => row.kind === "potential"), false);
  assert.equal(bookedOnly.rows.find(row => row.name === "Discovery")!.people[2].possibleNextName, null);
});

test("required client onboarding shifts the eligible date while the requested project bar stays put", () => {
  const next = mission("Analytics", "2027-01-05", "2027-05-01", ["Alex"]);
  Object.assign(next.engagement!, { source: "sow", pipeline: { stage: "proposal", confidence: 70, expectedClose: null } });
  const data = fixture(mission("Research", "2026-10-01", "2026-12-31", ["Alex"]), next);
  data.clients[0].bookends = [{ id: "7df95e2f-6160-4ea9-b517-3f6b32d1f31b", name: "Fortnightly intake", purpose: "onboarding", enforcement: "required", phase: "start",
    cadence: "weeks", every: 2, anchorDate: "2027-01-04", noticeDays: 0, windowDays: 1, active: true, notes: "", until: null }];
  const [row] = portfolioTimeline(data, "2026-12-01", "2027-01-01", 6).rows;
  assert.equal(row.start, "2027-01-05");
  assert.deepEqual(row.timing, [{ phase: "start", roleName: "Engineer", requested: "2027-01-05", aligned: "2027-01-18", label: "Fortnightly intake" }]);
  // The receiving project falls outside this view, but the handoff still
  // distinguishes the requested date from the earliest eligible entry.
  const person = portfolioTimeline(data, "2026-12-01", "2026-12-01", 1).rows[0].people[0];
  assert.deepEqual([person.nextMissionId, person.possibleNextMissionId, person.possibleNextStart, person.possibleEligibleStart, person.possibleTimingStatus],
    [null, "Analytics", "2027-01-05", "2027-01-18", "delayed"]);
});
