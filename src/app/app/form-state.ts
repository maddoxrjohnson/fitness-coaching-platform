/** What most of the coach app's form actions answer. Each form shows it with FormMessage (components/dashboard/checkins/form-bits.tsx). */
export type SettingsFormState = {
  status: "idle" | "saved" | "error";
  message?: string;
  errors?: Record<string, string>;
  /** A terminal command to show under the message. */
  command?: string;
};
