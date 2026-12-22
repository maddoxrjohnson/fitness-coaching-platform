/** What an applicant wrote, on their Pipeline card and, once they are a client, on their Check-in settings. */
export default function ApplicationAnswers({ goal, experience, notes }: { goal: string; experience: string; notes: string | null }) {
  return (
    <>
      <div>
        <div className="dash-muted text-[13px]">Working toward</div>
        <p className="m-0 whitespace-pre-wrap">{goal}</p>
      </div>
      <div>
        <div className="dash-muted text-[13px]">Training so far</div>
        <p className="m-0 whitespace-pre-wrap">{experience}</p>
      </div>
      {notes ? (
        <div>
          <div className="dash-muted text-[13px]">Anything else</div>
          <p className="m-0 whitespace-pre-wrap">{notes}</p>
        </div>
      ) : null}
    </>
  );
}
