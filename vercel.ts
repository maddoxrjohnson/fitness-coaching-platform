import type { VercelConfig } from "@vercel/config/v1";

// Both hosted copies build from this repo: the public-only project (SITE_ONLY=1) and the coach project (COACH_ONLY=1).
// The Vercel CLI compiles this to vercel.json at build time, with the project's environment, so each project gets its
// own crons. The region sits next to the Neon database (us-east-1). A cron sends `Authorization: Bearer <CRON_SECRET>`;
// times are UTC. A single default export, self-contained: the CLI turns every named export into a top-level key of its
// own, and this file is compiled on its own, outside the app.
//
// The public project keeps the daily purge. The coach project runs its check-in pass (inbox, then trackers) every 15
// minutes. Should a build ever not see the project's environment, the coach project would register the purge instead
// (its proxy answers that path with a 404, harmless, but the inbox would not run); each project's Crons tab is checked
// after setup. The coach route is a 404 on the public project, so the opposite mistake is harmless too.
//
// Git deploys: `dev` builds the private dev site (Preview, dev.777training.com, trial
// database, Stripe test mode); `main` is production (777training.com) and moves only on a release. No other branch
// deploys. A branch matching several rules deploys if any rule is true.
const coachOnly = process.env.COACH_ONLY === "1";

const config: VercelConfig = {
  framework: "nextjs",
  regions: ["iad1"],
  // Fluid compute, which the coach cron's 800 s maxDuration and the 300 s default for "Check inbox now" both rely on.
  fluid: true,
  crons: coachOnly ? [{ path: "/api/cron/coach", schedule: "*/15 * * * *" }] : [{ path: "/api/cron/purge", schedule: "0 9 * * *" }],
  git: { deploymentEnabled: { "**": false, dev: true, main: true } },
};

export default config;
