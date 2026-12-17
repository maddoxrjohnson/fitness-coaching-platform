"use client";

import { startTransition, useActionState, useOptimistic } from "react";
import { type SettingsFormState, relabelPoseAction } from "@/app/app/checkin-actions";

/** Relabels a photo as soon as a number is picked. Picking a number another photo holds swaps the two. */
export default function PoseSelect({ clientId, checkinId, messageId, pose, choices, label }: { clientId: string; checkinId: string; messageId: string; pose: number; choices: number[]; label: string }) {
  const [state, formAction, pending] = useActionState(relabelPoseAction, { status: "idle" } as SettingsFormState);
  const [shown, showPose] = useOptimistic(pose);

  const pick = (value: string) => {
    const data = new FormData();
    data.set("clientId", clientId);
    data.set("checkinId", checkinId);
    data.set("messageId", messageId);
    data.set("pose", value);
    startTransition(() => {
      showPose(Number(value));
      formAction(data);
    });
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="font-semibold" aria-hidden="true">
          Pose
        </span>
        <span className="w-[76px]">
          <select className="dash-input" aria-label={label} value={shown} disabled={pending} onChange={(e) => pick(e.target.value)}>
            {choices.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </span>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
