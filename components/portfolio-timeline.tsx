"use client";

import { Fragment, useMemo, useState, type CSSProperties } from "react";
import { ArrowRight, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Diamond, Flag, UsersRound } from "lucide-react";
import type { AdminBootstrap } from "@/lib/admin/contracts";
import { portfolioTimeline, shiftPortfolioMonth, type PortfolioPerson, type PortfolioRow } from "@/lib/studio/portfolio-timeline";
import styles from "./portfolio-timeline.module.css";

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const period = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const stamp = (date: string) => Date.parse(date + "T00:00:00Z");
const dateLabel = (value: string) => longDate.format(stamp(value));
const dayMs = 86_400_000;
const kindLabel = { signed: "Signed SOW", delivery: "Booked team", planned: "Team plan", potential: "Potential SOW", completed: "Completed" } as const;
const typeColor = (row: PortfolioRow) => row.kind === "potential" ? "potential" : row.kind === "planned" ? "planned" : row.kind === "completed" ? "completed" : "delivery";
const displayName = (name: string) => name.replace(/\s*\(demo\)\s*$/i, "");

function rowSignal(row: PortfolioRow) {
  const delayed = row.timing.find(item => item.aligned !== item.requested);
  if (delayed) return delayed.aligned ? `${Math.round((stamp(delayed.aligned) - stamp(delayed.requested)) / dayMs)}-day wait · ${shortDate.format(stamp(delayed.aligned))}` : "Client window unresolved";
  if (row.kind === "potential") return row.people.length ? `${row.people.length} proposed` : "Proposed work";
  if (row.kind === "completed") return "Completed";
  const crew = row.people.filter(person => person.evidence === "booked");
  const open = crew.filter(person => person.coverage === "open").length;
  const covered = crew.filter(person => person.coverage === "covered").length;
  const partial = crew.filter(person => person.coverage === "partial").length;
  const later = crew.filter(person => person.coverage === "later").length;
  return [
    open && `${open} to place`, later && `${later} ${later === 1 ? "gap" : "gaps"}`,
    partial && `${partial} partially covered`, covered && `${covered} ${covered === 1 ? "handoff" : "handoffs"}`,
  ].filter(Boolean).join(" · ");
}

function dateRange(start: string, end: string) {
  return `${(start.slice(0, 4) === end.slice(0, 4) ? shortDate : longDate).format(stamp(start))} – ${dateLabel(end)}`;
}

function firstMonth(data: AdminBootstrap, today: string, focus?: string) {
  const plan = data.missions.find(mission => mission.id === focus)?.engagement;
  if (plan && (plan.end < today || plan.start >= shiftPortfolioMonth(today, 6))) return shiftPortfolioMonth(plan.start, 0);
  return shiftPortfolioMonth(today, 0);
}

type HandoffLane = {
  person: string;
  id: string;
  rollOff: string;
  boundary: number;
  arrival: number;
  eligible: number | null;
  destination: string;
  dates: string;
  label: string;
  kind: "covered" | "gap" | "proposed";
};

function handoffLanes(person: PortfolioPerson): HandoffLane[] {
  // The inclusive last working day and a seamless next-day start share an edge.
  const boundary = stamp(person.end) + dayMs;
  const lanes: HandoffLane[] = [];
  const common = { person: displayName(person.name), rollOff: person.end, boundary };
  if (person.nextStart && person.nextName) {
    const arrival = Math.max(boundary, stamp(person.nextStart));
    const days = (arrival - boundary) / dayMs;
    const label = days ? `${days}-day gap` : person.coverage === "partial" ? "Partial coverage" : person.nextStart <= person.end ? "Continuing booking" : "Next-day handoff";
    lanes.push({ ...common, id: person.id + "-booked", arrival, eligible: null, destination: displayName(person.nextName),
      dates: shortDate.format(arrival), label, kind: days ? "gap" : "covered" });
  }
  if (person.possibleNextStart && person.possibleNextName) {
    const arrival = stamp(person.possibleNextStart);
    const eligible = person.possibleTimingStatus === "delayed" && person.possibleEligibleStart ? stamp(person.possibleEligibleStart) : null;
    const target = person.possibleNextKind === "potential" ? "Potential start" : "Planned start";
    const dates = eligible ? `${shortDate.format(arrival)} requested → ${shortDate.format(eligible)} intake` : `${shortDate.format(arrival)} proposed`;
    lanes.push({ ...common, id: person.id + "-potential", arrival, eligible, destination: displayName(person.possibleNextName),
      dates, label: eligible ? "Pending client intake" : person.possibleTimingStatus === "blocked" ? "Intake unresolved" : target, kind: "proposed" });
  }
  return lanes;
}

type TimelineView = ReturnType<typeof portfolioTimeline>;

function TeamLanes({ row, view }: { row: PortfolioRow; view: TimelineView }) {
  const start = stamp(view.start), end = stamp(view.end) + dayMs;
  const lanes = row.people.flatMap(handoffLanes).filter(lane =>
    Math.min(lane.boundary, lane.arrival) < end && Math.max(lane.boundary, lane.arrival, lane.eligible ?? -Infinity) >= start);
  const [expanded, setExpanded] = useState(() => lanes.length <= 3);
  if (!lanes.length) return null;
  const pct = (value: number) => Math.min(100, Math.max(0, (value - start) * 100 / (end - start)));
  const contains = (value: number) => value >= start && value < end;
  function interval(a: number, b: number) {
    const low = Math.min(a,b), high = Math.max(a,b);
    return { left: pct(low) + "%", width: Math.max(0, pct(high) - pct(low)) + "%" };
  }
  return <div className={styles.lanes}>
    <label className={styles.laneToggle}><input type="checkbox" checked={expanded} onChange={event => setExpanded(event.target.checked)}/>Show team handoffs <span>{lanes.length}</span></label>
    {expanded && lanes.map(lane => {
      const lastMark = Math.max(lane.arrival, lane.eligible ?? -Infinity, lane.boundary);
      return <div className={styles.lane} data-kind={lane.kind} key={lane.id}>
        <div className={styles.laneIdentity}>
          <strong>{lane.person}</strong><small>{lane.destination}</small>
        </div>
        <div className={styles.laneTrack} role="img" aria-label={`${lane.person}, rolls off ${dateLabel(lane.rollOff)}. ${lane.label}, ${lane.destination}, ${lane.dates}.`}>
          {view.months.map(tick => <i className={styles.gridline} key={tick.date} style={{left:tick.left+"%"}}/>)}
          {view.todayLeft !== null && <i className={styles.todayLine} style={{left:view.todayLeft+"%"}}/>}
          {lane.arrival !== lane.boundary && <span className={styles.laneInterval} style={interval(lane.arrival, lane.boundary)}/>}
          {lane.eligible !== null && <span className={styles.intakeInterval} style={interval(lane.arrival, lane.eligible)}/>}
          {contains(lane.boundary) && lane.arrival !== lane.boundary && <i className={styles.rollOffPin} style={{left:pct(lane.boundary)+"%"}} title={`Booked through ${dateLabel(lane.rollOff)}`}/>}
          {contains(lane.arrival) && <i className={styles.arrivalPin} style={{left:pct(lane.arrival)+"%"}} title={`${lane.kind === "proposed" ? "Proposed" : "Booked"} · ${dateLabel(new Date(lane.arrival).toISOString().slice(0,10))}`}/>}
          {lane.eligible !== null && contains(lane.eligible) && <i className={styles.intakePin} style={{left:pct(lane.eligible)+"%"}} title={`Client intake · ${shortDate.format(lane.eligible)}`}/>}
          <span className={styles.laneText} style={{left:`clamp(4px, calc(${pct(lastMark)}% + 9px), calc(100% - 170px))`}}>
            <strong>{lane.label}</strong><small>{lane.dates}</small>
          </span>
        </div>
      </div>;
    })}
  </div>;
}

function EngagementDetail({ row }: { row: PortfolioRow }) {
  const href = row.kind === "potential" ? `/pipeline?opportunity=${row.id}` : `/studio?engagement=${row.id}`;
  return <article className={styles.detail} aria-label="Selected engagement">
    <div className={styles.overview}>
      <div className={styles.detailClient}>{displayName(row.clientName)}{row.demo && <span className={styles.demo}>Demo</span>}</div>
      <h2>{displayName(row.name)}</h2>
      <p className={styles.detailDates}><CalendarDays size={15}/>{dateRange(row.start, row.end)}</p>
      <p className={styles.roleList}>{row.roles.join(" · ")}</p>
      {row.closing && <a href={`/studio?closing=${row.id}`} className={styles.review}>Review extension &amp; placements <ArrowRight size={15}/></a>}
      <a href={href} className={styles.open}>{row.kind === "potential" ? "Open potential SOW" : "Open engagement"}<ArrowUpRight size={15}/></a>
    </div>
    <div className={styles.detailsBody}>
      {row.timing.length > 0 && <div className={styles.timing}>
        <h3><Diamond size={14}/>Client windows</h3>
        <ul>{row.timing.map((item, index) => <li key={index}>
          <strong>{item.roleName}</strong><span>{item.label} · {item.phase === "start" ? "Start" : "End"} requested {shortDate.format(stamp(item.requested))}
          {item.aligned && item.aligned !== item.requested ? ` → ${dateLabel(item.aligned)}` : item.aligned ? " · aligned" : " · no aligned date recorded"}</span>
        </li>)}</ul>
      </div>}
      <h3><UsersRound size={17}/>{row.kind === "potential" ? "Proposed team" : "Team handoffs"}</h3>
      {row.people.length ? <ul className={styles.handoffs}>{row.people.map(person => <li key={person.id}>
        <div><strong>{person.name}</strong><small>{person.evidence === "booked" ? "Booked" : "Proposed"} through {shortDate.format(stamp(person.end))}</small></div>
        <div className={styles.destination}>
          {person.nextName && person.nextStart ? <>
            <span className={styles.handoffState} data-tone={person.coverage !== "covered" ? "gap" : "booked"}>{person.coverage === "partial" ? `${person.coveredPercent}% of ${person.targetPercent}% covered` : person.gapDays ? `${person.gapDays}-day gap` : person.nextStart <= person.end ? "Continuing booking" : "Booked handoff"}</span>
            <span>{displayName(person.nextName)} · {shortDate.format(stamp(person.nextStart))}{person.nextPercent !== null ? ` · ${person.nextPercent}%` : ""}</span>
          </> : row.kind !== "potential" && <span className={styles.handoffState} data-tone="gap">No next booking</span>}
          {person.possibleNextName && person.possibleNextStart && <span className={styles.possible}>{person.possibleNextKind === "potential" ? "Potential" : "Planned"} · {person.possibleNextName} · {shortDate.format(stamp(person.possibleNextStart))}</span>}
          {row.kind === "potential" && !person.nextName && !person.possibleNextName && <span className={styles.possible}>Proposed placement</span>}
        </div>
      </li>)}</ul> : <p className={styles.noPeople}>No named team recorded.</p>}
    </div>
  </article>;
}

type Props = { data: AdminBootstrap; today: string; initialMissionId?: string };

export function PortfolioTimeline({ data, today, initialMissionId }: Props) {
  const [start, setStart] = useState(() => firstMonth(data, today, initialMissionId));
  const [months, setMonths] = useState(6);
  const [includePotential, setIncludePotential] = useState(true);
  const [selectedId, setSelectedId] = useState(initialMissionId);
  const view = useMemo(() => portfolioTimeline(data, today, start, months, includePotential), [data, today, start, months, includePotential]);
  const nextClosing = view.rows.reduce<PortfolioRow | undefined>((next, row) =>
    row.closing && (!next || row.end < next.end) ? row : next, undefined);
  const selected = view.rows.find(row => row.id === selectedId) ?? nextClosing ?? view.rows[0];
  const scenarios = selected?.kind === "potential" ? (data.forecast?.scenarios ?? []).filter(scenario =>
    scenario.selections.some(selection => selection.included && selection.missionId === selected.id)) : [];
  const savedScenario = scenarios.length === 1 ? scenarios[0] : undefined;
  const span = stamp(view.end) + dayMs - stamp(view.start);
  const datePosition = (date: string) => (stamp(date) - stamp(view.start)) * 100 / span;
  const shift = (by: number) => setStart(current => shiftPortfolioMonth(current, by));

  return <section className={styles.root} aria-labelledby="portfolio-title">
    <header className={styles.header}>
      <div><h1 id="portfolio-title">Portfolio timeline</h1><p>Compare engagement dates, client windows and team handoffs.</p></div>
      <label className={styles.toggle}><input type="checkbox" checked={includePotential} onChange={event => setIncludePotential(event.target.checked)}/><span aria-hidden="true"/>Show potential SOWs</label>
    </header>
    <div className={styles.chart}>
      <div className={styles.toolbar}>
        <div className={styles.range}><CalendarDays size={18}/><strong>{period.format(stamp(view.start))} <span>–</span> {period.format(stamp(view.end))}</strong></div>
        <div className={styles.controls}>
          <label className={styles.duration}><span className={styles.visuallyHidden}>Timeline horizon</span><select value={months} onChange={event => setMonths(Number(event.target.value))}>{[3,6,12].map(value => <option key={value} value={value}>{value} months</option>)}</select></label>
          <div className={styles.pager}>
            <button type="button" aria-label="Previous timeline period" onClick={() => shift(-months)}><ChevronLeft size={16}/></button>
            <button type="button" onClick={() => setStart(shiftPortfolioMonth(today, 0))}>Today</button>
            <button type="button" aria-label="Next timeline period" onClick={() => shift(months)}><ChevronRight size={16}/></button>
          </div>
        </div>
      </div>
      <div className={styles.scroll} role="region" aria-label="Engagement dates by month" tabIndex={0}>
        <div className={styles.plot} style={{ "--plot-width": `${Math.max(520, 210 + months * 66)}px` } as CSSProperties}>
          <div className={styles.axis}>
            <div className={styles.axisLabel}>Engagement <span>{view.rows.length}</span></div>
            <div className={styles.months}>{view.months.map((tick, index) => <span key={tick.date} style={{ left: tick.left + "%", width: tick.width + "%" }}>{month.format(stamp(tick.date))}{(index === 0 || tick.date.slice(5,7) === "01") && <small>{tick.date.slice(0,4)}</small>}</span>)}</div>
          </div>
          {view.rows.map(row => {
            const active = selected?.id === row.id;
            const markers = [...new Set(row.timing.map(item => item.aligned).filter((value): value is string => Boolean(value && value >= view.start && value <= view.end)))];
            return <Fragment key={row.id}><button type="button" className={styles.row} aria-pressed={active} data-active={active} data-kind={typeColor(row)} onClick={() => setSelectedId(row.id)} aria-label={`Inspect ${row.clientName}, ${row.name}, ${kindLabel[row.kind]}, ${dateRange(row.start, row.end)}`}>
              <span className={styles.rowLabel}><span className={styles.client}>{displayName(row.clientName)}{row.demo && <span className={styles.miniDemo}>Demo</span>}</span><strong>{displayName(row.name)}</strong><small className={styles.signal}>{rowSignal(row)}</small></span>
              <span className={styles.track}>
                {view.months.map(tick => <i key={tick.date} className={styles.gridline} style={{left: tick.left+"%"}}/>)}
                {view.todayLeft !== null && <i className={styles.todayLine} style={{left:view.todayLeft+"%"}}/>}
                {row.startsInView && <small className={styles.startDate} style={{left:`clamp(0px, ${row.left}%, calc(100% - 48px))`}}>{shortDate.format(stamp(row.start))}</small>}
                <span className={styles.bar} data-clipped-start={!row.startsInView} data-clipped-end={!row.endsInView} style={{left:row.left+"%",width:row.width+"%"}} title={dateRange(row.start,row.end)}>
                  {row.width > (months <= 6 ? 17 : 19) && markers.length === 0 && <span>{kindLabel[row.kind]}</span>}
                </span>
                {row.endsInView && <small className={styles.endDate} style={{right:`clamp(0px, ${100-row.left-row.width}%, calc(100% - 48px))`}}>{shortDate.format(stamp(row.end))}</small>}
                {markers.map(date => <span key={date} className={styles.diamond} style={{left:datePosition(date)+"%"}} title={`Client window · ${dateLabel(date)}`} aria-hidden="true"/>)}
              </span>
            </button>{active && <TeamLanes row={row} view={view}/>}</Fragment>;
          })}
        </div>
      </div>
      {!view.rows.length && <div className={styles.empty}><Flag size={23}/><strong>No engagements in this period</strong><p>Change the date range{includePotential ? "." : " or show potential SOWs."}</p></div>}
      <div className={styles.legend} aria-label="Timeline key"><span><i className={styles.deliveryKey}/>Booked or signed</span><span><i className={styles.plannedKey}/>Team plan</span>{includePotential && <span><i className={styles.potentialKey}/>Potential SOW</span>}{view.rows.some(row => row.kind === "completed") && <span><i className={styles.completedKey}/>Completed</span>}{view.rows.some(row => row.timing.some(timing => timing.aligned)) && <span><i className={styles.windowKey}/>Client window</span>}{view.todayLeft !== null && <span><i className={styles.todayKey}/>Today</span>}</div>
    </div>
    {selected && <EngagementDetail row={selected}/>}
    <a className={styles.forecast} href={savedScenario ? `/pipeline?scenario=${savedScenario.id}` : "/pipeline"}>{savedScenario ? "Open saved What if scenario" : "Open What if"} <ArrowRight size={15}/></a>
  </section>;
}
