"use client";
import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Inbox, RefreshCw, Search } from "lucide-react";
import type { DeskSheetView } from "@/lib/types";
import { useDeskQueue, useSandboxNow, useWorkspace } from "@/lib/client/hooks";
import { dateTime, dueState, meterLabel, money, plural, sheetLabel, spanLabel, type DueState, displayRates } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardHeader, Disclosure, PageHeader } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { Countdown } from "@/components/ui/countdown";
import { inputClass } from "@/components/ui/field";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { Segmented } from "@/components/ui/tabs";
import { RushChip } from "@/components/status";
import { SheetImage } from "@/components/jobs/sheet-image";

type Filter = "all" | "rush" | "risk" | "revised";
type StatusFilter = "any" | DeskState;

/** Where a sheet is in the review flow. */
type DeskState = "review" | "working" | "manual";

const STATE_ORDER: Record<DeskState, number> = { review: 0, working: 1, manual: 2 };
const STATE_TITLE: Record<DeskState, string> = {
  review: "Ready for review: Claude took these off, a person approves them",
  working: "Claude working",
  manual: "Taken off by hand (Claude failed, or a reviewer started measuring)",
};

export function deskState(s: Pick<DeskSheetView, "status" | "ai">): DeskState {
  if (s.status === "review") return "review";
  if (s.ai && (s.ai.status === "running" || s.ai.status === "waiting") && s.status === "queued") return "working";
  if (s.ai?.status === "running") return "working";
  return "manual";
}

function RiskChip({ state, now, dueAt }: { state: DueState; now: number | null; dueAt: string | null }) {
  if (state === "late")
    return (
      <Chip tone="bad" dot title="Delivered now, this sheet is late and its charge is credited back automatically.">
        Late: will be credited
      </Chip>
    );
  if (state === "soon")
    return (
      <Chip tone="warn" dot title="Less than 2 hours to the promised time.">
        At risk{now != null && dueAt ? `: ${spanLabel(new Date(dueAt).getTime() - now)} left` : ""}
      </Chip>
    );
  if (state === "ok")
    return (
      <Chip tone="ok" dot>
        On time
      </Chip>
    );
  return <Chip>No due time</Chip>;
}

function kindLabel(s: DeskSheetView & { addendumNumber?: number | null }) {
  if (s.kind === "revised") return s.addendumNumber ? `Revised in Addendum ${s.addendumNumber}` : "Revised in an addendum";
  if (s.kind === "added") return "Added in an addendum";
  return "First takeoff";
}

function Thumb({ sheet }: { sheet: DeskSheetView }) {
  return (
    <div className="hidden h-12 w-[68px] shrink-0 overflow-hidden rounded-md border border-line bg-white shadow-[0_1px_2px_rgb(22_24_29/0.06)] sm:block">
      {sheet.thumbUrl ? (
        <SheetImage src={sheet.thumbUrl} alt="" className="h-full w-full" />
      ) : (
        <div className="flex h-full items-center justify-center text-[10px] text-faint">No image</div>
      )}
    </div>
  );
}

export function DeskQueue() {
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const { sheets, recent, loading, error, refresh, validating, scope: served } = useDeskQueue(scope, 10_000);
  // Faster while Claude is working, so sheets move to "Ready for review" within seconds of finishing.
  const working = (sheets ?? []).some((s) => deskState(s) === "working");
  useDeskQueue(scope, working ? 4000 : undefined);
  // Reading the workspace also tells us the sandbox clock time, which decides what is late.
  const { workspace } = useWorkspace();
  const now = useSandboxNow();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState<StatusFilter>("any");
  const [q, setQ] = useState("");

  const rows = useMemo(() => {
    const list = sheets ?? [];
    const needle = q.trim().toLowerCase();
    const filtered = list.filter((s) => {
      if (status !== "any" && deskState(s) !== status) return false;
      if (filter === "rush" && !s.rush) return false;
      if (filter === "revised" && s.kind !== "revised") return false;
      if (filter === "risk") {
        const st = dueState(s.dueAt, now);
        if (st !== "late" && st !== "soon") return false;
      }
      if (needle) {
        const hay = `${s.sheetNumber ?? ""} ${s.title ?? ""} ${s.jobName} ${s.companyName}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    // Ready for review first, then Claude working, then sheets taken off by hand; soonest promised time first in each.
    return filtered
      .map((s, i) => ({ s, i }))
      .sort((a, b) => STATE_ORDER[deskState(a.s)] - STATE_ORDER[deskState(b.s)] || a.i - b.i)
      .map((x) => x.s);
  }, [sheets, q, status, filter, now]);

  const counts = useMemo(() => {
    const list = sheets ?? [];
    let rush = 0;
    let risk = 0;
    let late = 0;
    let cents = 0;
    let priced = 0;
    for (const s of list) {
      if (s.rush) rush++;
      const st = dueState(s.dueAt, now);
      if (st === "late") late++;
      if (st === "soon") risk++;
      if (s.priceCents != null) {
        cents += s.priceCents + (s.rush ? displayRates().rushCents : 0);
        priced++;
      }
    }
    const byState = { review: 0, working: 0, manual: 0 } as Record<DeskState, number>;
    for (const s of list) byState[deskState(s)]++;
    return { total: list.length, rush, risk, late, cents, priced, byState };
  }, [sheets, now]);

  const recentOnTime = recent.filter((r) => !r.late).length;
  const nextReview = (sheets ?? []).find((s) => deskState(s) === "review") ?? null;
  const filterHint = [
    q.trim() ? `"${q.trim()}"` : null,
    filter === "rush" ? "rush" : filter === "risk" ? "late or at risk" : filter === "revised" ? "revised" : null,
    status === "review" ? "ready for review" : status === "working" ? "Claude working" : status === "manual" ? "by hand" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageHeader
        eyebrow="Estimating desk, India"
        title="Review queue"
        description="Claude Sonnet 5.5 takes off each sheet a customer sends. Check its lines against the drawing and approve: approving bills the sheet. A sheet approved after its promised time is credited back."
        actions={
          <>
            <Segmented
              label="Whose sheets"
              value={scope}
              onChange={setScope}
              options={[
                { key: "mine", label: "This demo customer", title: "Only the workspace started in this browser" },
                { key: "all", label: "All customers" },
              ]}
            />
            <Button size="sm" variant="ghost" onClick={() => void refresh()} loading={validating && !loading} icon={<RefreshCw className="size-3.5" aria-hidden />}>
              Refresh
            </Button>
          </>
        }
      />

      {scope === "mine" && served === "all" && sheets ? (
        <p className="-mt-3 mb-5 text-[13px] text-muted">
          This browser has no demo workspace, so the queue shows every customer.{" "}
          <a href="/start" className="font-medium text-accent hover:underline">
            Start as Lone Star Drywall
          </a>{" "}
          to follow one customer end to end.
        </p>
      ) : null}

      {sheets && sheets.length ? (
        <Card className={cn("mb-6", nextReview && "border-accent-line")}>
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-5">
            <div className="min-w-0">
              <p className="text-[16px] font-semibold tracking-tight text-ink">
                {nextReview
                  ? `${plural(counts.byState.review, "sheet")} ready for review`
                  : counts.byState.working
                    ? `Claude is taking off ${plural(counts.byState.working, "sheet")}`
                    : `${plural(counts.byState.manual, "sheet")} to take off by hand`}
              </p>
              <p className="mt-0.5 text-[13px] text-muted">
                {[
                  counts.byState.working && nextReview ? `${counts.byState.working} with Claude` : null,
                  counts.byState.manual && (nextReview || counts.byState.working) ? `${counts.byState.manual} by hand` : null,
                  counts.late ? `${counts.late} past the promised time` : null,
                  counts.risk ? `${counts.risk} with under 2 hours left` : null,
                  `${money(counts.cents)} billed when approved`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {nextReview ? (
              <ButtonLink href={`/desk/sheets/${nextReview.id}`} variant="primary">
                Review {sheetLabel(nextReview)}
                <ChevronRight className="size-3.5" aria-hidden />
              </ButtonLink>
            ) : counts.byState.working ? (
              <p className="text-[13px] text-muted">Sheets move to review on their own, usually in one to three minutes.</p>
            ) : null}
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader
          title="Sheets at the desk"
          description={sheets ? (rows.length === counts.total ? plural(counts.total, "sheet") : `${rows.length} of ${plural(counts.total, "sheet")} shown`) : undefined}
        />
        {sheets && sheets.length ? (
          <div className="border-b border-line px-6 py-3">
            <Disclosure inline summary="Search and filter" hint={filterHint || undefined} defaultOpen={!!filterHint}>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <label className="relative">
                  <span className="sr-only">Search sheets</span>
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Sheet, job or customer"
                    className={cn(inputClass, "h-8 w-52 pl-8 text-[13px]")}
                  />
                </label>
                <Segmented
                  size="xs"
                  label="Filter"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { key: "all", label: "All" },
                    { key: "rush", label: "Rush" },
                    { key: "risk", label: "Late or at risk" },
                    { key: "revised", label: "Revised" },
                  ]}
                />
                <Segmented
                  size="xs"
                  label="Status"
                  value={status}
                  onChange={setStatus}
                  options={[
                    { key: "any", label: "Any status" },
                    { key: "review", label: `Ready for review (${counts.byState.review})` },
                    { key: "working", label: `Claude working (${counts.byState.working})` },
                    { key: "manual", label: `By hand (${counts.byState.manual})` },
                  ]}
                />
              </div>
            </Disclosure>
          </div>
        ) : null}
        {loading && !sheets ? (
          <TableSkeleton rows={4} />
        ) : error && !sheets ? (
          <ErrorState title="The queue did not load" message={error.message} onRetry={() => void refresh()} />
        ) : !sheets || sheets.length === 0 ? (
          <EmptyState
            icon={<Inbox className="size-6" aria-hidden />}
            title="Nothing waiting at the desk"
            action={
              workspace ? (
                <ButtonLink href="/app/jobs/new" variant="primary" size="sm">
                  Send a job as the customer
                </ButtonLink>
              ) : (
                <a href="/start" className="text-[13px] font-medium text-accent hover:underline">
                  Start as Lone Star Drywall
                </a>
              )
            }
          >
            {workspace
              ? "Submit a job as the customer. Its drywall and paint sheets come here, Claude takes them off, and you approve them."
              : "Start a demo customer and submit a job. Its drywall and paint sheets come here for review."}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState title="No sheets match these filters">
            <button type="button" className="font-medium text-accent hover:underline" onClick={() => (setFilter("all"), setStatus("any"), setQ(""))}>
              Clear filters
            </button>
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-line md:hidden">
              {rows.map((s, idx) => {
                const st = dueState(s.dueAt, now);
                const href = `/desk/sheets/${s.id}`;
                const group = deskState(s);
                const newGroup = idx === 0 || deskState(rows[idx - 1]) !== group;
                return (
                  <Fragment key={s.id}>
                    {newGroup ? (
                      <li className="bg-sunken/70 px-5 py-2 text-[12px] font-medium text-ink-2">
                        {STATE_TITLE[group]} · {rows.filter((r) => deskState(r) === group).length}
                      </li>
                    ) : null}
                    <li className={cn("px-5 py-4", st === "late" && "bg-bad-soft/40")}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <Link href={href} className="font-mono text-[14px] font-semibold text-ink">
                            {sheetLabel(s)}
                          </Link>
                          <p className="truncate text-[12px] text-muted">{s.title ?? "Untitled sheet"}</p>
                          <p className="mt-0.5 truncate text-[12px] text-ink-2">
                            {s.companyName} · {s.jobName}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-[14px] font-semibold text-ink tabular">{money(s.priceCents)}</span>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Countdown at={s.dueAt} className="text-[12px]" showIcon />
                          {st === "late" || st === "soon" ? <RiskChip state={st} now={now} dueAt={s.dueAt} /> : null}
                          {s.rush ? <RushChip /> : null}
                        </div>
                        <ButtonLink href={href} size="sm" variant={group === "review" ? "primary" : "secondary"}>
                          {group === "review" ? "Review" : group === "working" ? "Watch" : s.status === "in_progress" ? "Continue" : "Open"}
                          <ChevronRight className="size-3.5" aria-hidden />
                        </ButtonLink>
                      </div>
                    </li>
                  </Fragment>
                );
              })}
            </ul>
            <div className="hidden md:block">
              <Table>
                <THead>
                  <tr>
                    <TH>Promised by</TH>
                    <TH>Sheet</TH>
                    <TH>Customer and job</TH>
                    <TH className="text-right">Bills on approval</TH>
                    <TH className="w-px">
                      <span className="sr-only">Open</span>
                    </TH>
                  </tr>
                </THead>
                <tbody>
                  {rows.map((s, idx) => {
                    const st = dueState(s.dueAt, now);
                    const href = `/desk/sheets/${s.id}`;
                    const group = deskState(s);
                    const newGroup = idx === 0 || deskState(rows[idx - 1]) !== group;
                    return (
                      <Fragment key={s.id}>
                      {newGroup ? (
                        <tr className="border-t border-line bg-sunken/70">
                          <td colSpan={5} className="px-6 py-2 text-[12px] font-medium text-ink-2">
                            {STATE_TITLE[group]} · {rows.filter((r) => deskState(r) === group).length}
                          </td>
                        </tr>
                      ) : null}
                      <TR
                        className={cn("cursor-pointer hover:bg-sunken/60", st === "late" && "bg-bad-soft/40")}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a,button")) return;
                          router.push(href);
                        }}
                      >
                        <TD>
                          <Countdown at={s.dueAt} className="text-[13px]" showIcon />
                          <div className="mt-0.5 text-[12px] text-muted">{dateTime(s.dueAt)}</div>
                          {st === "late" || st === "soon" ? (
                            <div className="mt-1">
                              <RiskChip state={st} now={now} dueAt={s.dueAt} />
                            </div>
                          ) : null}
                        </TD>
                        <TD>
                          <div className="flex items-center gap-3">
                            <Thumb sheet={s} />
                            <div className="min-w-0">
                              <Link href={href} className="font-mono text-[13px] font-semibold text-ink hover:text-accent">
                                {sheetLabel(s)}
                              </Link>
                              <div className="max-w-[260px] truncate text-[12px] text-muted" title={s.title ?? undefined}>
                                {s.title ?? "Untitled sheet"}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span className={cn("text-[11px] font-medium", s.kind === "revised" ? "text-accent" : "text-muted")}>{kindLabel(s)}</span>
                                {s.rush ? <RushChip /> : null}
                              </div>
                            </div>
                          </div>
                        </TD>
                        <TD>
                          <div className="text-[13px] font-medium text-ink">{s.companyName}</div>
                          <div className="max-w-[220px] truncate text-[12px] text-muted">{s.jobName}</div>
                        </TD>
                        <TD className="text-right">
                          <div className="font-mono text-[13px] text-ink tabular">{money(s.priceCents)}</div>
                          <div className="text-[11px] text-muted">
                            {s.kind === "revised" ? meterLabel("sheets_revised") : meterLabel("sheets_taken_off")}
                            {s.rush ? ` + ${money(displayRates().rushCents)} rush` : ""}
                          </div>
                        </TD>
                        <TD>
                          <ButtonLink href={href} size="sm" variant={group === "review" ? "primary" : "secondary"}>
                            {group === "review" ? "Review" : group === "working" ? "Watch" : s.status === "in_progress" ? "Continue" : "Open"}
                            <ChevronRight className="size-3.5" aria-hidden />
                          </ButtonLink>
                        </TD>
                      </TR>
                      </Fragment>
                    );
                  })}
                </tbody>
              </Table>
            </div>
          </>
        )}
      </Card>

      <Disclosure
        bare
        className="mt-6"
        summary="Delivered recently"
        hint={recent.length ? `${recentOnTime} of ${plural(recent.length, "sheet")} on time` : "none yet"}
      >
        <Card>
          {recent.length === 0 ? (
            <p className="px-6 py-6 text-[13px] text-muted">{loading ? "Loading" : "No deliveries yet."}</p>
          ) : (
            <Table>
              <THead>
                <tr>
                  <TH>Delivered</TH>
                  <TH>Sheet</TH>
                  <TH>Customer and job</TH>
                  <TH>Timing</TH>
                  <TH className="text-right">Billed</TH>
                </tr>
              </THead>
              <tbody>
                {recent.map((s) => (
                  <TR key={s.id} className="hover:bg-sunken/60">
                    <TD className="text-[13px] whitespace-nowrap text-ink-2">{dateTime(s.deliveredAt)}</TD>
                    <TD>
                      <Link href={`/desk/sheets/${s.id}`} className="font-mono text-[13px] font-semibold text-ink hover:text-accent">
                        {sheetLabel(s)}
                      </Link>
                      <div className="max-w-[240px] truncate text-[12px] text-muted">{s.title ?? "Untitled sheet"}</div>
                    </TD>
                    <TD>
                      <div className="text-[13px] text-ink">{s.companyName}</div>
                      <div className="max-w-[220px] truncate text-[12px] text-muted">{s.jobName}</div>
                    </TD>
                    <TD>
                      {s.late ? (
                        <Chip tone="warn" dot title="Delivered after the promised time; the charge was credited back.">
                          Late · credited
                        </Chip>
                      ) : (
                        <Chip tone="ok" dot>
                          On time
                        </Chip>
                      )}
                    </TD>
                    <TD className="text-right">
                      <div className="font-mono text-[13px] tabular">{s.billedMeter ? money(s.priceCents) : money(0)}</div>
                      <div className="text-[11px] text-muted">{s.billedMeter ? meterLabel(s.billedMeter) : "Not billed"}</div>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </Disclosure>
    </>
  );
}
