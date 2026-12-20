# Risk network (risk-group map)

Built ahead of the milestone 2a investor tests at Justin's request (2026-12-20), as the spec's v0.2 item 2 network. It reuses the force-layout, drag and select-to-inspect ideas of the original D3 network (`corr-app/src/legacy`, still at `?view=legacy-network`) and is fed by the same `/api/portfolio/analyze` response as the risk table and heatmap. Nothing is re-estimated in the browser.

## Question it answers

"Which group of holdings that move together carries most of my risk, and how much more than its share of capital?" The table ranks single holdings and the heatmap shows pairs; the network groups the pairs and puts the total on the group.

## Definitions (Appendix A, "Network v0.2")

| Element | Definition |
|---|---|
| Circle area | proportional to \|RC_i\|, the holding's signed contribution to annualized volatility from the risk table. One scale for the whole chart; circles below 3 px radius are drawn at 3 px so they stay selectable. |
| Sign | filled = adds risk (RC_i > 0); hollow dashed outline = offsets risk (RC_i < 0). |
| Group | average-linkage (UPGMA) agglomerative clustering on correlation distance d = sqrt(2(1 − ρ)) of the response's correlation matrix. Ties break by lowest member index; a pair with unavailable correlation never joins. |
| Cut rule | groups join while their average distance is at most **1.0** (the distance of ρ = 0.5). Fixed constant `CUT_DISTANCE` in `corr-app/src/network.js`; not tuned per portfolio. |
| Group aggregate | share of risk = sum of member RC_i / σ_p; capital = sum of member weights, drawn as paired bars (capital blue, risk orange, one scale for all groups) above each group. Cross-group interaction stays embedded in each member's RC_i. |
| Group name | its largest contributors, e.g. "NVDA, TSLA +3": descriptive, not a claimed factor. Holdings that join no group are shown in a spaced row as "Not grouped". |
| Lines | with nothing selected: the mean correlation between two groups (or a group and an ungrouped holding), when \|mean ρ\| ≥ the slider value (default 0.30), on wide screens only. With a holding selected: its own pairs at or above the slider value, and every other holding shows its ρ with the selection. Solid gray = positive, dashed blue = negative, width grows with \|ρ\|. The slider is display-only: groups, sizes and totals do not change. |
| Position | arranged for readability (groups in rows by share of risk, a short deterministic force run inside each). Distance is not a measure of correlation. Dragging is confined to the holding's own group area. |

Exact pair values stay in the heatmap. A one-holding portfolio has no pairs, so no groups are shown.

## Cut-rule registration on development data

The rule was chosen before looking at any test portfolio, as the point where a group's members on average correlate at about 0.5 or more, and checked on:

- the synthetic fixture (`DEMO-*`): broad + both tech funds form one group (ρ 0.75–0.92); bond (negative ρ) and small-cap (ρ ≈ 0.34–0.48) stay apart;
- a 20-holding equal-weight market portfolio (Yahoo, trailing 252 sessions to 2026-12-18): five groups that match intuitive co-movement (growth/tech, AMZN+GOOGL, banks, bonds, energy) with 5 holdings ungrouped.

Any change to the cut rule should be recorded here with its reason.
