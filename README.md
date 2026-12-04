# StorePulse

Retail business intelligence for Jira, built on Atlassian Forge. It has a Jira global page (Custom UI, React + TypeScript) and a Rovo agent, **Retail Analyst**, that calls StorePulse backend tools. This is the hackathon P0 scope from the concept brief.

## What is in P0

| Capability | Where |
| --- | --- |
| Jira global page with six dashboard areas and settings | `static/dashboard/src` |
| Sample retailer (6 Alabama stores, 30 SKUs, 12 weeks, deterministic) | `src/engine/sampleData.ts` |
| KPI engine (deterministic TypeScript; no LLM math) | `src/engine/metrics.ts` |
| Driver analysis: stockouts, discounting, returns, unit cost, mix | `src/engine/analysis.ts` |
| Rules-based alerts with evidence and acknowledgement | `src/engine/alerts.ts` |
| Inventory risk and replenishment quantities | `src/engine/inventory.ts` |
| Action plans and approved Jira task creation | `src/engine/plan.ts`, `src/server/service.ts` |
| Rovo agent and 7 actions | `manifest.yml`, `resource/agent/prompts/retail-analyst.txt`, `src/index.ts` |

Planted story in the sample data: Birmingham revenue falls about 14% because Electronics and Home SKUs stock out after delayed replenishment, with rising returns. Hoover gross margin falls about 2.5 pts from deep Apparel markdowns. Home & Kitchen unit costs rise 9% chain-wide.

Not in P0: CSV import (P1), Confluence playbook search (P1), live connectors (P2), forecasting, Jira dashboard widget.

## Run it

Prerequisites: Node 20+, Forge CLI, an Atlassian developer account and a Jira site.

```
forge login
npm install
npm --prefix static/dashboard install
npm run build:ui
forge register            # replaces the placeholder app id in manifest.yml
forge deploy -e development
forge install -e development --product jira --site <your-site>.atlassian.net
```

Then open **Apps > StorePulse** in Jira. In **Settings** (Jira admin) pick the project that receives follow-up tasks. Open Rovo chat and choose **Retail Analyst**, or use the "Ask Retail Analyst" button.

Re-run `npm run build:ui` before each `forge deploy` that changes the UI. Use `forge tunnel` for the backend; run `npm --prefix static/dashboard run dev` only for layout work, since Forge bridge calls need the Jira host.

## Checks

- `npm run typecheck` checks the backend. `npm --prefix static/dashboard run typecheck` checks the UI.
- `npm run check:engine` prints KPIs, store ranking, alerts, drivers and a plan for the sample data.

## Design notes

- **Metric definitions** are in `src/engine/metrics.ts` and shown in Settings. Revenue is net sales minus refunds. Returned units are assumed restocked.
- **Drivers are associations**, ranked by estimated dollar effect, with confidence labels and caveats. Missed sales from stockouts are an estimate.
- **Jira task creation is two-step.** The `create-jira-tasks` action only returns a preview unless `confirmed=true`. Task content is regenerated on the server from stable action ids, so the model cannot inject text. Issues are created with `asUser()`, so Jira permissions apply. The UI always shows an approval dialog first.
- **Authorization** never relies on LLM inputs. Settings changes require Jira admin. Alert ids and filters are validated.
- **Scopes**: `read:jira-work`, `write:jira-work`, `storage:app`. Storage holds settings, alert acknowledgements and a task audit log, scoped per installation by Forge.
- Sample operational issues use keys `SPD-1xx`. Issues StorePulse creates in Jira carry the label `storepulse` and are read back live.

## Verify before relying on it

This was built without a logged-in Forge CLI, so these have not run against a real site: `forge lint`, deploy and install, `rovo.open`, Jira issue creation (issue type name and required fields vary by project), and agent tool selection. The manifest follows the current Forge docs for `rovo:agent`, `action` and `jira:globalPage`, but recheck module and scope requirements as the brief advises.
