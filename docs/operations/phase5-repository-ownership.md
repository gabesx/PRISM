# Phase 5: repository ownership reassessment and pilot (proposal only)

Status (updated 2026-11-07): the table below was the **proposal**. The account owner has since saved **22 repository mappings** themselves (CSE 6, Growpay 5, EM 4, Upstream 3, Downstream 2, Infra 1, Finance 1), which can differ from the proposal; the owner's decisions are authoritative. At the owner's explicit request, 20 of them had their start date corrected from 2026-11-07 to **2026-01-01** by an approved one-off SQL update (20 audit rows `delivery.mapping.start_corrected`, old values saved, rollback script kept). **No delivery ingestion has run.** A repository can belong to only one squad at a time; sharing is not modelled (a tribe-level or author-level attribution would be a separate code change).

## Discovery versus visibility

- **Discovered:** 116 GitHub repositories are in `scm_repositories` (0 archived); all 36 candidates below still exist and none is archived.
- **Visible to an account:** the Delivery pages show a repository to a *restricted* viewer only when it is **currently mapped to a squad whose people that viewer can all see** (`deliveryScope` / `canSeeRepo`). With 0 mappings, a restricted viewer sees 0 repositories. Admin account 2 carries a stored 14-person scope, so it is restricted and sees 0; it also cannot create the first mapping ("Repository not found") for the same reason. Unrestricted viewers (no stored scope, and an admin with no stored scope since #156) see every repository, mapped or not. Discovery is therefore complete; visibility is a separate, intentional filter.

## Signals used (no single signal is treated as ownership)

1. **Contribution:** share of commits and PRs in the last 180 days attributed to a roster squad (by GitHub login or email). *Activity is not ownership.*
2. **Jira project association:** Jira keys in the repo's commit and PR titles, mapped to the squad that mostly owns that Jira project's assigned work.
3. **GitHub team access:** which functional teams (be, fe, apps, infra, data, te) hold access. These are functions, not squads, so they corroborate or contradict but never name a squad.
4. **Repository metadata:** description and topics (CODEOWNERS could not be read consistently; no file was relied on).

A repository is recommended for mapping only when contribution, Jira project squad and team access do not contradict each other. Anything else stays unmapped.

## Verified candidate table (36)

| Repository | Proposed squad | Attributed/total, share | Jira refs -> project squad | GitHub team access | Recommendation | Basis / ambiguity |
|---|---|---|---|---|---|---|
| wms-backend | Upstream | 868/1122 93% | OPK 100% -> Upstream | be,infra-admin | MAP | contribution, Jira project and team access agree |
| infra-application-manifest | Infra | 910/910 82% | SR 100% -> n/a | infra | MAP | contribution, Jira project and team access agree |
| allofresh_flutter | CSE | 833/860 96% | CSE 82% -> CSE | apps | MAP | contribution, Jira project and team access agree |
| infra-pipelines | Infra | 793/793 76% | SR 100% -> n/a | infra | HOLD (unmapped) | Infra 76% vs EM 24%: shared platform repo (infra team access only) |
| infra-platform-tools | Infra | 709/711 78% | SR 100% -> n/a | infra | HOLD (unmapped) | Infra 78% vs EM 22%: shared platform repo (infra team access only) |
| pacioli | Finance | 529/681 88% | FIN 100% -> Finance | be,fe | MAP | contribution, Jira project and team access agree |
| wms_flutter | Upstream | 594/594 100% | OPK 98% -> Upstream | apps | MAP | contribution, Jira project and team access agree |
| odin | Downstream | 39/387 90% | DATA 100% -> (not on roster) | data | HOLD (unmapped) | owner is the data team; work is DATA-project (not on roster); contribution is only 10% attributable |
| gocommerce | CSE | 364/384 91% | GROWPAY 89% -> CSE | be | MAP | CSE by contribution and Jira project squad (55%), but Growpay is 32%: confirm |
| tms-frontend | Upstream | 284/284 83% | OD 100% -> Downstream | fe | HOLD (unmapped) | same OD split as tms_flutter (Downstream 53% / Upstream 44%) |
| mcs | Upstream | 152/280 100% | OPUS 96% -> Upstream | be | MAP | Upstream by contribution and Jira (OPUS); only 54% of activity attributable |
| tms_flutter | Upstream | 226/238 99% | OD 98% -> Downstream | apps | HOLD (unmapped) | Upstream by contribution but its Jira project (OD) is Downstream 53% / Upstream 44% |
| kassa | CSE | 213/215 89% | CSE 78% / GROWPAY 22% -> CSE | be | MAP | contribution, Jira project and team access agree |
| dinar | CSE | 157/197 100% | GROWPAY 100% -> CSE | be | MAP | contribution, Jira project and team access agree |
| allofresh_design | CSE | 178/192 85% | CSE 78% -> CSE | apps | MAP | contribution, Jira project and team access agree |
| infra-toolkit | Infra | 159/164 90% | — -> — | infra | MAP (low volume) | no Jira-project signal; contribution and infra team access agree |
| te-tcms | CSE | 78/159 86% | CSE 100% (2 refs) -> CSE | (none) | HOLD (unmapped) | QA tooling; no team access; 2 Jira refs: shared QA/platform repo |
| achiles | CSE | 91/131 100% | GROWPAY 100% -> CSE | be | MAP | contribution, Jira project and team access agree |
| gudang-images | Infra | 80/129 89% | OD 50% / OPUS 50% -> split | apps,be,infra,data | HOLD (unmapped) | four GitHub teams and a 50/50 Jira split: shared platform repo |
| flutter_core | Upstream | 127/127 100% | OPK 52% / OD 43% -> Upstream | apps | MAP | contribution, Jira project and team access agree |
| pickpack-flutter | Upstream | 119/127 100% | OPUS 100% -> Upstream | apps | MAP | contribution, Jira project and team access agree |
| achiles-web | CSE | 100/100 100% | GROWPAY 100% -> CSE | fe | MAP | contribution, Jira project and team access agree |
| bounty | CSE | 89/96 100% | GROWPAY 95% -> CSE | be | MAP | contribution, Jira project and team access agree |
| allofresh-web | CSE | 94/94 100% | CSE 100% -> CSE | (none) | MAP | contribution, Jira project and team access agree |
| te-Nemesis | EM | 34/84 100% | FIN 100% (3 refs) -> Finance | te | HOLD (unmapped) | signals contradict (EM by contribution, FIN by Jira, `te` team has access): shared QA/platform repo |
| infra-shared-library | Infra | 74/82 100% | — -> — | infra | MAP (low volume) | no Jira-project signal; contribution and infra team access agree |
| magento | CSE | 77/77 81% | GROWPAY 71% -> CSE | be,infra | MAP | contribution, Jira project and team access agree |
| neopim-frontend | CSE | 65/65 94% | CSE 97% -> CSE | fe | MAP | contribution, Jira project and team access agree |
| infra-opsrunic | EM | 20/57 100% | — -> — | (none) | HOLD (unmapped) | 20 attributed activities, no team access, EM-only: too thin |
| coins | CSE | 46/55 100% | GROWPAY 100% -> CSE | be | MAP | contribution, Jira project and team access agree |
| oncall-notebook-collections | Upstream | 47/47 94% | OPUS 100% (2 refs) -> Upstream | be | HOLD (unmapped) | org-wide on-call tooling (be team), 2 Jira refs: shared, not a squad asset |
| allofresh_analytics | CSE | 24/24 100% | GROWPAY 89% -> CSE | apps | MAP (low volume) | contribution, Jira project and team access agree |
| oms-frontend | CSE | 24/24 83% | CSE 100% -> CSE | fe | MAP (low volume) | contribution, Jira project and team access agree |
| grafana-alerts | Infra | 21/22 100% | — -> — | infra-admin | MAP (low volume) | no Jira-project signal; contribution and infra team access agree |
| protobuf | CSE | 21/22 100% | GROWPAY 100% -> CSE | be | MAP (low volume) | contribution, Jira project and team access agree |
| erp-ns | Finance | 20/20 90% | FIN 80% -> Finance | be | MAP (low volume) | contribution, Jira project and team access agree |

**Result:** 26 recommended (19 clear, 7 low volume), 10 held unmapped.

### Held repositories and why
- **te-tcms, te-Nemesis:** shared QA/platform tooling. Contribution says CSE and EM, Jira says CSE (2 refs) and FIN (3 refs), and te-Nemesis is maintained by the `te` team. No squad owns them.
- **odin:** owned by the `data` team; its Jira work is the DATA project (not on the roster); only 10% of its activity is attributable to the roster.
- **mcs:** kept as a mapping, but only 54% of its activity is attributable; confirm.
- **infra-pipelines, infra-platform-tools, gudang-images, infra-opsrunic:** shared platform repositories (Infra with a sizeable EM share, or several teams); too thin or split.
- **tms_flutter, tms-frontend:** Upstream by contribution, but their Jira project (OD) is Downstream 53% / Upstream 44%.
- **oncall-notebook-collections:** organisation-wide on-call tooling, not a squad asset.
- **Contested but recommended with a note:** gocommerce is CSE by contribution and by Jira project (55%) but Growpay holds 32%: confirm.

### Environments (no production inference from names)
GitHub environments or deployments exist on about 15 repositories, all data/infra repositories whose contributors are not on the roster (none is among the 36). Product repositories have none, so **deployment frequency and lead time are not available from GitHub Deployments for the product squads**; only PR flow and CI reliability are. Saved config: production = `["production"]`, nonProduction = `["preproduction","staging"]`. `all-environments`, `copilot`, `NPM_TOKEN`, `GCS_BUCKET_PATH` are not deployment environments and stay unmapped. A name alone is never treated as proof of a production deployment.

## Recommended pilot: `allofresh/kassa` (repositoryId 3867, squad CSE)
Why: contribution CSE 89%, Jira refs CSE 78% / GROWPAY 22% (project squad CSE), `be` team access, 213 of 215 activities attributable, and small enough to bound: about 21 PRs, 18 commits and 4 authors in the last 30 days. It has no GitHub deployments, so the pilot covers PR flow and CI only.

### Exact configuration for a bounded ingestion (not executed)
Preconditions: #156 deployed **and** an unscoped admin session (or account 2's scope cleared by an administrator); `delivery.ingestion_enabled` is already ON; GitHub credentials are present.
1. Confirm the pilot repository is mapped in Delivery > Sources (`kassa`, repositoryId 3867, CSE). If it is not, save it there (an audited `POST /api/performance/delivery/sources/mappings`); an in-force mapping can be ended but not deleted or re-dated through the app.
2. Dry run (writes a run row): `POST /api/performance/delivery/ingest` `{"dataset":"pull_requests","repositoryId":3867,"from":"2026-10-08","to":"2026-11-07","mode":"dry_run","requestBudget":200}`.
3. If the estimate is within budget, the same with `"mode":"execute"`, then repeat for `commits` and `pipelines`. Skip `deployments` (none exist) and `incidents` (no adapter).
4. Stop conditions: run status failed or paused at budget, any API error, counts far from the estimate. Verify with read-only counts of `delivery_pull_requests`, `delivery_commits`, `delivery_pipeline_runs` and `delivery_sync_runs` for repository 3867.
5. Note: the GitHub sync depends on one person's OAuth token (runbook 4b); confirm it is valid before the run.
