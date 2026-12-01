import { useState, type RefObject } from "react";
import { ArrowRight, ArrowUpRight, CalendarDays, CircleCheck, Flag, UsersRound } from "lucide-react";
import type { AdminMission } from "@/lib/admin/contracts";
import type { ClosingBookend, ClosingPerson } from "@/lib/studio/closing-bookends";
import styles from "./closing-bookends.module.css";

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const labelDate = (iso: string) => dateFormat.format(new Date(iso + "T00:00:00Z"));

function placementLabel(person: ClosingPerson) {
  switch (person.status) {
    case "covered": return "Next placement covered";
    case "partial": return `${person.committedPercent}% of ${person.targetPercent}% covered`;
    case "later": return person.nextStart ? `Next work starts ${labelDate(person.nextStart)}` : "Gap before next placement";
    case "open": return "No next placement recorded";
  }
}

function PlacementRow({ person }: { person: ClosingPerson }) {
  const initials = person.name.trim().split(/\s+/).filter((_, i, names) => i === 0 || i === names.length - 1).map(part => part[0]).join("");
  return <li>
    <a className={styles.person} href={`/pipeline?person=${encodeURIComponent(person.resourceId)}&after=${person.rollOff}`} aria-label={`Review placement for ${person.name}`}>
      <span className={styles.initials} aria-hidden="true">{initials}</span>
      <span className={styles.identity}><strong>{person.name}</strong><small>{person.evidence === "planned" ? "Proposed through" : "Booked through"} {labelDate(person.rollOff)}</small></span>
      <span className={styles.status} data-status={person.status}>{placementLabel(person)}</span>
      <ArrowUpRight size={16} aria-hidden="true"/>
    </a>
  </li>;
}

type Props = {
  items: ClosingBookend[];
  missions: AdminMission[];
  today: string;
  heading: RefObject<HTMLHeadingElement | null>;
};

export function ClosingBookends({ items, missions, today, heading }: Props) {
  const [selected, setSelected] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("closing") || "");
  const item = items.find(row => row.missionId === selected) ?? items[0];
  if (!item) return null;
  const clientId = missions.find(mission => mission.id === item.missionId)?.clientId;
  const linked = missions.filter(mission => mission.active && mission.clientId === clientId && mission.engagement?.extensionOf === item.missionId);
  const signed = linked.find(mission => mission.engagement?.status === "signed");
  const potential = linked.find(mission => mission.engagement?.status === "draft" && mission.engagement.pipeline && mission.engagement.pipeline.stage !== "lost");
  const action = signed ? { label: "View signed extension", href: `/studio?engagement=${signed.id}` }
    : potential ? { label: "Review potential extension", href: `/pipeline?opportunity=${potential.id}` }
    : { label: "Draft an extension", href: `/pipeline?extend=${item.missionId}` };
  const elapsed = Date.parse(today) - Date.parse(item.start);
  const span = Date.parse(item.end) - Date.parse(item.start);
  const progress = span > 0 ? Math.max(0, Math.min(100, 100 * elapsed / span)) : 100;

  return <section className={styles.section} aria-labelledby="closing-bookends-title">
    <header className={styles.header}>
      <div><h1 id="closing-bookends-title" ref={heading} tabIndex={-1}>Closing bookends</h1><p>Engagements ending in the next 90 days</p></div>
      {items.length > 1 ? <label className={styles.choose}>Ending engagements
        <select value={item.missionId} onChange={event => setSelected(event.target.value)}>
          {items.map(row => <option key={row.missionId} value={row.missionId}>{row.clientName} · {row.missionName} · {labelDate(row.end)}</option>)}
        </select></label> : <span className={styles.asOf}><CalendarDays size={15}/>As of {labelDate(today)}</span>}
    </header>
    <div className={styles.board}>
      <article className={styles.engagement}>
        <div className={styles.deadline}>
          <span className={styles.client}>{item.clientName}</span>
          <span className={styles.countdown}><i/>{item.daysLeft === 0 ? "Ends today" : `${item.daysLeft} ${item.daysLeft === 1 ? "day" : "days"} left`}</span>
        </div>
        <a className={styles.plan} href={`/studio?engagement=${item.missionId}`}><h2>{item.missionName}</h2><ArrowUpRight size={19}/></a>
        <div className={styles.timeline}>
          <div className={styles.track} aria-hidden="true"><span style={{ width: progress + "%" }}/></div>
          <div className={styles.ends}><span>Start<strong>{labelDate(item.start)}</strong></span><span>End<strong>{labelDate(item.end)}</strong></span></div>
        </div>
        <div className={styles.sales}>
          <div>{signed ? <CircleCheck size={16}/> : <Flag size={16}/>}<strong>{signed ? "Signed extension" : "Extension opportunity"}</strong></div>
          <p>{signed ? `Follow-on work starts ${labelDate(signed.engagement!.start)}.` : potential ? "A potential extension is already in the pipeline." : `Confirm whether ${item.clientName} needs the team beyond ${labelDate(item.end)}.`}</p>
          <nav className={styles.actions} aria-label="Engagement actions">
            <a className={styles.extension} href={action.href}>{action.label}<ArrowRight size={16}/></a>
            <a className={styles.portfolio} href={`/studio/portfolio?focus=${item.missionId}`}>View on portfolio timeline <ArrowUpRight size={15}/></a>
          </nav>
        </div>
      </article>
      <article className={styles.placements}>
        <div className={styles.placementHeading}><UsersRound size={20}/><h2>Next placements</h2></div>
        <p className={styles.summary}>{item.people.length ? item.needsPlacement
          ? `${item.needsPlacement} ${item.needsPlacement === 1 ? "person needs" : "people need"} follow-up after roll-off.`
          : "Everyone has recorded coverage after roll-off." : "No named teammates on this engagement."}</p>
        {item.people.length > 0 && <><ul className={styles.people}>{item.people.map(person => <PlacementRow key={person.resourceId} person={person}/>)}</ul>
          <p className={styles.note}>Coverage uses recorded engagement commitments on the day after each person rolls off.</p></>}
      </article>
    </div>
  </section>;
}
