# Program DCI EGM review ledger

| Field | Value |
| --- | --- |
| Audience | Scrum masters, BMAD role owners, UX designers, architects, developers, and TEA engineers |
| BMAD Owner | Product Manager with Architect, UX Designer, Developer, and TEA |
| Source of Truth | [`../dci-plan.md`](../dci-plan.md), [`../INDEX.md`](../INDEX.md), [`../DECISIONS.tsv`](../../../_active/DECISIONS.tsv), and [`./DCI-pre-program-study.md`](./DCI-pre-program-study.md) |
| Consensus Kernel | `clm-kernel@0.0.26` in the working tree for Rounds 1 and 2, `clm-kernel@0.0.29` for Round 3 |
| Review date | `2026-11-24` for Rounds 1 and 2, `2026-12-02` for Round 3 |

## Protocol overview

The review follows the Elephant-Goldfish Model. The planner, as the Elephant, drafted the plan and the nine sprint files with the full study in context. Each Goldfish reviewer then started with no conversation history. It received the document paths, the pre-program study, and read access to the code. It did not receive the planner's reasoning.

The planner checked every Blocker and every Major finding against the repository before accepting or contesting it. A finding counts as settled when it is fixed in the documents or contested with a stated reason.

This review ran without an operator at the keyboard. The protocol asks for an operator decision after each round. The planner applied the fixes that fall inside the planner's remit and listed the choices that only the operator can make under Open findings, at the end of this file.

## Round 1 reviewer counts

Round 1 read the first draft, which was a plan and nine sprint files, `SPRINT-DCI-00` through `SPRINT-DCI-08`. The `egm-synthesizer` spawned five reviewers in parallel and merged their findings.

| Reviewer | Focus | Blocker | Major | Nit | Total |
| --- | --- | ---: | ---: | ---: | ---: |
| `egm-zoom-out` | Approach and scope | `1` | `8` | `5` | `14` |
| `egm-comprehension` | Clarity for a new reader | `1` | `14` | `6` | `21` |
| `egm-design` | Design and risk | `1` | `19` | `8` | `28` |
| `egm-codebase-details` | Accuracy against the code | `3` | `18` | `8` | `29` |
| `egm-implementation-readiness` | Readiness to build | `7` | `14` | `8` | `29` |
| Total as raised | | `13` | `73` | `35` | `121` |
| Total after merging | | `8` | `29` | `17` | `54` |

All five reviewers completed. None needed a retry. None could run a command, so every finding came from reading files.

## Round 1 blockers and dispositions

The planner checked each blocker against the tree of `22:59` before acting on it.

| ID | Finding | Check by the planner | Disposition |
| --- | --- | --- | --- |
| `B1` | The PageSim side of `PKC-06` is in the tree. The planned interpreter would duplicate `js/harness/pkc-dragology-preview.js` | Confirmed. The files were created between `22:28` and `22:32`, after the study | Accepted. The interpreter is dropped. `DCI-D02` now forbids a second evaluator. Every drag item moved to the backlog |
| `B2` | Nav selectors built from net data fail the trigger-drift check, which needs each selector as a literal in the source file | Confirmed in `scripts/gen-bombadil-nets.mjs` | Accepted. The nav component lists ten literal links and fails the build when one disagrees with the net (`DCI-D04`) |
| `B3` | New links break four smoke specs through `tests/fixtures/test-config.js` | Confirmed. The file pins the same-origin links of each page | Accepted. The nav sprint edits the four link sets and runs the smoke project |
| `B4` | Removing the legacy device key breaks a feature spec | Confirmed in `tests/features/responsive-rotation-and-devices.spec.js` | Accepted. The removal left the program and sits in the backlog |
| `B5` | The recorder drops gesture fields when it builds a run | Not checked again. The gesture sprint is no longer scheduled | Recorded in backlog candidate 3 as known work |
| `B6` | A new fixture needs rows in two registries that the sprint excluded | Not checked again, for the same reason | Recorded in backlog candidate 3 as known work |
| `B7` | Removing the `disabled` assignments leaves four controls disabled for good, and the count of `disabled` attributes was wrong | Confirmed. Four static attributes exist, and the true count is `15` | Accepted. Controls keep the native attribute and gain visible reason text (`DCI-D07`). The count is corrected in the study |
| `B8` | The theme step changed a prop that does not set the page theme | Confirmed. `dataTheme` on the layout sets it | Accepted. The nav sprint changes both attributes |

## Round 1 scope findings

Five Major findings argued that the first draft built more than it could justify. The planner accepted all five.

| ID | Finding | Disposition |
| --- | --- | --- |
| `M1` | Gesture capture listens inside the target frame and cannot see the island it was justified by | The sprint moved to backlog candidate 3, with a framed target that drags as its entry condition |
| `M2` | The command bar is a product surface with no named user. The two native dialogs can go without it | The dialogs are removed with one `<dialog>` and one status line. The command line is backlog candidate 2 |
| `M3` | The census script and the ledger repeat checks that two existing gates own | The census and the ledger are dropped. One rule joins `scripts/check-net.mjs`. Two paths join `scripts/check-explorable-gui.mjs` (`DCI-D03`) |
| `M6` | The action table adds a second guard layer for the sake of the command bar and the pilot | The table is dropped. One pure function returns the reasons |
| `M23` | The drag pilot should default to dropped | The pilot is backlog candidate 4, behind a spike |

## Other Round 1 findings

- **Accepted and applied.** `M4` and `M5` (the baseline moves to a pinned commit in `SPRINT-DCI-00`). `M10`, `M11`, and `M13` (the Lab URL state has its own shape, merges into the query, writes only after a user commit, and leaves `target` alone). `M16` (scoped styles in the nav component). `M17` (no layout-freeze claim for the registry). `M18` (the conformance page criterion names the one attribute that changes). `M19` (no instruction to edit `tests/gui-coverage.json`). `M20` (explorer skip lists and scope reasons). `M22` (completion rows use a `phase` token that no plan-time row has). `M24`, `M25`, and `M27` (the glossary defines the page terms, and the transport vocabulary is gone with the ledger). `M26` (the last sprint depends on every earlier one). `M28` (the plan has a risk table). `M29` (the study quotes the passages the plan leans on).
- **Moot after the scope change.** `M7`, `M8`, `M9`, `M12`, `M14`, and `M15` concern the action table, the command bar, and gesture replay.
- **Contested.** `M21` reported that `/pkc-docs-index.html` links to a `pkc-viewer.html` that is absent from the repository. The running app serves that page with the title `PKC Document Viewer` (measured with `curl`), so the links are not dead. The other half of the finding holds. The docs index has no link back, and the plan now says so.
- **Nits.** Line-number drift (`N1`) is handled by citing symbols and test ids in place of most line numbers. The remaining nits concerned sprints that are no longer scheduled, or are fixed in the rewritten files.

## What Round 1 changed

| Item | First draft | Revised |
| --- | --- | --- |
| Sprints | `9` | `6` |
| Effort, a guess | `18` days | `9` days |
| New gates | `1` census script and `1` ledger file | `0`. Two existing gates are extended |
| New drag code | `1` interpreter and `1` fixture | `0` |
| Backlog items | `0` | `5` candidates and one to-do list, after round 2 |

## Round 2 reviewer counts

Round 2 read the revised set, which was the plan, six sprint files, and the backlog. Three reviewers ran in parallel, each with no shared context. Each returned its report in its final message, because the reviewer personas cannot write files.

| Reviewer | Blocker | Major | Nit | Total |
| --- | ---: | ---: | ---: | ---: |
| `egm-zoom-out` | `0` | `4` | `5` | `9` |
| `egm-codebase-details` | `2` | `9` | `8` | `19` |
| `egm-implementation-readiness` | `2` | `14` | `8` | `24` |
| Total as raised | `4` | `27` | `21` | `52` |
| Total after merging | `3` | `19` | | |

The code reviewer also listed about forty claims that it checked and found correct, among them every Create and Edit target, every cited npm script, the eleven arcs, the four smoke link sets, and the registry counts.

## Round 2 blockers and dispositions

| Finding | Check by the planner | Disposition |
| --- | --- | --- |
| The new net rule would break the existing unit case `GQC-02A-UNIT-05`, whose orphan page carries an active `exception` | Confirmed in `tests/unit/check-net.test.mjs` | Fixed. The rule also skips a Place with an active exception, as the rule beside it does, and gains a fourth unit case |
| `SPRINT-DCI-04` told the implementer to change an open-URL flow in a smoke spec that has no such flow | Confirmed. The planner had inferred the flow from a file-name match | Fixed. The step is gone. The new feature spec is the only test of the flow |
| `SPRINT-DCI-00` recorded a red gate and still unblocked the next sprint, and four test lines pin `8` islands beside `9` island files | Confirmed at `tests/features/responsive-lab-islands.spec.js:218` and `:670`, `tests/features/responsive-capture.spec.js:529`, and `tests/features/performance-baselines.spec.js:876` | Fixed. A red gate stops the sprint. The program starts after `DoD-PKC-06-03` is ticked, on a commit where all `14` gates are green |

## Round 2 majors and dispositions

- **Decision rows described the first draft.** Fixed. Rows appended on `2026-11-24` supersede the earlier ones and state the current ids.
- **The docs index passed the new rule on an arc that the page does not render.** Accepted in part. The plan, `INV-DCI-02`, and the Scope table now say that the rule reads declared arcs and that the docs index still has no way back. The arc stays, because removing it would touch the Penpot parity checks.
- **The program could start while the parent sprint still wrote to shared files.** Fixed. Flag 2 waits for `DoD-PKC-06-03`, and `INV-DCI-05` is proved on each DCI pull request and not on a commit range.
- **The markup fix waited behind the program.** Fixed. `PR-DCI-01A` holds only the safe rendering and can merge on its own approval.
- **No registry title holds a tag today.** Confirmed, `0` of `335`. The plan now calls the path latent, and the spec stubs one title with a tag.
- **The Mentions PageSim filter repeated search.** Fixed. The filter is gone, and search also matches DoD references.
- **The URL dialog was described as a `PUT`.** Confirmed as wrong. Both portal documents pass `onExternalUrl`, so the flow goes to the membrane. The button is tagged `external`.
- **The root `index.html` also mounts the portal.** Fixed. It gets the same dialog.
- **The safe-area sentence named tablets.** Confirmed. Only the five phone presets declare insets. The sentence now says so.
- **The baseline command for Lab parameters matched nothing.** Fixed, and the planner ran the corrected commands.
- **One first-visit theme was not delivered, because the portal follows the system.** Accepted. The theme change left the program and sits in the backlog to-do list.
- **The mode was written to the URL from one of four paths.** Fixed. The writer listens for `lab:workbench-mode-change`.
- **Open contract points in the URL module, the registry filters, and the dialog markup.** Fixed with the reviewer's stated rules: `URLSearchParams` for merges, `hidden` for filtered cards, `novalidate` and an explicit focus target for the dialog.
- **The archive move would break four links to the ledger.** Fixed with an explicit rewrite step.
- **Files lists omitted the evidence file, the ledger, and the status edits.** Fixed in all six sprints.
- **Two DoD commands passed today, before either gate was extended.** Fixed. Each now greps for the new rule name first.
- **The features project first ran in the fifth sprint.** Fixed. It is a core gate, and each feature sprint runs it.

## Convergence

The protocol calls a review converged after two rounds in a row with no unsettled Blocker or Major. Round 1 and round 2 each raised blockers, so this review has not converged. The planner applied the round 2 fixes and did not run a third round. The next round belongs after the start commit exists, because both rounds found that the tree changed under the documents.

No round ran on the start commit. The program was implemented and graduated on `2026-11-26` with this review open. Round 3 ran on `2026-12-02`, and its sections follow the list below.

## Open findings

These need the operator.

1. **Scope.** Closed on `2026-11-25` local time. The operator confirmed the six-sprint scope. The `DCI-scope-confirmation` row of `DECISIONS.tsv` records the question and the answer.
2. **Flag 1.** Confirm the net as the model for links between workbench pages.
3. **Flag 2.** Confirm that the program waits for `DoD-PKC-06-03`, and that `PR-DCI-01A` may merge before it.
4. **Flag 3.** Promote any backlog candidate whose entry condition holds. On `2026-11-25` local time the operator kept every candidate in the backlog, so none is promoted today.
5. **The legend wording.** The two legend lines on the registry page describe `sealed` and `specification` from the data. The coordinator who owns the projection should confirm them.
6. **A third review round** on the start commit, before `SPRINT-DCI-00` ends.

**Status on `2026-12-02`.** The `DCI-scope-approval` row of `2026-11-26` closed items 2 and 3. Item 6 did not run on the start commit. It ran after graduation, as Round 3 below. Items 4 and 5 carry over to the list at the end of this file.

## Round 3 scope

Round 3 ran on `2026-12-02`, six days after the program graduated. The operator asked for it on that day. The documents were no longer a plan. All six sprints were `DONE`, every DoD box was ticked, and the set sat in `docs/sprints/programs/dci/`. So this round asked a different question from Rounds 1 and 2. It asked whether the documents are true of the tree at commit `d0d0795`.

Three reviewers ran in parallel with no shared context. They were the same three personas as in Round 2. Each received the plan, the six sprint files, the backlog, and read access to the code. Each was told that the program had graduated, and each was told not to open this file. The reviewers cannot run commands, so the planner ran the gates and every command that a reviewer listed as unchecked.

The planner changed no archived sprint file, no test, and no code in this round. The documents are now the operator's graduated record, and the code is shipped. Every disposition below is a proposal.

## Round 3 reviewer counts

| Reviewer | Blocker | Major | Nit | Total |
| --- | ---: | ---: | ---: | ---: |
| `egm-zoom-out` | `0` | `7` | `15` | `22` |
| `egm-codebase-details` | `2` | `8` | `8` | `18` |
| `egm-implementation-readiness` | `1` | `13` | `10` | `24` |
| Total as raised | `3` | `28` | `33` | `64` |
| Total after merging | `2` | `19` | | |

The planner checked both merged Blockers and all `19` merged Majors against the tree. All `21` hold, and none is contested. The three reports also list `80` claims that the reviewers checked and found correct, with some overlap. Among them are the eleven net Transitions, the nav component, the URL-state module and its four sentences, the refusal codes, and the lint scope.

## Round 3 gate results

The planner ran the `14` graduation gates at `d0d0795` with `clm-kernel@0.0.29`. The matrix in `DCI-05-graduation.md` describes `1d61456` with `clm-kernel@0.0.26`.

| Gate | Result at `d0d0795` |
| --- | --- |
| The nine static, unit, and build gates | Exit `0`. `test:unit` reports `322` passed. `docs:check` reports `files=298` |
| `npm run test:smoke`, `npm run test:components`, and `npm run test:smoke:cross-browser` | Exit `0`, with `24`, `18`, and `48` passed |
| `npm run stageshow:sweep -- --strict` | Exit `0`, with `snapshots=20` and `findings=0` |
| `npm run test:features` | Exit `1` on the first run and exit `0` on the second |

The first features run failed one test of `661`. The test is `tests/features/bombadil-dashboard.spec.js:97`, which belongs to `SPRINT-SSG-05`. The stage frame kept the `spa-test-target.html` source past a poll of `5000 ms`. The same test passed `3` of `3` runs alone, and the second full run passed `644`. The cause is not known. The features project runs with zero retries, so this test can fail the gate.

The planner also ran the commands that the reviewers could not run.

- `INV-DCI-05` holds. Between `7837fab` and `1d61456` no file was added under `src/islands`, no `fetch(` call was added outside tests and docs, and `package.json` did not change. `src/islands/RecordingRibbonIsland.jsx` gained one line, as `SPRINT-DCI-04` planned.
- No `PKC-06` file changed in that range. The `ws-server.js` digest starts with `ac2012f4`.
- The registry holds `335` sprints in `31` program groups, and `landingpage` matches `26`.
- `js/landing-page-mcard.js` has `244` lines.
- The older cases in `tests/features/sprint-registry.spec.js` and `tests/unit/check-net.test.mjs` lost no line. No snapshot image changed. No existing `toBeDisabled` assertion changed.
- `PR-DCI-01A` and `PR-DCI-01B` landed as one commit, `c12edc7`.
- One run of `npm run bombadil:lab-smoke` exited `0` at its two-minute limit, with `2435` clicks, none on a link, and no violation.
- At `358px` the refusal hint is visible inside the viewport, and the four disabled controls point at it with `aria-describedby`.
- Outside the program, `npm start` exited `1` on the planner's machine with `Record verification failed: legacy-unclassified`. It read the default `data/mcard-api.db`, which an older kernel wrote. The test suites use a separate database. The planner did not look further.

## Round 3 blockers and dispositions

| Finding | Check by the planner | Proposed disposition |
| --- | --- | --- |
| The plan's first graduation requirement asks for a `DCI-0N-complete` row for sprints `00` through `05`. The ledger has rows for `00` through `04` only | Confirmed. `DoD-DCI-05-03` counts only `DCI-0[1-4]-complete`, so the plan and its last sprint disagreed from the day they were written. This is a planning defect | The operator either appends a `DCI-05-complete` row or amends the requirement to match the sprint file |
| Six ticked DoD lines verify against `docs/sprints/_active/evidence/DCI-0N-*.md`, and the archive moved those files. `DoD-DCI-00-01` also says that nothing outside `docs/` changed since the start commit, which was true only on that day | Confirmed. `docs/sprints/_active/` holds no DCI evidence. Thirteen lines across the plan and the six sprint files still name the old path. Step 7 of `SPRINT-DCI-05` rewrote only the links to the ledger | Repoint the commands and the Files lists at `docs/sprints/programs/dci/evidence/`, and date the claim of `DoD-DCI-00-01` |

## Round 3 majors and dispositions

Eleven Majors concern the record and its verification commands.

- **`DoD-DCI-00-01` passes with no start commit recorded.** Confirmed by running it with an empty `START`. It exits `0`. This is a planning defect in the command.
- **Two DoD commands read only text that the implementer wrote.** Confirmed for `DoD-DCI-00-02` and `DoD-DCI-05-05`. The reason in the `DCI-graduation` row reads as a standing instruction to keep going. Only the operator can say whether it was a sign-off on the finished ledger.
- **The layout baseline changed in three DCI commits with no `rebaselines` entry.** Confirmed. `tests/baselines/layout-baseline.json` holds `15` entries, the newest is dated `2026-11-20`, and none names DCI. Commits `cc2631e`, `9c3b6a6`, and `20d250f` each changed the file, and each of the three sprints required an entry.
- **`DoD-DCI-03-04` names the sweep, which reads no baseline.** Confirmed. `scripts/stageshow/run.mjs` never mentions the baseline file. `tests/features/layout-freeze.spec.js` is the comparison.
- **Flag 2 had no gate, and the plan still words the three flags as open.** Confirmed. The `DCI-scope-approval` row replaced the condition with a commit inside this repository. The parent ticked `DoD-PKC-06-03` on `2026-12-02`, six days after graduation.
- **The backlog describes the tree before the program shipped.** Confirmed. The first half of candidate 1's entry condition now holds. The sketches of candidates 1 and 4 predate the URL write-back, so a slot commit wired through `setViewportSize` would write `w` and `h` into the link.
- **Living docs attach `clm-kernel@0.0.29` to the graduation.** Confirmed in `docs/00-getting-started/STATUS.md`, `README.md`, and `docs/sprints/INDEX.md`. The gates of `2026-11-26` ran on `0.0.26`. The table above is the first recorded run on `0.0.29`.
- **The plan and the archive index present this review as finished.** Confirmed. `docs/sprints/programs/dci/INDEX.md` lists this file as `FINAL`. The review was open when implementation began and when it ended.
- **The plan's Scope table promises a nav on the root `index.html`.** Confirmed. That document has the dialog and no nav link. `SPRINT-DCI-02` names only the Astro page, so the plan row overstates. This is a planning defect.
- **Step 7 of `SPRINT-DCI-05` no longer reads as an instruction.** Confirmed. Its first rewrite rule maps a link to itself. The archive rewrite appears to have changed its own instruction (inferred).
- **An `exception` on a page Place is a time box for `SPRINT-GQC-*` ids only.** Confirmed in `parseSprintRank` and at the fixed `currentSprint` value in `scripts/check-net.mjs`. The mechanism predates the program. `INV-DCI-02` relies on it and does not state the limit.

Eight Majors concern tests that do not prove an acceptance criterion.

- **The test that window resizes write nothing cannot fail.** Confirmed by reading it and by running the pure functions. At Full and Explore the state is `{}` and the merged query is empty, so the writer returns before the cause filter matters.
- **Four registry behaviours have no assertion.** Confirmed. The spec holds no Tab press, no check of the result text, no check of the search delay, and no check that a deep link scrolls.
- **The nav keyboard criterion is tested for one pair of twelve, with focus set by script.** Confirmed.
- **The explorer criterion had no recorded run.** Confirmed. The run in the section above is now one measurement.
- **The custom-device criterion is tested with a typed size, not a saved device.** Confirmed.
- **The bad-value criterion is half asserted.** Confirmed. The page test covers `size-ignored` only and does not check the fallback to a default.
- **The nav build guard has no test.** Confirmed. No file under `tests/` or `scripts/` names `WorkbenchNav`.
- **One dialog flow registers no `dialog` listener.** Confirmed. The Escape path and the root `index.html` wiring also have no test.

## Round 3 findings about shipped behaviour

The reviewers raised these four as Nits from reading. The planner measured each one.

| Behaviour | Measurement |
| --- | --- |
| Ctrl or Cmd with K pressed while the URL dialog is open | In the built app the typed text was cleared, and one submit then sent `2` probe requests and wrote the host twice. The probe was stubbed, so no request left the machine |
| Copy link after a refused clipboard write | The label read `Link copied`. The plan chose no fallback for a refused clipboard, so this was built as planned |
| `lintNativeDialogs` on `window?.alert(` and on `globalThis?.prompt(` | `0` violations for each. No such call exists in the tree today |
| A link with `?device=bogus&w=400&h=800` | The size is applied, and the device is reported as `unknown-value`. The sprint file says `size-ignored` applies when `device` is present |

## Settled findings raised again

One settled finding came back. The docs index passes the net rule on an arc that the page does not render. Round 2 settled it as accepted in part, so it stays settled. The reviewer added a new Nit beside it. `p_page_index` has a second inbound arc, `t_link_viewer_to_index`, whose click the portal cancels.

## Convergence after Round 3

Round 3 is not clean. It leaves `2` Blockers and `19` Majors unsettled. Three rounds have run and none was clean, so the review has not converged.

A fourth document round would not settle most of these. Eight of the Majors are missing tests, four findings are shipped behaviour, and several need a ledger row or a decision that only the operator can give.

## Open findings after Round 3

These need the operator.

1. **Graduation record.** Say whether the `DCI-graduation` row was a sign-off on the finished ledger. Then add the `DCI-05-complete` row or amend graduation requirement 1.
2. **Archive repairs.** Repoint the six DoD commands and the Files lists. Add the three `rebaselines` entries. Change `FINAL` beside this file in the archive index.
3. **Test follow-up.** Eight criteria lack a working test. They are listed under Round 3 majors.
4. **Shipped behaviour.** Decide on the dialog re-entry, the copy label, and the lint gap.
5. **Backlog.** Refresh candidates 1 and 4 against the tree. The first half of candidate 1's condition has held since `2026-12-02`.
6. **Kernel.** Correct the kernel named beside the graduation in three living docs. Look at the features test that failed once on `0.0.29`.
7. **The legend wording.** Carried over. No evidence file records a sign-off by the coordinator.
8. **Flag 3.** Carried over. No candidate is promoted.
