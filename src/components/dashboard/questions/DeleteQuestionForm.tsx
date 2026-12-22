"use client";

import { deleteQuestionAction, deleteWaitlistAction } from "@/app/app/question-actions";
import { confirmsDelete, DELETE_WORD } from "@/lib/people/confirm-name";
import ConfirmDeleteForm from "../ConfirmDeleteForm";

const KINDS = {
  question: { action: deleteQuestionAction, summary: "Delete this question", text: "Deletes this question. This cannot be undone." },
  waitlist: {
    action: deleteWaitlistAction,
    summary: "Delete this waitlist entry",
    text: "Deletes this waitlist entry, with its intake answers and signed waiver. This cannot be undone.",
  },
};

/**
 * Deletes one question, or one waitlist entry (`kind` "waitlist"), behind a type-the-name confirm, as
 * DeleteApplicationForm does for an application; the word "delete" works too (confirmsDelete).
 */
export default function DeleteQuestionForm({ id, name, kind = "question" }: { id: string; name: string; kind?: keyof typeof KINDS }) {
  return <ConfirmDeleteForm id={id} {...KINDS[kind]} ask={`Type ${name}, or the word ${DELETE_WORD}, to confirm`} matches={(typed) => confirmsDelete(typed, name)} />;
}
