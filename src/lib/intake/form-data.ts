/** What the intake form holds when it is sent. */
export type IntakeFormInput = {
  token: string;
  values: Record<string, string | string[]>;
  agree: boolean;
  signedName: string;
  /** The version and SHA-256 of the waiver text the page showed; the server refuses a send that lacks or differs from them. */
  waiverVersion: string;
  waiverSha256: string;
};

/**
 * The form data IntakeForm sends to submitIntakeAction, built from its state (React resets form fields after an action,
 * so the form is never read from the DOM). Kept out of the component so a test can send exactly what a browser sends.
 */
export function intakeFormData(input: IntakeFormInput): FormData {
  const data = new FormData();
  data.set("t", input.token);
  for (const [k, v] of Object.entries(input.values)) {
    if (Array.isArray(v)) for (const one of v) data.append(k, one);
    else data.set(k, v);
  }
  if (input.agree) data.set("agree", "on");
  data.set("signedName", input.signedName);
  data.set("waiverVersion", input.waiverVersion);
  data.set("waiverSha256", input.waiverSha256);
  return data;
}
