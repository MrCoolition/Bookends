"use client";

import { byName } from "@/lib/alphabetical";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowDownToLine, ArrowLeft, ArrowRight, ChartGantt, CalendarDays, Check, CheckCheck, ChevronRight, CircleHelp, FileText, Flag, Layers3, LogOut, Plus, Search, Settings2, Sparkles, Trash2, Undo2, UsersRound, X } from "lucide-react";
import type { AdminBootstrap, AdminMission, AdminResource } from "@/lib/admin/contracts";
import type { LocalAdminCommand } from "@/lib/admin/local";
import { engagementDuration, engagementPlanSchema, engagementWindowError, findRoleMatches, isEngagementDate, type EngagementPlan, type EngagementRole } from "@/lib/admin/engagement";
import { summarizePlannedTeam } from "@/lib/studio/team";
import { alignSowRoles } from "@/lib/studio/intake";
import { parseNamedList, formatNamedList } from "@/lib/admin/named-list";
import type { SowIntakeResult } from "@/lib/ai/contracts";
import { SowIntakePanel } from "./sow-intake-panel";
import { CapabilityMultiSelect } from "./capability-editor";
import { RoleAlignment } from "./role-alignment";
import { ClientTimingPanel } from "./client-timing-panel";
import { applyRoleBookendDate } from "@/lib/scheduling/engagement-bookends";
import { closingBookends } from "@/lib/studio/closing-bookends";
import { ClosingBookends } from "./closing-bookends";

type Props = { data: AdminBootstrap; save: (command: LocalAdminCommand) => Promise<AdminBootstrap>; refresh: () => Promise<AdminBootstrap>; onSignOut?: () => void };
type Draft = { name: string; clientId: string; plan: EngagementPlan };
const blank = (): Draft => ({ name: "", clientId: "", plan: { version: 1, source: "direct", sowReference: "", status: "draft", signedOn: null, start: "", end: "", outcomes: "", roles: [] } });
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase();
const dateLabel = (date: string, short = false) => isEngagementDate(date) ? new Intl.DateTimeFormat("en-US", { month: "short", ...(short ? {} : { day: "numeric" }), year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)) : "Set date";
const day = (value: string) => Date.parse(`${value}T00:00:00Z`) / 86400000;
const emptyRole = (plan: EngagementPlan, name = ""): EngagementRole => ({ id: crypto.randomUUID(), name, headcount: 1, allocationPercent: 100, skills: [], responsibilities: "", start: plan.start, end: plan.end, selectedResourceIds: [] });
const cleanError = (error: unknown) => error instanceof Error ? error.message : "That change couldn’t be saved. Your draft is still here.";

type TilePoint = readonly [number, number];
// Four complementary shapes partition a 4×4 square exactly. Shared coordinates
// keep every joint flush; the pieces finish in place instead of floating apart.
const ASSEMBLY_TILES = [
  { name: "cobalt", top: "#3658F5", side: "#233EB8", points: [[0,0],[3,0],[3,1],[1,1],[1,2],[0,2]], edges: [] },
  { name: "coral", top: "#F18B70", side: "#C85C42", points: [[3,0],[4,0],[4,3],[3,3],[3,2],[2,2],[2,1],[3,1]], edges: [[[4,0],[4,3]]] },
  { name: "ink", top: "#273658", side: "#17223D", points: [[1,1],[2,1],[2,3],[1,3],[1,4],[0,4],[0,2],[1,2]], edges: [[[1,4],[0,4]]] },
  { name: "lilac", top: "#B5C4FF", side: "#7E94DD", points: [[2,2],[3,2],[3,3],[4,3],[4,4],[1,4],[1,3],[2,3]], edges: [[[4,3],[4,4]],[[4,4],[1,4]]] },
] as const;
const tilePoint = ([x,y]: TilePoint, depth = 0) => `${280 + (x-y)*50},${70 + (x+y)*27 + depth}`;
function TeamAssemblyArt() {
  return <div className="ts-hero-art ts-joined-art" aria-hidden="true">
    <div className="ts-assembly-caption"><span>INDIVIDUAL STRENGTHS.</span><strong>One powerful team.</strong></div>
    <svg className="ts-assembly ts-joined-assembly" viewBox="0 0 560 350" fill="none" focusable="false">
      <defs><filter id="ts-joined-shadow" x="-30%" y="-40%" width="160%" height="190%"><feGaussianBlur stdDeviation="9"/></filter></defs>
      <path d="m80 201 200-108 200 108-200 108Z" fill="#152444" opacity=".14" filter="url(#ts-joined-shadow)"/>
      <path d="m52 204 228 124 228-124M52 204l17-9m422 0 17 9" stroke="#D9DDE7"/>
      {ASSEMBLY_TILES.map(tile => <g className={`ts-joined-tile ts-joined-${tile.name}`} key={tile.name}>
        {tile.edges.map(([first,last],index) => <polygon key={index} points={[tilePoint(first),tilePoint(last),tilePoint(last,27),tilePoint(first,27)].join(" ")} fill={tile.side}/>)}
        <polygon points={tile.points.map(point => tilePoint(point)).join(" ")} fill={tile.top} stroke="#F7F7F2" strokeWidth="1.15" strokeOpacity=".7" strokeLinejoin="round"/>
      </g>)}
      <path d="m250 97 20-11 20 11-20 11Z" stroke="#B7C5FF" strokeWidth="1.8"/>
      <path d="m413 167 24 13m-30-6 24 13m-30-6 24 13" stroke="#FFE0D4" strokeWidth="1.8" strokeLinecap="round"/>
      <path d="m133 205 22 12 22-12" stroke="#A6B8DB" strokeWidth="1.8" strokeLinejoin="round"/>
      <circle className="ts-fit-signal" cx="492" cy="291" r="4" fill="#3658F5"/>
      <path d="M459 291h21" stroke="#D8DDE8"/>
    </svg>
    <span className="ts-assembly-footnote"><i/> DIFFERENT STRENGTHS. A PERFECT FIT.</span>
  </div>;
}

export function TeamStudio({ data, save, refresh, onSignOut }: Props) {
  const [screen, setScreen] = useState<"lobby" | "intake" | "brief" | "board">("lobby");
  const [draft, setDraft] = useState<Draft>(blank), [record, setRecord] = useState<AdminMission>();
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [saved, setSaved] = useState(false), [review, setReview] = useState(false), [focused, setFocused] = useState("");
  const [search, setSearch] = useState(""), [clientFilter, setClientFilter] = useState("");
  const [peopleSearch, setPeopleSearch] = useState(""), [matchOnly, setMatchOnly] = useState(true), [addingPerson, setAddingPerson] = useState(false);
  const [undo, setUndo] = useState<Draft[]>([]), [addingRole, setAddingRole] = useState(false), [roleName, setRoleName] = useState("");
  const [skillErrors, setSkillErrors] = useState<Record<string, string>>({});
  const [latestRecord, setLatestRecord] = useState<AdminMission>();
  const initialized = useRef(false), saveLock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null), errorRef = useRef<HTMLDivElement>(null);
  const plan = draft.plan;
  const team = useMemo(() => summarizePlannedTeam(plan, data.resources, data.capabilities), [plan, data.resources, data.capabilities]);
  const activeRole = plan.roles.find(role => role.id === focused) ?? plan.roles[0];
  const client = data.clients.find(item => item.id === draft.clientId);
  const activePlans = useMemo(() => data.missions.filter(item => item.active && item.engagement && !item.engagement.pipeline), [data.missions]);
  const today = new Date().toLocaleDateString("en-CA");
  const closing = useMemo(() => closingBookends(data, today), [data, today]);
  const clients = data.clients.filter(item => item.active || item.id === draft.clientId).sort(byName);
  const allNamed = useMemo(() => new Set(activePlans.flatMap(item => item.engagement!.roles.flatMap(role => role.selectedResourceIds ?? []))).size, [activePlans]);
  const portfolioSeats = useMemo(() => activePlans.reduce((sum, item) => sum + item.engagement!.roles.reduce((open, role) => open + Math.max(0, role.headcount - (role.selectedResourceIds?.length ?? 0)), 0), 0), [activePlans]);
  const duration = engagementDuration(plan.start, plan.end);
  const matches = useMemo(() => activeRole ? findRoleMatches(activeRole, data.resources, data.capabilities) : [], [activeRole, data.resources, data.capabilities]);
  const roleMatches = matches.filter(match => match.roleMatch);
  const candidatePeople = data.resources.filter(person => person.active && (!matchOnly || roleMatches.some(match => match.resource.id === person.id)) && `${person.name} ${person.home} ${person.profile?.roles.join(" ")} ${person.profile?.skills.join(" ")}`.toLowerCase().includes(peopleSearch.toLowerCase())).sort(byName);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const query = new URLSearchParams(window.location.search), id = query.get("engagement");
    const existing = data.missions.find(item => item.id === id);
    if (existing?.engagement?.pipeline) { window.location.replace(`/pipeline?opportunity=${encodeURIComponent(existing.id)}`); return; }
    if (existing) {
      setRecord(existing); setDraft({ name: existing.name, clientId: existing.clientId, plan: existing.engagement ? { ...existing.engagement, source: existing.engagement.source ?? "sow" } : blank().plan });
      setScreen(existing.engagement ? "board" : "brief"); setFocused(existing.engagement?.roles[0]?.id ?? "");
    } else if (query.has("new")) setScreen("brief");
  }, [data.missions]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) event.preventDefault(); };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "instant" }); }, [screen]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  function update(next: Draft, checkpoint = false) {
    if (checkpoint) setUndo(history => [...history.slice(-9), draft]);
    setDraft(next); setDirty(true); setSaved(false); setError("");
  }
  function patchPlan(patch: Partial<EngagementPlan>, checkpoint = false) { update({ ...draft, plan: { ...plan, ...patch } }, checkpoint); }
  function patchRole(id: string, patch: Partial<EngagementRole>) { patchPlan({ roles: plan.roles.map(role => role.id === id ? { ...role, ...patch } : role) }); }
  function alignClientDate(roleId: string, phase: "start" | "end", date: string) {
    try { update({ ...draft, plan: applyRoleBookendDate(plan, roleId, phase, date) }, true); }
    catch (caught) { setError(cleanError(caught)); }
  }
  function changeDate(which: "start" | "end", value: string) {
    patchPlan({ [which]: value, roles: plan.roles.map(role => role[which] === plan[which] ? { ...role, [which]: value } : role) });
  }
  function chooseDuration(months: number) {
    if (!isEngagementDate(plan.start)) { setError("Pick a start date, then choose how many months."); return; }
    const base = new Date(`${plan.start}T00:00:00Z`), target = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + months, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(base.getUTCDate(), last)); target.setUTCDate(target.getUTCDate() - 1);
    changeDate("end", target.toISOString().slice(0, 10));
  }
  function openNew(kind: "direct" | "sow") {
    setDraft(blank()); setRecord(undefined); setDirty(false); setUndo([]); setError(""); setSaved(false); setReview(false); setFocused(""); setSkillErrors({}); setLatestRecord(undefined);
    setScreen(kind === "sow" ? "intake" : "brief");
  }
  function openPlan(item: AdminMission) {
    setDraft({ name: item.name, clientId: item.clientId, plan: item.engagement ? { ...item.engagement, source: item.engagement.source ?? "sow" } : blank().plan }); setRecord(item); setDirty(false); setUndo([]); setSaved(false); setReview(false); setError("");
    setFocused(item.engagement?.roles[0]?.id ?? ""); setScreen(item.engagement ? "board" : "brief"); setSkillErrors({}); setLatestRecord(undefined);
  }
  function leave() {
    if (dirty && !window.confirm("Leave this unsaved team plan? Your last saved version will stay in the workspace.")) return;
    setDirty(false); setScreen("lobby"); setError(""); setSaved(false); setReview(false);
    window.history.replaceState(null, "", "/studio");
  }
  function receiveSow(result: SowIntakeResult) {
    const source = result.draft;
    const knownClient = data.clients.find(item => item.active && item.name.toLowerCase() === source.clientName?.toLowerCase());
    const roles = alignSowRoles(source.roles, data.capabilities ?? []);
    setDraft({ name: source.name ?? "", clientId: knownClient?.id ?? "", plan: { version: 1, source: "sow", sowReference: source.sowReference ?? "", status: source.status, signedOn: source.signedOn, start: source.start ?? "", end: source.end ?? "", outcomes: source.outcomes ?? "", roles, intake: { sourceName: result.source.name.slice(0, 255), sourceKind: result.source.kind, evidence: result.evidence, uncertainties: [...result.uncertainties, ...(!knownClient && source.clientName ? [`Choose the client for “${source.clientName}”.`] : [])].slice(0, 40) } } });
    setDirty(true); setFocused(roles[0]?.id ?? ""); setScreen("brief");
  }
  function briefProblem() {
    if (!draft.name.trim()) return "Give this engagement a name.";
    if (!data.clients.some(item => item.id === draft.clientId && item.active)) return "Choose an active client.";
    return engagementWindowError(plan.start, plan.end);
  }
  function next(event: FormEvent) { event.preventDefault(); const problem = briefProblem(); if (problem) { setError(problem); return; } setError(""); setScreen("board"); }
  function addRole(event?: FormEvent) {
    event?.preventDefault(); if (!roleName.trim()) return;
    const role = emptyRole(plan, roleName.trim()); patchPlan({ roles: [...plan.roles, role] }, true); setFocused(role.id); setRoleName(""); setAddingRole(false);
  }
  function starter() {
    const roles = [
      { name: "Data engineer", headcount: 1, skills: ["SQL", "Python", "Data pipelines"], responsibilities: "Design data models and pipelines; integrate and validate application data." },
      { name: "Full-stack developer", headcount: 2, skills: ["React", "TypeScript", "APIs"], responsibilities: "Build the application UI and services; integrate APIs and deliver tested features." },
      { name: "BA / PM", headcount: 1, skills: ["Business analysis", "Agile delivery", "Requirements", "Testing"], responsibilities: "Run the boards and Agile ceremonies; manage requirements; coordinate delivery and light testing." },
    ].map(role => ({ ...emptyRole(plan), ...role }));
    patchPlan({ roles: [...plan.roles, ...roles] }, true); setFocused(roles[0].id);
  }
  function togglePerson(resourceId: string, roleId = activeRole?.id) {
    const role = plan.roles.find(item => item.id === roleId), person = data.resources.find(item => item.id === resourceId);
    if (!role || !person) return;
    const selected = role.selectedResourceIds ?? [], removing = selected.includes(resourceId);
    if (!removing && !person.active) { setError("Choose an active teammate."); return; }
    if (!removing && selected.length >= role.headcount) { setError(`All ${role.headcount} ${role.name} positions have someone selected. Add a position or remove a selection first.`); return; }
    patchPlan({ roles: plan.roles.map(item => item.id === role.id ? { ...item, selectedResourceIds: removing ? selected.filter(id => id !== resourceId) : [...selected, resourceId] } : item) }, true);
    setFocused(role.id);
  }
  async function savePlan() {
    if (saveLock.current) return;
    const invalidSkills = plan.roles.find(role => skillErrors[role.id]);
    if (invalidSkills) { setError(`${invalidSkills.name}: ${skillErrors[invalidSkills.id]}`); setReview(false); return; }
    const problem = briefProblem(); if (problem) { setError(problem); setScreen("brief"); return; }
    const parsed = engagementPlanSchema.safeParse(plan);
    if (!parsed.success) { const issue = parsed.error.issues[0], index = issue.path[0] === "roles" && typeof issue.path[1] === "number" ? issue.path[1] : undefined; if (index !== undefined) setFocused(plan.roles[index]?.id); setError(`${index !== undefined ? `${plan.roles[index]?.name || `Role ${index + 1}`}: ` : ""}${issue.message}`); return; }
    saveLock.current = true; setBusy(true); setError("");
    try {
      const nextData = await save({ type: "save_mission", ...(record ? { id: record.id, expectedRevision: record.revision } : {}), name: draft.name.trim(), clientId: draft.clientId, engagement: parsed.data });
      const nextRecord = record ? nextData.missions.find(item => item.id === record.id) : nextData.missions.find(item => item.clientId === draft.clientId && item.name === draft.name.trim() && item.engagement?.roles.length === parsed.data.roles.length && item.engagement.roles.every((role, index) => role.id === parsed.data.roles[index].id));
      if (nextRecord) { setRecord(nextRecord); window.history.replaceState(null, "", `/studio?engagement=${nextRecord.id}`); }
      setDraft({ ...draft, name: draft.name.trim(), plan: parsed.data }); setDirty(false); setSaved(true); setReview(false); setUndo([]); setLatestRecord(undefined);
    } catch (cause) { setError(cleanError(cause)); }
    finally { setBusy(false); saveLock.current = false; }
  }
  async function refreshSavedRecords() {
    if (busy) return;
    setBusy(true);
    try {
      const fresh = await refresh(), current = fresh.missions.find(item => item.id === record?.id);
      if (record && current && current.revision !== record.revision) { setLatestRecord(current); setError("Someone updated this engagement. Compare the saved version below before choosing what to keep."); }
      else setError("Latest workspace loaded. Your draft is unchanged; you can retry saving.");
    } catch (cause) { setError(cleanError(cause)); } finally { setBusy(false); }
  }
  const portfolioHref = record && screen === "board" ? `/studio/portfolio?focus=${encodeURIComponent(record.id)}` : "/studio/portfolio";
  const visiblePlans = data.missions.filter(item => item.active && !item.engagement?.pipeline && (!clientFilter || item.clientId === clientFilter) && `${item.name} ${data.clients.find(c => c.id === item.clientId)?.name}`.toLowerCase().includes(search.toLowerCase())).sort(byName);

  return <div className="ts-app">
    <header className="ts-nav"><a className="ts-brand" href="/studio" onClick={event => { event.preventDefault(); leave(); }} aria-label="BOOKENDS Team Studio"><span>[<i>:</i>]</span>BOOKENDS<span className="ts-brand-divider"/> <small>TEAM STUDIO</small></a><nav><a href={portfolioHref} target={dirty ? "_blank" : undefined} rel="noreferrer"><ChartGantt size={16}/> Portfolio</a><a href="/pipeline" onClick={event => { if (dirty && !window.confirm("Leave this unsaved team plan?")) event.preventDefault(); }}><Layers3 size={16}/> What if</a><a href="/admin" target="_blank" rel="noreferrer" aria-label="Workspace setup"><Settings2 size={16}/><span className="ts-setup-link-label">Workspace setup</span></a>{onSignOut && <button aria-label="Lock workspace" onClick={() => { if (!dirty || window.confirm("Lock the workspace and discard this unsaved plan?")) { setDirty(false); onSignOut(); } }}><LogOut size={17}/></button>}</nav></header>
    {screen !== "lobby" && <div className="ts-breadcrumb"><button onClick={leave}><ArrowLeft size={15}/> All engagements</button><span>/</span><span>{screen === "intake" ? "SOW intake" : draft.name || "New engagement"}</span><span className="ts-draft-marker">{dirty ? "Unsaved draft" : record ? "Saved team plan" : "New team plan"}</span></div>}
    {error && <div className="ts-error" role="alert" ref={errorRef} tabIndex={-1}><CircleHelp size={20}/><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError("")}><X size={16}/></button></div>}
    {screen === "lobby" ? <>
      {closing.length > 0 ? <ClosingBookends items={closing} missions={data.missions} today={today} heading={heading}/> :
      <section className="ts-hero"><div><p className="ts-eyebrow"><span/> THE NEXT CHAPTER STARTS WITH YOUR PEOPLE</p><h1 ref={heading} tabIndex={-1}>Good work.<br/><em>Great chemistry.</em></h1><p className="ts-hero-copy">Turn a client’s ambition into a team that can make it happen. Pick your people. Shape the work. See the whole picture.</p><div className="ts-live-stats"><span><b>{activePlans.length.toString().padStart(2, "0")}</b> engagement plans</span><span><b>{allNamed.toString().padStart(2, "0")}</b> people selected</span><span><b>{portfolioSeats.toString().padStart(2, "0")}</b> open positions</span></div></div><TeamAssemblyArt /></section>}
      <section className="ts-entry-grid" aria-label="Start an engagement"><button className="ts-entry ts-entry-direct" onClick={() => openNew("direct")}><span className="ts-entry-icon"><UsersRound size={27}/></span><span><small>YOU KNOW THE TEAM</small><strong>Build it myself</strong><p>Client, timeframe, roles, people. Straight to the board.</p></span><ArrowRight className="ts-entry-arrow" size={27}/></button><button className="ts-entry ts-entry-sow" onClick={() => openNew("sow")}><span className="ts-entry-icon"><Sparkles size={27}/></span><span><small>LET THE BRIEF DO THE WORK</small><strong>Start from an SOW</strong><p>Bring a document. Get a draft you can make your own.</p></span><ArrowRight className="ts-entry-arrow" size={27}/></button></section>
      <section className="ts-portfolio"><div className="ts-section-heading"><div><p className="ts-eyebrow">YOUR WORK, COMING TOGETHER</p><h2>On the board <span>{data.missions.filter(item => item.active && !item.engagement?.pipeline).length}</span></h2></div><div className="ts-filters"><label className="ts-search"><Search size={16}/><input aria-label="Find an engagement" placeholder="Find an engagement" value={search} onChange={event => setSearch(event.target.value)}/></label><select aria-label="Filter by client" value={clientFilter} onChange={event => setClientFilter(event.target.value)}><option value="">All clients</option>{clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div></div>
      {visiblePlans.length ? <div className="ts-portfolio-grid">{visiblePlans.map((item, index) => { const itemPlan = item.engagement, summary = itemPlan && summarizePlannedTeam(itemPlan, data.resources); return <button key={item.id} className={`ts-plan-card ts-color-${index % 4}`} onClick={() => openPlan(item)}><div className="ts-plan-top"><span>{data.clients.find(c => c.id === item.clientId)?.name}</span><span>{itemPlan?.source === "direct" ? "Direct plan" : itemPlan?.status === "signed" ? "Signed SOW" : "Draft"}</span></div><h3>{item.name}</h3><p>{itemPlan ? `${dateLabel(itemPlan.start, true)} — ${dateLabel(itemPlan.end, true)}` : "Add the timeframe and team"}</p><div className="ts-plan-seats">{Array.from({ length: Math.min(summary?.totalSeats ?? 4, 12) }, (_, i) => <span key={i} className={i < (summary?.namedSeats ?? 0) ? "filled" : ""}>{i < (summary?.namedSeats ?? 0) ? <Check size={14}/> : <Plus size={13}/>}</span>)}{(summary?.totalSeats ?? 0) > 12 && <small>+{summary!.totalSeats - 12}</small>}</div><div className="ts-plan-bottom"><span><b>{summary?.namedSeats ?? 0}</b> selected <i>·</i> <b>{summary?.openSeats ?? 0}</b> open</span><ArrowRight size={20}/></div></button>; })}</div> : <div className="ts-empty-board"><span className="ts-empty-symbol">[ + ]</span><h3>{search || clientFilter ? "No plans in this view." : "Your next great team belongs here."}</h3><p>{search || clientFilter ? "Try a different client or search." : "Start with the people you already know, or let an SOW give you a head start."}</p>{!search && !clientFilter && <button className="ts-text-button" onClick={() => openNew("direct")}>Build your first team <ArrowRight size={16}/></button>}</div>}</section>
      <footer className="ts-footer"><span>EVERY ENDING. A NEW BEGINNING.</span><a href="/admin?section=resources" target="_blank" rel="noreferrer">Add people & skills <ArrowRight size={14}/></a></footer>
    </> : screen === "intake" ? <SowIntakePanel onSessionExpired={() => { void refresh().catch(() => {}); }} onDraft={receiveSow} onCancel={() => { setScreen("brief"); }}/>
    : screen === "brief" ? <div className="ts-brief-layout"><aside className="ts-brief-story"><p className="ts-eyebrow">01 / SET THE SCENE</p><h1 ref={heading} tabIndex={-1}>{plan.source === "sow" ? <>The brief.<br/><em>Your call.</em></> : <>Big ambition.<br/><em>Meet your team.</em></>}</h1><p>{plan.source === "sow" ? "Your SOW is a starting point. Check the dates and scope, then shape the team on your board." : "You already know what needs to happen. Give the work a name and a window. We’ll make room for the right people."}</p><div className="ts-steps"><span className="active"><b>1</b> Set the scene</span><span><b>2</b> Build the team</span><span><b>3</b> Review & save</span></div>{plan.intake && <SourceNotes intake={plan.intake}/>}</aside><form className="ts-brief-form" onSubmit={next}><div className="ts-form-top"><span>{plan.source === "direct" ? "DIRECT TEAM PLAN" : "SOW DRAFT · REVIEW REQUIRED"}</span><Flag size={22}/></div><label>Who’s the client?<select required value={draft.clientId} onChange={event => update({ ...draft, clientId: event.target.value })}><option value="">Choose a client</option>{clients.map(item => <option key={item.id} value={item.id}>{item.name}{!item.active ? " (inactive)" : ""}</option>)}</select></label><a className="ts-field-link" href="/admin?section=clients" target="_blank" rel="noreferrer">Manage clients ↗</a><label>Engagement / workstream name<input required maxLength={160} value={draft.name} placeholder="e.g. Customer platform build" onChange={event => update({ ...draft, name: event.target.value })}/></label><div className="ts-two-fields"><label>First day<input required type="date" value={plan.start} onChange={event => changeDate("start", event.target.value)}/></label><label>Last day<input required type="date" min={plan.start || undefined} value={plan.end} onChange={event => changeDate("end", event.target.value)}/></label></div><div className="ts-duration"><span>Make it</span>{[3, 6, 12, 24].map(months => <button key={months} type="button" onClick={() => chooseDuration(months)}>{months} months</button>)}</div><label>What are we here to deliver? <small>Optional</small><textarea maxLength={4000} rows={3} value={plan.outcomes} placeholder="The outcome, in your words." onChange={event => patchPlan({ outcomes: event.target.value })}/></label>{plan.source === "sow" && <details className="ts-sow-details"><summary>SOW reference & signature <ChevronRight size={14}/></summary><label>SOW reference<input maxLength={200} value={plan.sowReference} onChange={event => patchPlan({ sowReference: event.target.value })}/></label><div className="ts-two-fields"><label>Status<select value={plan.status} onChange={event => patchPlan({ status: event.target.value as EngagementPlan["status"] })}><option value="draft">Draft</option><option value="signed">Signed</option><option value="complete">Complete</option></select></label><label>Signed on<input type="date" value={plan.signedOn ?? ""} onChange={event => patchPlan({ signedOn: event.target.value || null })}/></label></div></details>}<ClientTimingPanel compact client={client} plan={plan} readyOn={data.asOf.slice(0, 10)} onApply={alignClientDate}/><button className="ts-primary ts-wide" type="submit">Build the team <ArrowRight size={19}/></button><p className="ts-form-footnote">{plan.source === "direct" ? "No SOW needed. Start with what you know." : "Anything the document didn’t tell us stays yours to decide."}</p></form></div>
    : <>
      <section className="ts-board-heading"><div><p className="ts-eyebrow">{client?.name} <span className="ts-separator">/</span> {plan.source === "direct" ? "DIRECT TEAM PLAN" : "SOW TEAM PLAN"}</p><h1 ref={heading} tabIndex={-1}>{draft.name}</h1><button className="ts-date-edit" onClick={() => setScreen("brief")}><CalendarDays size={16}/>{dateLabel(plan.start)} <span>→</span> {dateLabel(plan.end)}<span className="ts-duration-pill">{duration.months} months</span><Settings2 size={14}/></button></div><div className="ts-coverage"><div className="ts-coverage-ring" style={{ "--coverage": `${team.totalSeats ? team.namedSeats / team.totalSeats * 100 : 0}%` } as React.CSSProperties}><span>{team.namedSeats}<small>/{team.totalSeats}</small></span></div><div><strong>{team.totalSeats && !team.openSeats ? "The team is taking shape." : "Room for the right people."}</strong><span>{team.namedSeats} selected · {team.openSeats} open positions</span><small>Selections are a plan. Availability is checked separately.</small></div></div></section>
      <ClientTimingPanel client={client} plan={plan} readyOn={data.asOf.slice(0, 10)} onApply={alignClientDate}/>
      {saved && <div className="ts-saved" role="status"><span className="ts-saved-check"><CheckCheck size={25}/></span><div><strong>That’s a team worth building.</strong><span>Your plan is saved in the shared workspace. {team.openSeats ? `${team.openSeats} positions remain open.` : "Every position has a proposed teammate."}</span></div><button onClick={leave}>Back to the board <ArrowRight size={16}/></button></div>}
      <div className="ts-board-layout"><main className="ts-role-area"><div className="ts-section-heading"><div><p className="ts-eyebrow">02 / BUILD THE TEAM</p><h2>The lineup <span>{plan.roles.length} roles</span></h2></div><div className="ts-heading-actions"><button className="ts-icon-button" aria-label="Undo last team change" disabled={!undo.length || busy} onClick={() => { const last = undo.at(-1); if (last) { setDraft(last); setUndo(undo.slice(0, -1)); setDirty(true); setSaved(false); setError(""); } }}><Undo2 size={18}/></button><button className="ts-secondary" onClick={() => setAddingRole(true)} disabled={plan.roles.length >= 100}><Plus size={16}/> Add role</button></div></div>
      {addingRole && <form className="ts-add-role" onSubmit={addRole}><label>Delivery role<input autoFocus list="ts-role-catalog" value={roleName} onChange={event => setRoleName(event.target.value)} maxLength={160} placeholder="Choose a role or name your own" required/></label><button className="ts-primary" type="submit">Add <Plus size={16}/></button><button type="button" className="ts-icon-button" aria-label="Cancel adding role" onClick={() => setAddingRole(false)}><X size={18}/></button></form>}
      <datalist id="ts-role-catalog">{data.capabilities?.filter(item => item.active && item.kind === "role").map(item => <option value={item.name} key={item.id}/>)}</datalist><datalist id="ts-skill-catalog">{data.capabilities?.filter(item => item.active && item.kind === "skill").map(item => <option value={item.name} key={item.id}/>)}</datalist>
      {!plan.roles.length ? <div className="ts-empty-lineup"><div className="ts-empty-positions"><span><Plus/></span><span><UsersRound/></span><span><Plus/></span></div><h3>Every great team starts with a role.</h3><p>Add your own, or take the application-build starter for a spin.</p><button className="ts-primary" onClick={() => setAddingRole(true)}>Add the first role <Plus size={18}/></button><button className="ts-text-button" onClick={starter}><Layers3 size={17}/> Use application-build starter</button><small>1 data engineer · 2 full-stack developers · 1 BA / PM<br/>Editable starting point · 100% allocation</small></div> : <div className="ts-role-grid">{plan.roles.map((role, index) => <RoleCard key={role.id} role={role} index={index} data={data} selected={activeRole?.id === role.id} plan={plan} onFocus={() => setFocused(role.id)} onChange={patch => patchRole(role.id, patch)} onValidity={message => setSkillErrors(current => ({ ...current, [role.id]: message }))} onRemove={() => patchPlan({ roles: plan.roles.filter(item => item.id !== role.id) }, true)} onPerson={person => togglePerson(person, role.id)}/>)}<button className="ts-add-role-tile" onClick={() => setAddingRole(true)} disabled={plan.roles.length >= 100}><Plus size={26}/><strong>Make room for more.</strong><span>Add another role</span></button></div>}
      {!!plan.roles.length && <Timeline plan={plan} portfolioHref={portfolioHref} hasUnsavedChanges={dirty}/>}
      {plan.intake && <SourceNotes intake={plan.intake}/>}</main>
      <aside className="ts-people-panel"><div className="ts-people-title"><div><p className="ts-eyebrow">YOUR PEOPLE</p><h2>Find the chemistry.</h2></div><UsersRound size={25}/></div>{activeRole ? <><label className="ts-target-role">Picking people for<select value={activeRole.id} onChange={event => setFocused(event.target.value)}>{plan.roles.map(role => <option key={role.id} value={role.id}>{role.name || "Unnamed role"} · {(role.selectedResourceIds ?? []).length}/{role.headcount || "?"}</option>)}</select></label><label className="ts-search"><Search size={17}/><input aria-label="Find a teammate" placeholder="Name, role, or skill" value={peopleSearch} onChange={event => setPeopleSearch(event.target.value)}/></label><div className="ts-people-tabs"><button aria-pressed={!matchOnly} onClick={() => setMatchOnly(false)}>All people</button><button aria-pressed={matchOnly} onClick={() => setMatchOnly(true)}>Role matches <span>{roleMatches.length}</span></button></div><div className="ts-people-list">{candidatePeople.map((person, index) => { const selected = activeRole.selectedResourceIds?.includes(person.id), match = matches.find(item => item.resource.id === person.id); return <button className={`ts-person ${selected ? "is-selected" : ""}`} draggable={!selected} onDragStart={event => { event.dataTransfer.setData("application/bookends-person", person.id); event.dataTransfer.effectAllowed = "copy"; }} onClick={() => togglePerson(person.id)} key={person.id} aria-label={`${selected ? "Remove" : "Select"} ${person.name} ${selected ? "from" : "for"} ${activeRole.name}`} aria-pressed={Boolean(selected)}><span className={`ts-avatar ts-avatar-${index % 5}`}>{initials(person.name)}</span><span className="ts-person-copy"><strong>{person.name}</strong><small>{person.profile?.roles.join(" · ") || person.home}</small><span className="ts-person-evidence">{match ? `${match.roleMatch ? "Role match" : "Skill overlap only"} · ${activeRole.skills.length ? `${match.matchedSkills.length}/${activeRole.skills.length} required skills` : "No skill requirements"}` : "No matching delivery role"}</span></span><span className="ts-person-select">{selected ? <Check size={16}/> : <Plus size={16}/>}</span></button>; })}{!candidatePeople.length && <div className="ts-people-empty"><UsersRound size={29}/><strong>{data.resources.some(item => item.active) ? "No matches in this view." : "Your people make this real."}</strong><p>{data.resources.some(item => item.active) ? "Check the workspace role above, or try All people. Required skills are shown separately." : "Add a teammate here, or seed your people from Excel in Workspace setup."}</p></div>}</div><p className="ts-people-hint">Role matches share this delivery role. Check required skills before selecting. Availability is checked separately.</p></> : <div className="ts-people-empty"><span className="ts-people-asterisk">✳</span><strong>Give talent a place to land.</strong><p>Add a role to start selecting the people who will make it happen.</p></div>}
      <button className="ts-secondary ts-wide" onClick={() => setAddingPerson(true)}><Plus size={16}/> Add a teammate</button><a className="ts-panel-link" href="/admin?section=resources" target="_blank" rel="noreferrer">Excel import & people settings <ArrowRight size={14}/></a></aside></div>
      {team.warnings.length > 0 && <div className="ts-warnings" role="status"><CircleHelp size={19}/><div><strong>A couple of things to line up</strong>{team.warnings.map((warning, index) => <p key={index}>{warning.message}</p>)}</div></div>}
      <div className="ts-action-bar"><div><span className="ts-action-mark"><Flag size={20}/></span><div><strong>{team.namedSeats} people selected. {team.openSeats} positions open.</strong><span>{dirty ? "Your changes are ready to review." : "A team plan, ready for its next chapter."}</span></div></div><button className="ts-primary" disabled={busy} onClick={() => setReview(true)}>{saved && !dirty ? "Review saved plan" : "Review team plan"}<ArrowRight size={19}/></button></div>
      {review && <ReviewDialog draft={draft} clientName={client?.name ?? "Choose client"} data={data} busy={busy} error={error} onClose={() => setReview(false)} onSave={savePlan} onRefresh={refreshSavedRecords} latestRecord={latestRecord} onKeepDraft={() => { if (latestRecord) setRecord(latestRecord); setLatestRecord(undefined); setError("Your draft will replace the reviewed saved version when you save."); }} onLoadSaved={() => { if (latestRecord) openPlan(latestRecord); }}/>}
      {addingPerson && <AddPerson data={data} save={save} onClose={() => setAddingPerson(false)}/>}
    </>}
  </div>;
}

function RoleCard({ role, index, data, selected, plan, onFocus, onChange, onRemove, onPerson, onValidity }: { role: EngagementRole; index: number; data: AdminBootstrap; selected: boolean; plan: EngagementPlan; onFocus: () => void; onChange: (patch: Partial<EngagementRole>) => void; onRemove: () => void; onPerson: (id: string) => void; onValidity: (error: string) => void }) {
  const [details, setDetails] = useState(!role.name || !role.headcount || !role.allocationPercent), [dragged, setDragged] = useState(false);
  const [skillsText, setSkillsText] = useState(formatNamedList(role.skills));
  useEffect(() => { setSkillsText(formatNamedList(role.skills)); }, [role.skills]);
  const selectedIds = role.selectedResourceIds ?? [], open = Math.max(0, role.headcount - selectedIds.length);
  const listError = parseNamedList(skillsText).error;
  return <article className={`ts-role-card ts-color-${index % 4} ${selected ? "is-focused" : ""} ${dragged ? "is-dragged" : ""}`} onDragOver={event => { if (event.dataTransfer.types.includes("application/bookends-person")) { event.preventDefault(); setDragged(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragged(false); }} onDrop={event => { event.preventDefault(); setDragged(false); onPerson(event.dataTransfer.getData("application/bookends-person")); }}>
    <div className="ts-role-top"><button onClick={onFocus} className="ts-role-heading"><span className="ts-role-number">{String(index + 1).padStart(2, "0")}</span><span><h3>{role.name || "Name this role"}</h3><small>{selected ? "Selecting teammates for this role" : "Select role to find teammates"}</small></span></button><button className="ts-icon-button" aria-label={`Edit ${role.name || "role"}`} aria-expanded={details} onClick={() => { setDetails(!details); onFocus(); }}><Settings2 size={17}/></button></div>
    {(plan.source !== "direct" || details) && <RoleAlignment name={role.name} sourceName={role.sourceName} capabilities={data.capabilities ?? []} onChange={name => onChange({ name, ...(plan.source !== "direct" && role.name.trim() && !role.sourceName ? { sourceName: role.name.trim() } : {}) })}/>}
    <div className="ts-role-numbers"><label>Positions<input aria-label={`${role.name} positions`} type="number" min={Math.max(1, selectedIds.length)} max={1000} step={1} value={role.headcount || ""} onChange={event => onChange({ headcount: Number(event.target.value) })}/></label><span>×</span><label>Allocation per person<div><input aria-label={`${role.name} allocation`} type="number" min={1} max={100} value={role.allocationPercent || ""} onChange={event => onChange({ allocationPercent: Number(event.target.value) })}/><b>%</b></div></label></div>
    <div className="ts-role-skills">{role.skills.slice(0, 4).map(skill => <span key={skill}>{skill}</span>)}{role.skills.length > 4 && <span>+{role.skills.length - 4}</span>}{!role.skills.length && <><small>No skill requirements · Matching by role</small><button onClick={() => setDetails(true)}>Add required skills <Plus size={12}/></button></>}</div>
    <div className="ts-position-list">{selectedIds.map(id => { const person = data.resources.find(item => item.id === id); return <button className="ts-position-filled" key={id} onClick={() => onPerson(id)} aria-label={`Remove ${person?.name || "missing teammate"} from ${role.name}`}><span className="ts-avatar">{initials(person?.name ?? "?")}</span><strong>{person?.name ?? "Missing teammate"}</strong><X size={15}/></button>; })}{Array.from({ length: Math.min(open, 3) }, (_, i) => <button className="ts-position-open" key={i} onClick={() => { onFocus(); document.querySelector(".ts-people-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }}><span><Plus size={17}/></span><span>Pick a teammate</span><ArrowRight size={15}/></button>)}{open > 3 && <span className="ts-more-positions">+{open - 3} more open positions</span>}</div>
    <div className="ts-role-footer"><span><CalendarDays size={13}/>{dateLabel(role.start, true)} — {dateLabel(role.end, true)}</span><span>{selectedIds.length}/{role.headcount || "?"} selected</span></div>
    {details && <div className="ts-role-details"><label>Role name<input list="ts-role-catalog" maxLength={160} value={role.name} onChange={event => onChange({ name: event.target.value })}/></label><label>Skills <small>Separate with commas</small><input list="ts-skill-catalog" value={skillsText} onChange={event => { const text = event.target.value; setSkillsText(text); onValidity(parseNamedList(text).error || ""); }} onBlur={() => { const parsed = parseNamedList(skillsText); if (!parsed.error) onChange({ skills: parsed.values }); }}/></label>{listError && <p className="ts-inline-error">{listError}</p>}<label>Responsibilities<textarea maxLength={3000} rows={2} value={role.responsibilities} onChange={event => onChange({ responsibilities: event.target.value })}/></label><div className="ts-two-fields"><label>Role starts<input type="date" min={plan.start} max={plan.end} value={role.start} onChange={event => onChange({ start: event.target.value })}/></label><label>Role ends<input type="date" min={role.start || plan.start} max={plan.end} value={role.end} onChange={event => onChange({ end: event.target.value })}/></label></div>{(!role.start || !role.end) && <button className="ts-text-button" onClick={() => onChange({ start: plan.start, end: plan.end })}>Use engagement dates <CalendarDays size={14}/></button>}<button className="ts-remove-role" onClick={onRemove}><Trash2 size={14}/> Remove role</button></div>}
  </article>;
}

function Timeline({ plan, portfolioHref, hasUnsavedChanges }: { plan: EngagementPlan; portfolioHref: string; hasUnsavedChanges: boolean }) {
  const span = day(plan.end) - day(plan.start) + 1;
  return <section className="ts-timeline"><div className="ts-section-heading"><div><p className="ts-eyebrow">THIS ENGAGEMENT · {engagementDuration(plan.start, plan.end).months} MONTHS</p><h2>Project timeline</h2></div><a className="ts-portfolio-launch" href={portfolioHref} target={hasUnsavedChanges ? "_blank" : undefined} rel="noreferrer"><ChartGantt size={16}/>View all projects <ArrowRight size={15}/></a></div><div className="ts-timeline-scroll"><div className="ts-timeline-inner"><div className="ts-timeline-axis"><span>ROLE / WORKSTREAM</span><div>{[0, 0.25, 0.5, 0.75, 1].map(fraction => <span key={fraction}>{Number.isFinite(span) && span > 0 ? dateLabel(new Date((day(plan.start) + Math.round((span - 1) * fraction)) * 86400000).toISOString().slice(0, 10), true) : "—"}</span>)}</div></div>{plan.roles.map((role, index) => { const valid = isEngagementDate(role.start) && isEngagementDate(role.end) && role.end >= role.start && span > 0; const left = valid ? Math.max(0, Math.min(100, (day(role.start) - day(plan.start)) / span * 100)) : 0; const width = valid ? Math.max(0, Math.min(100 - left, (day(role.end) - Math.max(day(role.start), day(plan.start)) + 1) / span * 100)) : 0; return <div className={`ts-timeline-row ts-color-${index % 4}`} key={role.id}><div><strong>{role.name || "Unnamed role"}</strong><small>{role.headcount || "?"} positions · {role.allocationPercent || "?"}% each</small></div><div className="ts-timeline-track">{valid ? <div className="ts-timeline-bar" style={{ left: `${left}%`, width: `${width}%` }} title={`${dateLabel(role.start)} – ${dateLabel(role.end)}`}><span>{(role.selectedResourceIds ?? []).length}/{role.headcount} selected</span></div> : <span className="ts-timeline-missing">Set role dates</span>}</div></div>; })}<div className="ts-timeline-bookends"><span><Flag size={14}/> A thoughtful start</span><span>A considered handoff <ArrowDownToLine size={14}/></span></div></div></div><p>Plan the full engagement, including phased roles. Onboarding and offboarding are managed through your journey playbooks.</p></section>;
}

function SourceNotes({ intake }: { intake: NonNullable<EngagementPlan["intake"]> }) {
  return <details className="ts-source-notes"><summary><FileText size={18}/><span>Behind the draft<small>{intake.sourceName} · {intake.evidence.length} source quotes</small></span><ChevronRight size={18}/></summary><div className="ts-source-content"><p>Original extraction. Your edits don’t rewrite these quotes. Check the agreement before relying on an interpretation.</p>{intake.uncertainties.length > 0 && <div className="ts-source-questions"><strong>Still yours to decide</strong><ul>{intake.uncertainties.map((question, index) => <li key={index}>{question}</li>)}</ul></div>}{intake.evidence.map((item, index) => <div className="ts-source-quote" key={index}><span>{item.field.replace(/^roles\.(\d+)\./, (_, value) => `Role ${Number(value) + 1} · `).replace(/([A-Z])/g, " $1")}</span><blockquote>{item.quote}</blockquote><small>{item.verified ? "Quote found in source" : "Check quote in original document"}</small></div>)}</div></details>;
}

function ReviewDialog({ draft, clientName, data, busy, error, onClose, onSave, onRefresh, latestRecord, onKeepDraft, onLoadSaved }: { draft: Draft; clientName: string; data: AdminBootstrap; busy: boolean; error: string; onClose: () => void; onSave: () => void; onRefresh: () => void; latestRecord?: AdminMission; onKeepDraft: () => void; onLoadSaved: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), plan = draft.plan, team = summarizePlannedTeam(plan, data.resources, data.capabilities);
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  return <dialog ref={ref} className="ts-dialog ts-review-dialog" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} aria-labelledby="ts-review-title"><div className="ts-dialog-header"><p className="ts-eyebrow">03 / MAKE IT A PLAN</p><button className="ts-icon-button" aria-label="Close review" disabled={busy} onClick={onClose}><X size={20}/></button></div><div className="ts-review-intro"><span className="ts-review-star">✳</span><p>{clientName}</p><h2 id="ts-review-title">{draft.name}</h2><span>{dateLabel(plan.start)} → {dateLabel(plan.end)}</span></div><div className="ts-review-stats"><div><strong>{team.totalSeats}</strong><span>positions</span></div><div><strong>{team.namedSeats}</strong><span>people selected</span></div><div><strong>{team.openSeats}</strong><span>open positions</span></div></div><div className="ts-review-roles">{plan.roles.map(role => <div key={role.id}><span><strong>{role.name || "Unnamed role"}</strong><small>{role.headcount || "?"} × {role.allocationPercent || "?"}% · {dateLabel(role.start, true)} — {dateLabel(role.end, true)}</small></span><span>{role.selectedResourceIds?.map(id => data.resources.find(person => person.id === id)?.name || "Missing teammate").join(", ") || "Open for the right people"}</span></div>)}</div>{!plan.roles.length && <p className="ts-inline-error">Add at least one role before saving.</p>}{team.warnings.map((warning, index) => <p className="ts-inline-error" key={index}>{warning.message}</p>)}<ClientTimingPanel compact client={data.clients.find(client => client.id === draft.clientId)} plan={plan} readyOn={data.asOf.slice(0, 10)}/><div className="ts-review-note"><CheckCheck size={20}/><p>This saves the engagement and proposed team for everyone in your workspace. Confirm capacity and approvals before making staffing commitments.</p></div>{error && <div className="ts-review-recovery"><p className="ts-inline-error" role="alert">{error}</p><button className="ts-secondary" disabled={busy} onClick={onRefresh}>Refresh saved records</button></div>}{latestRecord && <div className="ts-review-recovery"><strong>Saved by someone else: {latestRecord.name}</strong><p>{latestRecord.engagement?.roles.map(role => `${role.name}: ${(role.selectedResourceIds ?? []).map(id => data.resources.find(person => person.id === id)?.name).join(", ") || "open"}`).join(" · ")}</p><p>{latestRecord.engagement?.outcomes}</p><button className="ts-secondary" onClick={onLoadSaved}>Use their saved version</button><button className="ts-secondary" onClick={onKeepDraft}>Keep my draft instead</button></div>}<div className="ts-dialog-footer"><button className="ts-secondary" onClick={onClose} disabled={busy}>Keep shaping it</button><button className="ts-primary" disabled={busy || !plan.roles.length || Boolean(latestRecord)} onClick={onSave}>{busy ? "Saving your plan…" : "Save team plan"}<ArrowRight size={18}/></button></div></dialog>;
}

function AddPerson({ data, save, onClose }: { data: AdminBootstrap; save: Props["save"]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), lock = useRef(false);
  const pendingHome = useRef<{ name: string; code: string } | null>(null);
  const [name, setName] = useState(""), [home, setHome] = useState(""), [newHome, setNewHome] = useState(""), [roles, setRoles] = useState<string[]>([]), [skills, setSkills] = useState<string[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const homes = data.homes.filter(item => item.active);
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (lock.current) return;
    if (home === "new" && !newHome.trim()) { setError("Name the practice you want to add."); return; }
    lock.current = true; setBusy(true); setError("");
    try {
      let homeCode = home;
      if (home === "new") {
        const existing = homes.find(item => item.name.toLowerCase() === newHome.trim().toLowerCase());
        if (existing) homeCode = existing.code;
        else { if (pendingHome.current?.name !== newHome.trim()) pendingHome.current = { name: newHome.trim(), code: `HOME-${crypto.randomUUID().slice(0, 8).toUpperCase()}` }; const code = pendingHome.current!.code; await save({ type: "save_home", code, name: newHome.trim(), description: "" }); homeCode = code; setHome(code); }
      }
      await save({ type: "save_resource", name: name.trim(), home: homeCode, ownerId: "", profile: { roles, skills } }); onClose();
    } catch (cause) { setError(cleanError(cause)); } finally { setBusy(false); lock.current = false; }
  }
  return <dialog ref={ref} className="ts-dialog ts-person-dialog" aria-labelledby="ts-person-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}><div className="ts-dialog-header"><p className="ts-eyebrow">MAKE ROOM FOR SOMEONE GREAT</p><button className="ts-icon-button" aria-label="Close add teammate" disabled={busy} onClick={onClose}><X size={20}/></button></div><h2 id="ts-person-title">Add a teammate.</h2><p>Save their profile, then choose where they fit on your board.</p><form onSubmit={submit}><label>Full name<input autoFocus required maxLength={160} value={name} onChange={event => setName(event.target.value)}/></label><label>HOME / practice <small>Optional</small><select value={home} onChange={event => setHome(event.target.value)}><option value="">No HOME assigned</option>{homes.map(item => <option value={item.code} key={item.id}>{item.name}</option>)}<option value="new">+ Add a practice</option></select></label>{home === "new" && <label>Practice name<input required maxLength={160} placeholder="e.g. Engineering" value={newHome} onChange={event => setNewHome(event.target.value)}/></label>}<CapabilityMultiSelect kind="role" entries={data.capabilities || []} value={roles} onChange={setRoles}/><CapabilityMultiSelect kind="skill" entries={data.capabilities || []} value={skills} onChange={setSkills}/>{error && <p className="ts-inline-error" role="alert">{error}</p>}<button className="ts-primary ts-wide" disabled={busy}>{busy ? "Adding teammate…" : "Add to the workspace"}<Plus size={18}/></button></form></dialog>;
}
