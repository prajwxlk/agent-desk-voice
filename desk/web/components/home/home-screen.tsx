"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, FileText, LayoutGrid, Plus, Search, SquareTerminal } from "lucide-react";
import type { SessionCardDTO } from "@server/types";
import { api, useDeskMutation, useSessions } from "@/lib/api";
import { ago, placeLabel, useNow } from "@/lib/format";
import { VoiceClient } from "@/lib/voice";
import { useDesk } from "@/components/desk-shell";
import { HoverPanel } from "@/components/hover-panel";
import { MiniThumb, ProgressBar, QuestionForm } from "@/components/desk-ui";
import { SoundToggle } from "@/components/sound-toggle";
import { TalkButton } from "@/components/voice/talk-button";
import { VoiceOrb } from "@/components/voice/voice-orb";
import { isLive, useVoiceKeys, useVoiceValue } from "@/components/voice/use-voice";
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

  // Voice mode lives here: talk while the cards update. Leaving Home hangs up.
  const [voice] = React.useState(() => new VoiceClient());
  const live = useVoiceValue(voice, isLive);
  const focus = useVoiceValue(voice, (s) => s.focus);
  const voiceError = useVoiceValue(voice, (s) => (s.status === "error" ? s.error : undefined));
  useVoiceKeys(voice);
  React.useEffect(() => () => voice.end(), [voice]);
  React.useEffect(() => {
    if (voiceError) toast.error(voiceError);
  }, [voiceError]);
  // When voice moves to a card in another project, show all projects (once per move: the picker stays yours).
  const focusProject = cards.find((c) => c.id === focus)?.project.id;
  const [shownFocus, setShownFocus] = React.useState<string | undefined>();
  if (focus && focusProject && focus !== shownFocus) {
    setShownFocus(focus);
    if (project !== "all" && focusProject !== project) setProject("all");
  }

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

      <div className="relative flex min-w-0 flex-1 flex-col">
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
            <TalkButton client={voice} />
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
                data-column={col.id}
                aria-labelledby={`h-${col.id}`}
                className={cn(
                  "desk-scroll flex min-h-0 flex-col gap-2.5 overflow-auto rounded-[14px] border border-border bg-desk-subtle p-3",
                  // Room to scroll the last cards up from under the orb.
                  live && "pb-[136px]",
                )}
              >
                <div className="flex items-center gap-2 px-1 py-0.5">
                  <h2 id={`h-${col.id}`} className="m-0 text-sm font-semibold">
                    {col.title}
                  </h2>
                  <span className={cn("rounded-md px-2 py-px text-xs font-medium", col.badge)}>{isLoading ? "…" : list.length}</span>
                </div>
                {list.map((c) => (
                  <SessionCard key={c.id} card={c} now={now} focused={c.id === focus} />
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

        {live && <VoiceOrb client={voice} className="absolute bottom-3 left-1/2 z-40 -translate-x-1/2 max-[860px]:fixed" />}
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

/** Ring colour of a card voice is talking about: its column's state colour. */
const FOCUS_RING: Record<SessionCardDTO["column"], string> = { needs: "#d97706", running: "#2563eb", review: "#059669", ended: "#a3a3a3" };

/** Scroll a card into its column's view, clear of the voice orb when the orb is over that column. */
function reveal(el: HTMLElement, smooth: boolean) {
  const behavior: ScrollBehavior = smooth ? "smooth" : "auto";
  const box = el.closest<HTMLElement>("[data-column]");
  // Narrow screens scroll the page, not the column.
  if (!box || box.scrollHeight <= box.clientHeight + 1) return el.scrollIntoView({ block: "nearest", behavior });
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const orb = document.querySelector("[data-voice-orb]")?.getBoundingClientRect();
  const top = b.top + 12;
  const bottom = orb && orb.left < b.right && orb.right > b.left ? Math.min(b.bottom, orb.top) - 12 : b.bottom - 12;
  const dy = r.top < top || r.height > bottom - top ? r.top - top : r.bottom > bottom ? r.bottom - bottom : 0;
  if (Math.abs(dy) > 1) box.scrollBy({ top: dy, behavior });
}

function SessionCard({ card, now, focused }: { card: SessionCardDTO; now: number; focused: boolean }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  // The details stay mounted while they fold away.
  const [wasFocused, setWasFocused] = React.useState(focused);
  const [closing, setClosing] = React.useState(false);
  if (wasFocused !== focused) {
    setWasFocused(focused);
    setClosing(!focused);
  }

  // Bring it into view, and again once it has opened (or after it moved to another column).
  React.useEffect(() => {
    const el = ref.current;
    if (!focused || !el) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    reveal(el, smooth);
    const t = setTimeout(() => reveal(el, smooth), 360);
    return () => clearTimeout(t);
  }, [focused]);

  const ring = FOCUS_RING[card.column];
  return (
    <div
      ref={ref}
      data-session={card.id}
      data-focused={focused || undefined}
      style={
        focused
          ? {
              boxShadow: `0 0 0 2px ${ring}, 0 0 0 6px color-mix(in srgb, ${ring} 14%, transparent), 0 10px 28px -8px color-mix(in srgb, ${ring} 45%, transparent)`,
            }
          : undefined
      }
      className={cn(
        "flex-none rounded-xl border bg-white transition-[border-color,box-shadow] duration-300",
        focused ? "border-transparent" : "border-border shadow-[0_1px_2px_rgba(0,0,0,.05)] hover:border-desk-input has-[>a:focus-visible]:border-desk-strong",
      )}
    >
      <HoverPanel
        // Its details are already open below it.
        open={open && !focused}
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
            className="flex flex-col gap-2 rounded-xl p-3.5 text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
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
      <div
        className="desk-expand"
        style={{ gridTemplateRows: focused ? "1fr" : "0fr" }}
        inert={!focused}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && !focused) setClosing(false);
        }}
      >
        <div className="min-h-0 overflow-hidden">{(focused || closing) && <CardDetails card={card} now={now} />}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shared by the hover card and the open card

function previewLabel(card: SessionCardDTO, now: number): { label: string; tone: string } {
  const q = card.question;
  const label =
    card.column === "needs"
      ? q
        ? `Needs your answer · asked ${ago(q.askedAt, now)}`
        : `Needs you · ${ago(card.stateSince, now)}`
      : card.column === "review"
        ? `Finished ${ago(card.stateSince, now)} · needs your review`
        : "Working now";
  const tone = card.column === "needs" ? "text-needs-ink" : card.column === "review" ? "text-finished-ink" : "text-working-ink";
  return { label, tone };
}

function useAnswer(card: SessionCardDTO, onDone?: () => void) {
  return useDeskMutation((a: string) => api.answer(card.id, { questionId: card.question?.id, answer: a }), {
    onSuccess: (_o, a) => {
      toast(`Answered: ${a}. The session picks up from here.`);
      onDone?.();
    },
    onError: (e) => toast.error(e.message),
  });
}

// ---------------------------------------------------------------- open card: what voice is talking about, in place

function CardDetails({ card, now }: { card: SessionCardDTO; now: number }) {
  const answer = useAnswer(card);
  const q = card.question;
  const p = card.preview;
  const { label, tone } = previewLabel(card, now);
  // A question carries its own context; otherwise say what it is for and where it is.
  const rows: Array<[string, React.ReactNode]> = [];
  if (!q && card.goal) rows.push(["Goal", card.goal]);
  if (!q && card.column !== "review") rows.push(["Now", p.now]);
  if (card.column !== "needs" && p.latest) rows.push(["Latest", p.latest]);
  if (!q) rows.push(["Changes", p.changes]);
  if (!q && p.shots.total)
    rows.push([
      "Before/after",
      <span key="shots" className="flex items-center gap-1.5">
        {p.shots.pairs.slice(0, 1).map((pair) => (
          <span key={pair.id} className="flex items-center gap-1">
            <MiniThumb pair={pair} side="before" />
            <MiniThumb pair={pair} side="after" />
          </span>
        ))}
        <span className="ml-1 whitespace-nowrap">
          {p.shots.captured} of {p.shots.total}
        </span>
      </span>,
    ]);

  return (
    <div className="flex flex-col gap-3 border-t border-desk-line px-3.5 pt-3 pb-3.5">
      <div className={cn("text-xs font-semibold", tone)}>{label}</div>
      {q ? (
        <>
          {q.context && <p className="m-0 text-[13px] leading-[1.5] text-desk-body">{q.context}</p>}
          <QuestionForm question={q} compact pending={answer.isPending} onAnswer={(a) => answer.mutate(a)} />
        </>
      ) : (
        card.blocked?.command && (
          <p className="m-0 text-[13px] leading-[1.5] text-desk-body">
            Run <code className="rounded bg-desk-fill px-1 py-0.5 font-mono text-xs">{card.blocked.command}</code> to answer it in Claude Code, or open the session.
          </p>
        )
      )}
      {rows.length > 0 && (
        <dl className="m-0 flex flex-col gap-1.5">
          {rows.map(([k, v]) => (
            <div key={k} className="flex gap-2.5">
              <dt className="w-[78px] flex-none text-xs leading-[1.6] text-desk-quiet">{k}</dt>
              <dd className="m-0 min-w-0 flex-1 text-[13px] leading-[1.45] text-desk-body">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <div>
        <Link
          href={`/s/${card.id}`}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-desk-input bg-white px-3 text-[13px] font-medium hover:bg-desk-fill"
        >
          {card.column === "review" ? "Review it" : "Open session"}
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- hover card: a small session page

function SessionPreview({ card, now, onDone }: { card: SessionCardDTO; now: number; onDone: () => void }) {
  const router = useRouter();
  const answer = useAnswer(card, onDone);
  const q = card.question;
  const { label, tone: labelTone } = previewLabel(card, now);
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
