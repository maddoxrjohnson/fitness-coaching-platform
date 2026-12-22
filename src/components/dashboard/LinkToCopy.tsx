"use client";

import { type ReactNode, type RefObject, useRef, useState } from "react";

/** The box of a link shown once, and whether it was copied, for `LinkToCopy` and the button that makes the link. */
export function useLinkToCopy() {
  const [copied, setCopied] = useState<"idle" | "copied" | "selected">("idle");
  const input = useRef<HTMLInputElement>(null);

  // Without clipboard access (an http page, or refused), the link is selected for the coach to copy by hand.
  const copy = (url: string) => {
    const selectIt = () => {
      input.current?.focus();
      input.current?.select();
      setCopied("selected");
    };
    const write = navigator.clipboard?.writeText(url);
    if (!write) return selectIt();
    write.then(() => setCopied("copied")).catch(selectIt);
  };

  return { input, copied, copy, reset: () => setCopied("idle") };
}

/** A link shown once, with a Copy button: `children` says what to do with it, `label` names the box. */
export default function LinkToCopy({
  url,
  label,
  input,
  copied,
  copy,
  children,
}: {
  url: string;
  label: string;
  input: RefObject<HTMLInputElement | null>;
  copied: "idle" | "copied" | "selected";
  copy: (url: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p role="status" className="dash-muted m-0 max-w-[60ch] text-[13px]">
        {children}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} className="dash-input min-w-0 flex-1 basis-[260px]" readOnly value={url} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="dash-btn dash-btn-ghost" onClick={() => copy(url)}>
          {copied === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      {copied === "selected" ? <p className="dash-muted m-0 text-[13px]">Selected. Copy it with Ctrl+C.</p> : null}
    </div>
  );
}
