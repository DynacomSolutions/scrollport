# Tasks


## 1. Project release and example catalogue

ETA: 2026-12-12 18:00 ICT

| ID | Task | Status | Owner | Branch | Depends | ETA | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Keep Scrollport private and apply the standards for public release | dropped |  |  |  |  | Dropped: Thomas later chose to keep the repository public. The preview has its own publication instructions. |
| 4 | Set the Scrollport project icon in T3 | done |  |  |  |  | All three linked T3 environments have the repository favicon.svg path for Scrollport. |
| 5 | Publish the fullscreen table with standard artefact styling | done |  |  |  |  | The published table loads from the catalogue URL with Studio CSS. The source thread records a 1440 by 900 fullscreen check. A repeat DOM check timed out. |

## 2. Browser Find and row rendering

ETA: 2026-12-12 18:00 ICT

| ID | Task | Status | Owner | Branch | Depends | ETA | Notes |
|---|---|---|---|---|---|---|---|
| 2 | Check that Scrollport keeps full matching rows virtual during browser Find | done |  |  |  |  | The merged implementation stores searchable text for off-screen bands. Browser Find materialises the matching band. The full 100,000-row table stays virtual. Cross-browser highlight fidelity has its own row. https://github.com/DynacomSolutions/scrollport/pull/4 |
| 3 | Verify native Find on real table and grid text across browsers | todo |  |  |  |  | The grouped Find implementation merged. The task reproduced a Chromium counter mismatch and Android clipping or exhaustion at larger sizes. The alternative renderer PR closed without merge. https://github.com/DynacomSolutions/scrollport/pull/3 |
