"use client";

import { type FormEvent, startTransition, useActionState, useRef, useState } from "react";
import { saveTemplateAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import type { QuestionField } from "@/lib/checkins/questionnaire";
import { FieldError, fieldProps, FormMessage } from "./form-bits";

const FORM = "template";

type Row = {
  /** Stays with the row when rows move, so errors and focus do not jump to another question. */
  id: string;
  /** Empty until the question is saved; a saved question keeps its key, so its answers stay comparable. */
  key: string;
  question: string;
  type: QuestionField["type"];
  optional: boolean;
  min: string;
  max: string;
  units: string;
};

const TYPE_LABEL = { text: "Text", number: "Number", scale: "Scale" } as const;

const toRow = (f: QuestionField): Row => ({
  id: f.key,
  key: f.key,
  question: f.question,
  type: f.type,
  optional: f.optional,
  min: f.min === null ? "" : String(f.min),
  max: f.max === null ? "" : String(f.max),
  units: f.units.join(" "),
});

export default function TemplateEditor({
  templateId,
  name: savedName,
  fields,
  version,
}: {
  /** Null for a new template. */
  templateId: string | null;
  name: string;
  fields: QuestionField[];
  /** The version shown, or null for a new template. */
  version: number | null;
}) {
  const [state, formAction, pending] = useActionState(saveTemplateAction, { status: "idle" } as SettingsFormState);
  const [name, setName] = useState(savedName);
  const [rows, setRows] = useState<Row[]>(() => fields.map(toRow));
  // The server names errors by position, so read them against the order that was sent, not the order now.
  const [sent, setSent] = useState<string[]>([]);
  const nextId = useRef(0);

  const edit = (id: string, change: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...change } : r)));
  const remove = (id: string) => setRows((all) => all.filter((r) => r.id !== id));
  const move = (from: number, to: number) =>
    setRows((all) => {
      const next = [...all];
      const [row] = next.splice(from, 1);
      next.splice(to, 0, row);
      return next;
    });
  const add = () => {
    nextId.current += 1;
    setRows((all) => [
      ...all,
      { id: `new-${nextId.current}`, key: "", question: "", type: "text", optional: false, min: "", max: "", units: "" },
    ]);
  };
  const changeType = (row: Row, type: Row["type"]) =>
    edit(row.id, type === "scale" && row.min === "" && row.max === "" ? { type, min: "1", max: "10" } : { type });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSent(rows.map((r) => r.id));
    const data = new FormData();
    data.set("templateId", templateId ?? "");
    data.set("baseVersion", version === null ? "" : String(version));
    data.set("name", name);
    data.set("fields", JSON.stringify(rows.map(({ key, question, type, optional, min, max, units }) => ({ key, question, type, optional, min, max, units }))));
    startTransition(() => formAction(data));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Template name</span>
        <input className="dash-input" value={name} onChange={(e) => setName(e.target.value)} {...fieldProps(state, FORM, "name")} />
        <FieldError state={state} form={FORM} k="name" />
      </label>

      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((row, i) => {
          const at = `fields.${sent.indexOf(row.id)}`;
          const n = i + 1;
          const saved = row.key !== "";
          return (
            <li key={row.id} className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-3">
              <label className="flex flex-col gap-1">
                <span className="dash-muted text-[13px]">Question {n}, as it reads in the client&apos;s message</span>
                <input
                  className="dash-input"
                  value={row.question}
                  onChange={(e) => edit(row.id, { question: e.target.value })}
                  {...fieldProps(state, FORM, `${at}.question`)}
                />
                <FieldError state={state} form={FORM} k={`${at}.question`} />
              </label>

              <div className="flex flex-wrap items-end gap-3">
                <label className="flex w-[110px] flex-col gap-1">
                  <span className="dash-muted text-[13px]">Answer type</span>
                  <select className="dash-input" value={row.type} disabled={saved} onChange={(e) => changeType(row, e.target.value as Row["type"])}>
                    {(["text", "number", "scale"] as const).map((t) => (
                      <option key={t} value={t}>
                        {TYPE_LABEL[t]}
                      </option>
                    ))}
                  </select>
                </label>
                {row.type !== "text" ? (
                  <>
                    <label className="flex w-[90px] flex-col gap-1">
                      <span className="dash-muted text-[13px]">{row.type === "scale" ? "From" : "Lowest"}</span>
                      <input
                        className="dash-input"
                        inputMode="decimal"
                        value={row.min}
                        disabled={saved && row.type === "scale"}
                        onChange={(e) => edit(row.id, { min: e.target.value })}
                        {...fieldProps(state, FORM, `${at}.min`)}
                      />
                    </label>
                    <label className="flex w-[90px] flex-col gap-1">
                      <span className="dash-muted text-[13px]">{row.type === "scale" ? "To" : "Highest"}</span>
                      <input
                        className="dash-input"
                        inputMode="decimal"
                        value={row.max}
                        disabled={saved && row.type === "scale"}
                        onChange={(e) => edit(row.id, { max: e.target.value })}
                        {...fieldProps(state, FORM, `${at}.max`)}
                      />
                    </label>
                  </>
                ) : null}
                {row.type === "number" ? (
                  <label className="flex w-[140px] flex-col gap-1">
                    <span className="dash-muted text-[13px]">Units, like lb lbs</span>
                    <input
                      className="dash-input"
                      value={row.units}
                      onChange={(e) => edit(row.id, { units: e.target.value })}
                      {...fieldProps(state, FORM, `${at}.units`)}
                    />
                  </label>
                ) : null}
                <label className="flex items-center gap-2 pb-2 text-[14px]">
                  <input type="checkbox" checked={row.optional} onChange={(e) => edit(row.id, { optional: e.target.checked })} />
                  Optional
                </label>
              </div>
              <FieldError state={state} form={FORM} k={`${at}.type`} />
              <FieldError state={state} form={FORM} k={`${at}.min`} />
              <FieldError state={state} form={FORM} k={`${at}.max`} />
              <FieldError state={state} form={FORM} k={`${at}.units`} />

              <div className="flex flex-wrap gap-2">
                <button type="button" className="dash-btn dash-btn-ghost" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move question ${n} up`}>
                  Up
                </button>
                <button
                  type="button"
                  className="dash-btn dash-btn-ghost"
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, i + 1)}
                  aria-label={`Move question ${n} down`}
                >
                  Down
                </button>
                <button type="button" className="dash-btn dash-btn-ghost" onClick={() => remove(row.id)} aria-label={`Remove question ${n}`}>
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      <FieldError state={state} form={FORM} k="fields" />

      <div className="flex flex-wrap gap-2">
        <button type="button" className="dash-btn dash-btn-ghost" onClick={add}>
          Add question
        </button>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          {version === null ? "Save template" : `Save as version ${version + 1}`}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
