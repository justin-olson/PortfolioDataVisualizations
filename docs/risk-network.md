# Risk network (risk-group map)

Built ahead of the milestone 2a investor tests at Justin's request (2026-12-20), as the spec's v0.2 item 2 network; resize-on-select added at his request on 2026-12-21. It reuses the force-layout, drag and select-to-resize ideas of the original D3 network (`corr-app/src/legacy`, still at `?view=legacy-network`) and is fed by the same `/api/portfolio/analyze` response as the risk table and heatmap. Nothing is re-estimated in the browser.

## Question it answers

"Which group of holdings that move together carries most of my risk, and how much more than its share of capital?" The table ranks single holdings and the heatmap shows pairs; the network groups the pairs and puts the total on the group.

## Definitions (Appendix A, "Network v0.2")

| Element | Definition |
|---|---|
| Circle area | with nothing selected: proportional to \|RC_i\|, the holding's signed contribution to annualized volatility from the risk table. One scale for the whole chart; circles below 3 px radius are drawn at 3 px so they stay selectable. |
| Sign | with nothing selected: filled orange = adds risk (RC_i > 0); hollow dashed outline = offsets risk (RC_i < 0). |
| Selected holding (resize) | selecting a holding (click, Enter, or a ticker in the table or heatmap) re-sizes every circle to its correlation with it: area proportional to \|ρ\|, on the same maximum radius, so the selection itself (ρ = 1) is the full-size reference. Filled crimson = moves with it (ρ ≥ 0); hollow dashed blue = moves against it (ρ < 0); a pair with no correlation is a 3 px dotted circle. Each value is printed under the name, and the layout reserves room for it. Groups, their order, bars and totals do not change; clearing the selection returns to risk sizes. Circles and group headings animate to their new places (about half a second), and move at once under a reduced-motion preference. This departs from Appendix A's area = \|RC_i\| only while a holding is selected, and the legend and status line say so. |
| Group | average-linkage (UPGMA) agglomerative clustering on correlation distance d = sqrt(2(1 − ρ)) of the response's correlation matrix. Ties break by lowest member index; a pair with unavailable correlation never joins. |
| Cut rule | groups join while their average distance is at most **1.0** (the distance of ρ = 0.5). Fixed constant `CUT_DISTANCE` in `corr-app/src/network.js`; not tuned per portfolio. |
| Group aggregate | share of risk = sum of member RC_i / σ_p; capital = sum of member weights, drawn as paired bars (capital blue, risk orange, one scale for all groups) above each group. Cross-group interaction stays embedded in each member's RC_i. |
| Group name | its largest contributors, e.g. "NVDA, TSLA +3": descriptive, not a claimed factor. Holdings that join no group are shown in a spaced row as "Not grouped". |
| Lines | with nothing selected: the mean correlation between two groups (or a group and an ungrouped holding), when \|mean ρ\| ≥ the slider value (default 0.30), on wide screens only. With a holding selected: its own pairs at or above the slider value; holdings below it are faded. On narrow screens, where the groups stack in one column, these lines are drawn only to holdings under the same heading as the selected holding (its group, or Not grouped), because a line to another heading would run through every group between; the status line says so and how many lines are hidden, and fading still marks the threshold for every holding, drawn line or not. On wider screens where the groups wrap onto more than one row, a line to a group on another row can pass over a group in between; only the fully stacked layout filters lines. Solid gray = positive, dashed blue = negative, width grows with \|ρ\|. Each line is trimmed so it starts and ends on the edges of the circles it connects (a group's ring for a group-level line) rather than at their centers, and lines are drawn above the circles with the circle labels on top of the lines (labels carry a surface-colored halo), so a line never hides a name or value. A line is drawn only when its path is clear: the visible edge-to-edge segment must be at least 8 px long and must not pass within 2 px of any other holding's circle (for group-level lines, any other group's ring or an ungrouped holding), since it would otherwise read as a line to the wrong circle. A pair at or above the slider that has no line for this reason (touching circles, a stub too short to see, or another circle in the way) is never dropped silently: the status line counts them (\"N pairs at or above 0.30 have no line because the circles touch or another holding is in the way; each value is printed under its name\"; with nothing selected, \"N lines are not drawn because the groups touch or another group is in the way\"), separately from the narrow-screen count above, and fading still marks every holding below the threshold. The slider is display-only: groups, sizes and totals do not change. |
| Position | arranged for readability (groups in rows by share of risk, a short deterministic force run inside each, redone for the current circle sizes). Distance is not a measure of correlation. Dragging is confined to the holding's own group area; a dragged holding keeps its place within its group (scaled to the group's area) when you select or clear a holding or the width changes, and the other holdings move aside (a holding dropped onto another dragged one is moved just clear of it, and the other stays where it was put); "Reset layout" or a new analysis clears dragged positions. They are not kept across a reload. |

Exact pair values stay in the heatmap. A one-holding portfolio has no pairs, so no groups are shown.

## Cut-rule registration on development data

The rule was chosen before looking at any test portfolio, as the point where a group's members on average correlate at about 0.5 or more, and checked on:

- the synthetic fixture (`DEMO-*`): broad + both tech funds form one group (ρ 0.75–0.92); bond (negative ρ) and small-cap (ρ ≈ 0.34–0.48) stay apart;
- a 20-holding equal-weight market portfolio (Yahoo, trailing 252 sessions to 2026-12-18): five groups that match intuitive co-movement (growth/tech, AMZN+GOOGL, banks, bonds, energy) with 5 holdings ungrouped.

Any change to the cut rule should be recorded here with its reason.
