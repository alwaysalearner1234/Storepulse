# StorePulse

Retail business intelligence for Jira, built on Atlassian Forge. It has a Jira global page (Custom UI, React + TypeScript) and a Rovo agent, **Retail Analyst**, that calls StorePulse backend tools. All three MVP phases from the concept brief (P0, P1, P2) are implemented.

## What is built

| Capability | Where |
| --- | --- |
| Jira global page with six dashboard areas and settings | `static/dashboard/src` |
| Sample retailer (6 Alabama stores, 30 SKUs, 12 weeks, deterministic) | `src/engine/sampleData.ts` |
| KPI engine (deterministic TypeScript; no LLM math) | `src/engine/metrics.ts` |
| Driver analysis: stockouts, discounting, returns, unit cost, mix | `src/engine/analysis.ts` |
| Rules-based alerts with evidence and acknowledgement | `src/engine/alerts.ts` |
| Inventory risk and replenishment quantities | `src/engine/inventory.ts` |
| Action plans and approved Jira task creation | `src/engine/plan.ts`, `src/server/service.ts` |
| Rovo agent and 8 actions | `manifest.yml`, `resource/agent/prompts/retail-analyst.txt`, `src/index.ts` |
| **P1** CSV/XLSX import with field mapping, validation and history | `src/engine/importSchema.ts`, `src/server/dataStore.ts`, `static/dashboard/src/pages/Data.tsx` |
| **P1** Confluence playbook search (agent action and UI card) | `src/server/confluence.ts` |
| **P2** Shopify connector (orders, refunds, costs, stock) | `src/engine/shopifyMap.ts`, `src/server/shopify.ts` |

Planted story in the sample data: Birmingham revenue falls about 14% because Electronics and Home SKUs stock out after delayed replenishment, with rising returns. Hoover gross margin falls about 2.5 pts from deep Apparel markdowns. Home & Kitchen unit costs rise 9% chain-wide.

Also built from the brief's wider scope: predictive insights (target forecast), weekly and monthly reports with saved views and scheduled snapshots, alert notifications, and a Jira dashboard gadget.

Not built: sales-channel filters (the data has no channel field), notification by email or push (Forge has no direct channel; alerts notify in the app), and publishing reports to Confluence (reports can be copied or downloaded as Markdown).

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

## Forecast, reports, alerts and the gadget

- **Forecast** (Reports & forecast tab, and the `forecast-targets` agent action): fits a straight line to up to 8 weeks of weekly revenue, projects 4 weeks with an 80% range, and compares it with each store's weekly revenue target (Settings, admins; a button fills them from each store's recent average). Status is likely to miss, at risk, or on track. It ignores seasonality, promotions and stock recovery, and says so. It needs at least 5 weeks of history.
- **Reports**: weekly (7 days) or monthly (28 days), company-wide or per store, with key figures, store ranking, what changed and why, alerts, replenish-first list, overdue issues, outlook and caveats. Copy or download as Markdown. Save a named view; views marked "Generate weekly" are also produced by a weekly scheduled trigger along with an all-stores report (last 12 kept). Scheduled runs have no user, so they omit live Jira issues.
- **Alert notifications**: a daily scheduled trigger (and a refresh when the app opens if the last one is over 6 hours old) records each alert condition once. Users get a Jira flag listing alerts that appeared since they last looked, with the store manager named, and a badge on the Alerts tab. Acknowledgements are per condition (rule and store) and reset when the condition clears. There is no email or push: Forge has no direct channel for that.
- **Dashboard gadget** (`jira:dashboardGadget`, "StorePulse summary"): revenue, margin, inventory at risk and alerts for the last 28 days. Edit it to pick a store. It uses the same bundle as the full page.

## Using your own data (P1)

Open **Data & imports**. Import `Products`, `Sales`, `Returns` and `Inventory` files (CSV or XLSX, first sheet, header row required). Pick a column for each field (common header names are mapped automatically), press **Check my data** to see row-level problems, then import. A Jira administrator then presses **Switch to imported data**.

- Dates: `YYYY-MM-DD` or US `M/D/YYYY`. Money may contain `$` and thousands separators.
- Invalid rows are skipped and listed. Conflicting amounts (gross minus discount not equal to net) are rejected, not reconciled.
- Sales rows need a cost, either a cost column or a products file with unit cost. Rows without one are excluded and the app reports how many.
- No inventory file means no availability or replenishment analysis. Sparse snapshots (for example weekly) work; stockout days are scaled and flagged.
- Limits (Forge storage): sales 20,000 rows, returns 10,000, inventory 30,000, products 2,000. Each import replaces that table.
- Anyone who can open the app can upload. Only Jira administrators can switch the data source, delete tables or connect Shopify. Uploads are logged in the import history.

## Confluence playbooks (P1)

Add the label `storepulse-playbook` (configurable in Settings) to approved procedure pages in Confluence. The Retail Analyst action `search-playbooks` and the **Related playbooks** card on the plan page search those pages as the current user. The app must also be installed in Confluence: `forge install -e development --product confluence --site <site>`.

## Shopify connector (P2)

In **Data & imports** (administrators), enter the shop domain and either an Admin API access token or the app's client ID and secret (client credentials grant). Credentials go to Forge secret storage and never return to the browser. **Sync now** pulls up to 60 days of orders, refunds, product categories, item costs, locations and current stock levels, and replaces the imported tables. The Shopify app needs `read_orders`, `read_products`, `read_inventory`, `read_locations` (and `read_all_orders` for older orders).

It uses the REST Admin API (version 2026-10), which Shopify labels legacy but still serves. Orders are aggregated per day, store and SKU. Online orders appear as the store "Online". Inventory is one snapshot at sync time. Items with no cost in Shopify are excluded from margin analysis. The mapping is covered by `npm run check:import` against a fixture; it has not been run against a live shop.

## Checks

- `npm run typecheck` checks the backend. `npm --prefix static/dashboard run typecheck` checks the UI.
- `npm run check:engine` prints KPIs, store ranking, alerts, drivers and a plan for the sample data.
- `npm run check:reports` checks the normal CDF, target validation, forecast ranges and ordering, no-target and short-history cases, and report rendering.
- `npm run check:notifications` checks that alerts notify once, acknowledgements reset when a condition clears, and each user has their own read position.
- `npm run check:import` runs 11 assertions: validation rules, header mapping, building a dataset from imported rows (it reproduces the sample's KPIs exactly), cost handling, sparse inventory, and the Shopify mapper.

## Design notes

- **Metric definitions** are in `src/engine/metrics.ts` and shown in Settings. Revenue is net sales minus refunds. Returned units are assumed restocked.
- **Drivers are associations**, ranked by estimated dollar effect, with confidence labels and caveats. Missed sales from stockouts are an estimate.
- **Jira task creation is two-step.** The `create-jira-tasks` action only returns a preview unless `confirmed=true`. Task content is regenerated on the server from stable action ids, so the model cannot inject text. Issues are created with `asUser()`, so Jira permissions apply. The UI always shows an approval dialog first.
- **Authorization** never relies on LLM inputs. Settings changes require Jira admin. Alert ids and filters are validated.
- **Scopes**: `read:jira-work`, `write:jira-work`, `storage:app`, `search:confluence`, `read:confluence-content.summary`, and egress to `*.myshopify.com`. Storage holds settings, alert acknowledgements, the task audit log, imported tables and Shopify credentials (secret store), scoped per installation by Forge.
- Sample operational issues use keys `SPD-1xx`. Issues StorePulse creates in Jira carry the label `storepulse` and are read back live.

## Verify before relying on it

This was built without a logged-in Forge CLI, so these have not run against a real site: `forge lint`, deploy and install, `rovo.open`, Jira issue creation (issue type name and required fields vary by project), agent tool selection, Confluence CQL search, Forge KVS chunk storage under real load, XLSX parsing in the Custom UI (the CSP may differ), and the Shopify API calls. Also untested on a real site: the scheduled triggers, the dashboard gadget, Jira flags and clipboard or download inside the Custom UI iframe. Adding scopes or egress changes requires `forge install --upgrade`. The manifest follows the current Forge docs for `rovo:agent`, `action` and `jira:globalPage`, but recheck module and scope requirements as the brief advises.
