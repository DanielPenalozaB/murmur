import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { ipc } from "../../lib/ipc";
import { useNav } from "../../lib/nav";
import { shortcutLabel, shortcutProblem } from "./moments";

/** One line with the call shortcuts (mark a moment, quick note) that work from any app
 * while recording; ⓘ explains them. A shortcut another app holds is flagged here, since
 * pressing it during a call would otherwise just do nothing. */
export function CallShortcuts({
  className = "",
  centered = false,
}: {
  className?: string;
  centered?: boolean;
}) {
  const queryClient = useQueryClient();
  const go = useNav((s) => s.go);
  const [open, setOpen] = useState(false);
  const shortcuts = useQuery({ queryKey: ["call-shortcuts"], queryFn: ipc.callShortcuts });

  useEffect(() => {
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["call-shortcuts"] });
    const unlisten = ipc.onCallShortcuts(refresh);
    return () => void unlisten.then((stop) => stop());
  }, [queryClient]);

  if (!shortcuts.data) return null;
  const { mark, note } = shortcuts.data;
  const items = [
    { name: "mark a moment", shortcut: mark },
    { name: "quick note", shortcut: note },
  ].filter((i) => i.shortcut.status !== "off");
  const problems = [mark, note].map(shortcutProblem).filter((p) => p !== null);
  const settings = (
    <button
      type="button"
      className="text-accent hover:underline"
      onClick={() => go({ kind: "settings" })}
    >
      Settings
    </button>
  );

  return (
    <div className={`text-[12px] text-ink-soft ${className}`}>
      <div
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${centered ? "justify-center" : ""}`}
      >
        {items.length === 0 ? (
          <span>Call shortcuts are off. Turn them on in {settings}.</span>
        ) : (
          items.map(({ name, shortcut }) => (
            <span
              key={name}
              className={`flex items-center gap-1.5 ${shortcutProblem(shortcut) ? "line-through opacity-60" : ""}`}
            >
              <kbd className="kbd">{shortcutLabel(shortcut.keys)}</kbd> {name}
            </span>
          ))
        )}
        {items.length > 0 && <span>· from any app while recording</span>}
        <button
          type="button"
          className="rounded-md p-0.5 hover:bg-muted hover:text-ink"
          aria-label="How call shortcuts work"
          aria-expanded={open}
          title="How call shortcuts work"
          onClick={() => setOpen(!open)}
        >
          <Info className="size-3.5" />
        </button>
      </div>
      {problems.length > 0 && (
        <p
          className={`mt-1.5 flex items-center gap-1.5 text-on-accent-soft ${centered ? "justify-center" : ""}`}
        >
          <TriangleAlert className="size-3.5 shrink-0" />
          <span>
            {problems.join("; ")}. Pick another in {settings}, or use the Murmur menu in the menu
            bar.
          </span>
        </p>
      )}
      {open && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-lg bg-muted p-3 text-left leading-snug">
          <dt>
            <kbd className="kbd">{shortcutLabel(mark.keys)}</kbd>
          </dt>
          <dd>
            <span className="font-semibold text-ink">Mark a moment.</span> Adds a timestamped
            “Marked moment” line to your notes; the notes written afterwards cover what was said
            then. A small card confirms it when Murmur isn't in front.
          </dd>
          <dt>
            <kbd className="kbd">{shortcutLabel(note.keys)}</kbd>
          </dt>
          <dd>
            <span className="font-semibold text-ink">Quick note.</span> Opens a one-line box over
            the call. Type and press Enter to add it to your notes at the moment you pressed the
            shortcut; Esc closes it.
          </dd>
          <dd className="col-span-2">
            Both work only while Murmur is recording, from any app (Teams, Zoom, a browser…).
            They're also in the Murmur menu in the menu bar, and you can change them in {settings}.
          </dd>
        </dl>
      )}
    </div>
  );
}
