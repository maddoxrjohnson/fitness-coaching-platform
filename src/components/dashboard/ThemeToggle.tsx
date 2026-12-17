"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

const KEY = "coach-theme";
const EVENT = "coach-theme-change";

const themeScript = `try{if(localStorage.getItem("${KEY}")==="light")document.documentElement.dataset.theme="light"}catch(e){}`;

/**
 * Runs before the dashboard paints on a full load, so a saved light theme does not flash dark. On the client the
 * type makes it inert, because React refuses to create a running script there and useLayoutEffect covers that case.
 */
export function ThemeScript() {
  return (
    <script
      suppressHydrationWarning
      type={typeof window === "undefined" ? undefined : "text/plain"}
      dangerouslySetInnerHTML={{ __html: themeScript }}
    />
  );
}

const subscribe = (fn: () => void) => {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
};
const current = () => document.documentElement.dataset.theme ?? "dark";

function apply(theme: string) {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(EVENT));
}

function saved(): string {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** The theme is a dashboard choice only: the public pages stay dark, so it is put back on the way out. */
export default function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, current, () => "dark");

  // Layout effects, so neither the dashboard nor a public page paints a frame in the wrong theme.
  useLayoutEffect(() => {
    apply(saved()); // the inline script does not run when arriving by client navigation
    return () => apply("dark");
  }, []);

  const next = theme === "light" ? "dark" : "light";
  return (
    <button
      type="button"
      className="dash-btn dash-btn-ghost"
      onClick={() => {
        apply(next);
        try {
          localStorage.setItem(KEY, next);
        } catch {}
      }}
    >
      {next === "light" ? "Light theme" : "Dark theme"}
    </button>
  );
}
