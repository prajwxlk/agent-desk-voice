"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, FileText, LayoutGrid, Mic, Plus, Search, SquareTerminal } from "lucide-react";
import type { SessionCardDTO } from "@server/types";
import { api, useDeskMutation, useSessions } from "@/lib/api";
import { ago, placeLabel, useNow } from "@/lib/format";
import { useDesk } from "@/components/desk-shell";
import { HoverPanel } from "@/components/hover-panel";
import { MiniThumb, ProgressBar, QuestionForm } from "@/components/desk-ui";
import { SoundToggle } from "@/components/sound-toggle";
import { cn } from "@/lib/utils";

const COLUMNS = [
  { id: "needs", title: "Needs you", badge: "bg-needs text-needs-ink", empty: "Nothing needs you" },
  { id: "running", title: "Running", badge: "bg-working text-working-ink", empty: "Nothing is running" },
  { id: "review", title: "Ready to review", badge: "bg-finished text-finished-ink", empty: "Nothing to review" },
] as const;

export function HomeScreen() {
  const desk = useDesk();
  const { data, isLoading, error } = useSessions();
  const [project, setProject] = React.useState<string>("all");
  const now = useNow();
  const cards = data?.cards ?? [];
  const projects = data?.projects ?? [];
  const shown = cards.filter((c) => project === "all" || c.project.id === project);
  const count = (p: string) => cards.filter((c) => p === "all" || c.project.id === p).length;

  return (
    <div className="relative flex h-dvh min-h-[600px] overflow-hidden bg-white text-foreground max-[860px]:h-auto max-[860px]:flex-col max-[860px]:overflow-visible">
      <aside className="flex w-[232px] flex-none flex-col gap-5 border-r border-border bg-desk-subtle px-3 py-4 max-[860px]:w-auto">
        <div className="flex items-center gap-2 px-2 text-[15px] font-semibold">
          <span aria-hidden="true" className="size-[22px] rounded-md bg-[#171717]" />
          Agent desk
        </div>
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          <Link href="/" aria-current="page" className="flex h-[34px] items-center gap-2 rounded-lg bg-desk-pressed px-2 text-sm font-medium">
            <LayoutGrid className="size-4" aria-hidden="true" />
            Sessions
          </Link>
          <Link href="/voice" className="flex h-[34px] items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-desk-pressed">
            <Mic className="size-4" aria-hidden="true" />
            Voice
          </Link>
          <button type="button" onClick={() => desk.openContext()} className="flex h-[34px] cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm font-medium hover:bg-desk-pressed">
            <FileText className="size-4" aria-hidden="true" />
            Context
          </button>
          <Link href="/claude" className="flex h-[34px] items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-desk-pressed">
            <SquareTerminal className="size-4" aria-hidden="true" />
            Claude Code
          </Link>
          <SoundToggle />
        </nav>
        <div className="flex min-h-0 flex-col gap-0.5">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-xs font-medium text-desk-mid">Projects</span>
            <button type="button" aria-label="New project" onClick={desk.openNewProject} className="cursor-pointer rounded p-0.5 text-desk-mid hover:bg-desk-pressed">
              <Plus className="size-3.5" />
            </button>
          </div>
          {[{ id: "all", name: "All projects" }, ...projects].map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={project === p.id}
              onClick={() => setProject(p.id)}
              className={cn(
                "flex h-8 cursor-pointer items-center justify-between rounded-lg px-2 text-left text-sm hover:bg-desk-pressed",
                project === p.id ? "bg-desk-pressed font-medium" : "font-normal",
              )}
            >
              <span className="truncate">{p.name}</span>
              <span className="text-xs text-desk-mid">{count(p.id)}</span>
            </button>
          ))}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-16 flex-none flex-wrap items-center justify-between gap-3 px-6">
          <h1 className="m-0 text-xl font-semibold tracking-[-0.01em]">Sessions</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={desk.openCommand}
              className="flex h-9 w-[280px] max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-white px-2.5 text-left text-sm text-desk-quiet hover:border-desk-input"
            >
              <Search className="size-4" aria-hidden="true" />
              <span className="flex-1">Search or run a command</span>
              <kbd className="rounded bg-desk-fill px-1.5 py-px font-sans text-xs text-desk-mid">Ctrl K</kbd>
            </button>
            <button
              type="button"
              onClick={() => desk.openNewSession({ projectId: project !== "all" ? project : undefined })}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#171717] bg-[#171717] px-3.5 text-sm font-medium text-[#fafafa] hover:bg-[#262626]"
            >
              <Plus className="size-4" aria-hidden="true" />
              New session
            </button>
          </div>
        </header>

        {error && (
          <p role="alert" className="mx-6 mb-3 rounded-[10px] bg-needs px-3 py-2 text-[13px] text-needs-ink">
            Cannot reach the desk server: {(error as Error).message}
          </p>
        )}

        <div className="grid min-h-0 flex-1 grid-cols-3 gap-4 px-6 pb-6 max-[860px]:flex max-[860px]:flex-col">
          {COLUMNS.map((col) => {
            const list = shown.filter((c) => c.column === col.id);
            return (
              <section
                key={col.id}
                aria-labelledby={`h-${col.id}`}
                className="desk-scroll flex min-h-0 flex-col gap-2.5 overflow-auto rounded-[14px] border border-border bg-desk-subtle p-3"
              >
                <div className="flex items-center gap-2 px-1 py-0.5">
                  <h2 id={`h-${col.id}`} className="m-0 text-sm font-semibold">
                    {col.title}
                  </h2>
                  <span className={cn("rounded-md px-2 py-px text-xs font-medium", col.badge)}>{isLoading ? "…" : list.length}</span>
                </div>
                {list.map((c) => (
                  <SessionCard key={c.id} card={c} now={now} />
                ))}
                {!isLoading && list.length === 0 && (
                  <p className="m-0 px-1 py-3 text-[13px] text-desk-mid">
                    {col.empty}
                    {project !== "all" ? " in this project." : "."}
                  </p>
                )}
                {col.id === "needs" && !isLoading && cards.length === 0 && (
                  <div className="mt-2 rounded-xl border border-dashed border-desk-input bg-white p-4 text-[13px] leading-normal text-desk-mid">
                    No sessions yet. Start one with <strong className="font-medium text-foreground">New session</strong>, or run <code className="font-mono">npm run desk:seed</code> to see the sample sessions.
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- card

function stateLineClass(c: SessionCardDTO) {
  if (c.column === "needs") return "rounded-md bg-needs px-2 py-1.5 text-needs-ink";
  if (c.column === "review") return "rounded-md bg-finished px-2 py-1.5 text-finished-ink";
  return "text-desk-body";
}

function SessionCard({ card, now }: { card: SessionCardDTO; now: number }) {
  const [open, setOpen] = React.useState(false);
  return (
    <HoverPanel
      open={open}
      onOpenChange={setOpen}
      openOnClick={false}
      side="right"
      align="start"
      sideOffset={12}
      label={`${card.title}, preview`}
      className="w-[744px] max-w-[calc(100vw-48px)] rounded-[14px] border-desk-input px-5 pt-5 pb-[22px] shadow-[0_24px_60px_rgba(0,0,0,.18)]"
      trigger={
        <Link
          href={`/s/${card.id}`}
          className="flex flex-col gap-2 rounded-xl border border-border bg-white p-3.5 text-foreground shadow-[0_1px_2px_rgba(0,0,0,.05)] outline-none hover:border-desk-input focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          <span className="flex justify-between gap-2 text-xs text-desk-quiet">
            <span className="truncate">
              {card.project.name} · {placeLabel(card.place)}
            </span>
            <span className="flex-none">{ago(card.stateSince, now)}</span>
          </span>
          <span className="text-[15px] leading-[1.3] font-semibold">{card.title}</span>
          <span className={cn("text-[13px] leading-[1.4]", stateLineClass(card))}>{card.stateLine}</span>
          {card.clash && (
            // --- claims ---
            <span className="truncate text-xs text-desk-quiet" title={`Waiting for ${card.clash.path} · ${card.clash.holderTitle} is editing it`}>
              Waiting for {card.clash.path} · {card.clash.holderTitle} is editing it
            </span>
          )}
          <ProgressBar done={card.progress.done} total={card.progress.total} />
          <span className="text-xs text-desk-quiet">{card.meta}</span>
        </Link>
      }
    >
      <SessionPreview card={card} now={now} onDone={() => setOpen(false)} />
    </HoverPanel>
  );
}

// ---------------------------------------------------------------- hover card: a small session page

function SessionPreview({ card, now, onDone }: { card: SessionCardDTO; now: number; onDone: () => void }) {
  const router = useRouter();
  const answer = useDeskMutation((a: string) => api.answer(card.id, { questionId: card.question?.id, answer: a }), {
    onSuccess: (_o, a) => {
      toast(`Answered: ${a}. The session picks up from here.`);
      onDone();
    },
    onError: (e) => toast.error(e.message),
  });
  const q = card.question;
  const label =
    card.column === "needs"
      ? q
        ? `Needs your answer · asked ${ago(q.askedAt, now)}`
        : `Needs you · ${ago(card.stateSince, now)}`
      : card.column === "review"
        ? `Finished ${ago(card.stateSince, now)} · needs your review`
        : "Working now";
  const labelTone = card.column === "needs" ? "text-needs-ink" : card.column === "review" ? "text-finished-ink" : "text-working-ink";
  const p = card.preview;
  const rows: Array<[string, React.ReactNode]> = [
    ["Goal", <span className="line-clamp-2">{card.goal ?? "Not set yet"}</span>],
    ["Now", p.now],
    ["Changes", p.changes],
    [
      "Before and after",
      p.shots.total ? (
        <span className="flex items-center gap-1.5">
          {p.shots.pairs.slice(0, 1).map((pair) => (
            <span key={pair.id} className="flex items-center gap-1">
              <MiniThumb pair={pair} side="before" />
              <MiniThumb pair={pair} side="after" />
            </span>
          ))}
          <span className="ml-1 whitespace-nowrap">
            {p.shots.captured} of {p.shots.total}
          </span>
        </span>
      ) : (
        "Nothing captured yet"
      ),
    ],
    ["Suggested next", p.suggestedCount ? `${p.suggestedCount} you could start` : "None yet"],
    ["Context", `Reads ${p.notesCount} note${p.notesCount === 1 ? "" : "s"}`],
  ];

  return (
    <div className="flex flex-col gap-[18px]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-desk-quiet">
            {card.project.name} · {placeLabel(card.place)} · {card.progress.done} of {card.progress.total} tasks done
          </div>
          <div className="mt-0.5 text-lg font-semibold tracking-[-0.01em]">{card.title}</div>
        </div>
        <Link
          href={`/s/${card.id}`}
          className="inline-flex h-8 flex-none items-center gap-1.5 rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-desk-fill"
        >
          Open session
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
      <div className="flex items-start gap-8 max-[860px]:flex-col">
        <section className="flex min-w-0 flex-[3] flex-col gap-2.5" aria-label="What it needs">
          <div className={cn("text-xs font-semibold", labelTone)}>{label}</div>
          {q ? (
            <>
              <div className="text-2xl leading-[1.2] font-semibold tracking-[-0.02em]">{q.question}</div>
              <p className="m-0 text-[13px] leading-[1.55] text-desk-body">{q.context}</p>
              <QuestionForm question={q} compact pending={answer.isPending} onAnswer={(a) => answer.mutate(a)} />
            </>
          ) : (
            <>
              <div className="text-2xl leading-[1.2] font-semibold tracking-[-0.02em]">
                {card.column === "review" ? "Ready to merge?" : card.column === "needs" ? card.stateLine.replace(/^Permission: /, "Permission: ") : p.now}
              </div>
              {card.blocked?.command && (
                <p className="m-0 text-[13px] leading-[1.55] text-desk-body">
                  Run <code className="rounded bg-desk-fill px-1 py-0.5 font-mono text-xs">{card.blocked.command}</code> to answer it in Claude Code, or open the session.
                </p>
              )}
              <div>
                <button
                  type="button"
                  onClick={() => router.push(`/s/${card.id}`)}
                  className="inline-flex h-[30px] cursor-pointer items-center rounded-lg border border-desk-input bg-white px-3 text-[13px] font-medium hover:bg-desk-fill"
                >
                  {card.column === "review" ? "Review it" : "Open session"}
                </button>
              </div>
            </>
          )}
        </section>
        <nav aria-label="Session details" className="flex min-w-0 flex-[2] flex-col">
          <div className="pb-1.5 text-xs font-medium text-desk-quiet">Everything else</div>
          {rows.map(([k, v]) => (
            <Link key={k} href={`/s/${card.id}`} className="flex items-center gap-2.5 border-t border-border px-0.5 py-2.5 hover:bg-desk-subtle">
              <span className="w-[100px] flex-none text-xs text-desk-quiet">{k}</span>
              <span className="min-w-0 flex-1 text-[13px] leading-[1.4]">{v}</span>
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
