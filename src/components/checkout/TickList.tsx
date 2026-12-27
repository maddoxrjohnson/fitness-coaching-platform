import Tick from "@/components/site/Tick";

/** Short ticked lines on the checkout: what the plan includes, and what to know before paying. */
export default function TickList({ items }: { items: readonly string[] }) {
  return (
    <ul role="list" className="m-0 flex list-none flex-col gap-2.5 p-0 text-[length:var(--text-body-sm)]">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2.5 [&_.tick]:mt-0.5">
          <Tick />
          {item}
        </li>
      ))}
    </ul>
  );
}
