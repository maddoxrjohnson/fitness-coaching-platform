import type { ComponentProps } from "react";
import type { TspOption } from "@/lib/foodbank/seasoning";
import { PlanSelect } from "./fields";

/** An added salt or no salt box: the food bank's teaspoon amounts, and the saved one when the food bank lost it. */
export default function TspSelect({ options, ...select }: Omit<ComponentProps<typeof PlanSelect>, "children"> & { options: readonly TspOption[] }) {
  const value = select.get(select.path);
  const known = options.some((o) => o.label.toLowerCase() === value.toLowerCase());
  return (
    <PlanSelect {...select}>
      <option value="">None</option>
      {value !== "" && !known ? <option value={value}>{value} (not in food bank)</option> : null}
      {options.map((o) => (
        <option key={o.label} value={o.label}>
          {o.label}
        </option>
      ))}
    </PlanSelect>
  );
}
