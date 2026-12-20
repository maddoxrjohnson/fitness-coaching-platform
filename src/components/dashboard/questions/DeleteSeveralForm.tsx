"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { deleteQuestionsAction } from "@/app/app/question-actions";
import { DELETE_WORD, isDeleteWord } from "@/lib/people/confirm-name";
import { FormMessage, submitWithoutReset } from "../checkins/form-bits";

/** One question as the list to tick shows it: `sent` is its time, `start` the first words of its text. */
export type SeveralRow = { id: string; name: string; sent: string; start: string };

/**
 * Deletes the ticked questions of the page shown, once the word "delete" is typed. With fewer than two rows there is
 * nothing to tick, and only the outcome of the last delete shows. After a delete the form folds shut and the "Deleted"
 * line under it takes focus, so it is in view even when the delete emptied the last page and the list fell back to a
 * full first page; an error stays by the button and takes focus there, and opens the form again should it have been
 * folded while sending.
 */
export default function DeleteSeveralForm({ rows, which }: { rows: SeveralRow[]; which: "new" | "answered" }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const said = useRef<HTMLDivElement>(null);
  const failed = useRef<HTMLDivElement>(null);
  const [state, formAction, pending] = useActionState(
    async (prev: SettingsFormState, data: FormData) => {
      const next = await deleteQuestionsAction(prev, data);
      // In a transition, so the form folds in the same commit as the "Deleted" line appears.
      startTransition(() => {
        if (next.status === "saved") {
          setTicked(new Set());
          setTyped("");
          setOpen(false);
        } else if (next.status === "error") setOpen(true);
      });
      return next;
    },
    { status: "idle" } as SettingsFormState,
  );
  // Next keeps a page it navigates away from (React Activity) and re-runs its effects on the way back, so focus moves
  // once per delete, never again on a return (as PlanForm does).
  const focusedFor = useRef(state);
  useEffect(() => {
    if (state === focusedFor.current) return;
    focusedFor.current = state;
    if (state.status === "saved") said.current?.focus();
    // The button was disabled while sending, which left focus on the page; the error line takes it instead.
    // With fewer than two rows left, the error shows in the outcome line instead.
    else if (state.status === "error") (failed.current ?? said.current)?.focus();
  }, [state]);
  const outcome = (
    <div ref={said} tabIndex={-1} className="outline-none">
      <FormMessage state={state} />
    </div>
  );
  // Only rows still shown count: one deleted or marked answered since it was ticked is gone from the form too.
  const n = rows.filter((r) => ticked.has(r.id)).length;
  const all = n === rows.length;

  const tick = (id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // Nothing at all until a delete has an outcome: an empty item would still take a gap in the list.
  if (rows.length < 2) return state.status === "idle" ? null : outcome;

  return (
    <div className="flex flex-col gap-2">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="dash-muted cursor-pointer text-[13px] underline underline-offset-4">Delete several {which} questions</summary>
        <form onSubmit={submitWithoutReset(formAction)} className="mt-3 flex flex-col gap-3">
          <p className="dash-muted m-0 max-w-[60ch] text-[13px]">Deletes the questions you tick, from this page of the list. This cannot be undone.</p>
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="sr-only">{which === "new" ? "New" : "Answered"} questions to delete</legend>
            <label className="flex items-start gap-2 font-semibold">
              <input type="checkbox" className="mt-1" checked={all} onChange={(e) => setTicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
              All {rows.length} shown
            </label>
            {rows.map((r) => (
              <label key={r.id} className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" name="id" value={r.id} checked={ticked.has(r.id)} onChange={(e) => tick(r.id, e.target.checked)} />
                <span className="min-w-0 break-words">
                  {r.name} <span className="dash-muted text-[13px]">{r.sent}</span>
                  <span className="dash-muted block text-[13px]">{r.start}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="flex w-[320px] max-w-full flex-col gap-1">
            <span className="dash-muted text-[13px]">Type the word {DELETE_WORD} to confirm</span>
            <input className="dash-input" name="confirm" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <div>
            <button type="submit" className="dash-btn dash-btn-danger" disabled={pending || n === 0 || !isDeleteWord(typed)}>
              {pending ? "Deleting" : n === 0 ? "Delete ticked" : `Delete ${n} ${n === 1 ? "question" : "questions"}`}
            </button>
          </div>
          {state.status === "error" ? (
            <div ref={failed} tabIndex={-1} className="outline-none">
              <FormMessage state={state} />
            </div>
          ) : null}
        </form>
      </details>
      {state.status === "saved" ? outcome : null}
    </div>
  );
}
