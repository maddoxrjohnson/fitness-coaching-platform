export type PlanFormState = {
  status: "idle" | "saved" | "error";
  message?: string;
  errors?: Record<string, string>;
};
