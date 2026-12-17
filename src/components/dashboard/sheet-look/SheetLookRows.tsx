import type { SheetLookRow as Row } from "@/lib/sheet-look/steps";
import SheetLookRow from "./SheetLookRow";

/** The page's rows: the app's own files, then each client with a linked sheet, each with its own buttons. */
export default function SheetLookRows({ rows }: { rows: Row[] }) {
  const files = rows.filter((r) => !r.client);
  const clientRows = rows.filter((r) => r.client);
  const list = (items: Row[]) => (
    <ul role="list" className="m-0 flex list-none flex-col gap-4 p-0">
      {items.map((r) => (
        <li key={r.key} className="dash-panel flex min-w-0 flex-col gap-3 p-5">
          <h3 className="m-0 text-[14px] font-semibold">{r.label}</h3>
          <SheetLookRow row={r} />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <h2 className="m-0 text-[16px] font-semibold">The app&apos;s sheets</h2>
      {list(files)}
      <h2 className="m-0 text-[16px] font-semibold">Clients&apos; sheets</h2>
      {clientRows.length > 0 ? list(clientRows) : <p className="dash-muted m-0 text-[14px]">No client has a linked sheet yet.</p>}
    </>
  );
}
