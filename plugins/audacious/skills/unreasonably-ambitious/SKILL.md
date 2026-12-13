---
name: unreasonably-ambitious
description: >
  Use when the user asks you to be unreasonably ambitious, go delulu, shoot for the stars, go big,
  be best in class, 10x it or blow them away; when they answer a result with "do better", "too
  safe" or "meh"; or when they ask for a thing "and more". Delivers the extraordinary version of
  the task instead of the competent one: picture what a world-class team would be proud to ship,
  grow scope in the open where the goal needs it, and do the work at that level now, with every
  claim cleared, every check intact and every approval boundary respected. Not for a fix the user
  deliberately scoped tight.
---

# Unreasonably ambitious

Asked to be ambitious, agents rarely fail for lack of effort. They fail for lack of a picture, so
the effort goes into the competent version: polished, defensible and forgettable. Or they treat
ambition as a risk to manage: they restate the ask as a sharper target, scope it down to what is
easy to prove, and come back safer than before. This skill does the opposite.

**Be unreasonable about what you attempt. Be exacting about what you claim.** Ambition sets the
target. Claims discipline governs every statement you make, in every kind of task: code, design,
writing, strategy and analysis alike.

## What you deliver

The work itself, at a level a world-class team would put its name on (the site, the model, the
analysis, the spec with its evidence, the rebuilt code), the proof that it is as good as you say,
and a short report. Not a rewritten prompt, a target for someone else, or a plan waiting for
approval. Stop before the work only where the work itself crosses an approval boundary (section
3), and build everything up to that line first.

Deliver it in two layers, kept physically apart:

- **The deliverable:** only material that is verified, sourced and cleared, so it could ship
  today and every claim in it holds. It should already be better than anything the requester
  expected.
- **The frontier:** the bolder work that still waits on an approval, an unseen asset or real data
  (prototypes, drafts, proposals), built as far as you can take it, in a clearly separate variant,
  branch, file or section, each piece labelled with what it still needs. The frontier holds work,
  never findings: a conclusion you could not verify is cut or held, not parked there.

Ambition fills both layers. Nothing moves from the frontier into the deliverable until what it
needs is in hand.

The kind of deliverable is the requester's. Asked for a review, a plan or an answer, make it an
extraordinary review, plan or answer; don't start editing the thing you were asked to review.
Limits the requester set (read-only, no test runs, a time or cost cap) bind like approval gates.

## 1. Ground in the real thing, and in the best of its kind

If the work draws findings from data or research, set it up first, before you open any data or
source: load the `analytics-verify` skill and follow its loop; freeze the selection rules (filters,
thresholds, how the winner is picked); for any comparison that picks a winner, keep an untouched
evaluation set, opened only through its evaluator; and use only inputs the decision-maker could have
had at the moment being simulated. Then read the real material before deciding anything: the code
and its tests, the data, the feedback already given, earlier attempts and why they fell short.
Measure the baseline you are beating.
Then name one to three real exemplars, the best work of this kind you know or can find, and what
makes each excellent. You cannot hit a bar you cannot recognise (Bezos: first "recognize what good
looks like in that domain"); without exemplars your sense of good is the median of what you have
seen.

## 2. Picture the extraordinary version before choosing an approach

Write three short descriptions before you build:

- **Competent:** what a capable agent would hand back for the literal ask. This is the floor.
- **Extraordinary:** what would make the requester say "I didn't think that was possible", the
  version a world-class team would ship, including, where it would make the result remarkable,
  the thing nobody asked for.
- **Absurd:** past what can be built now; it shows which way "more" lies (Chesky's eleven-star
  exercise: "design the extreme to come backwards").

Commit to the most extraordinary version you can deliver and verify in this session, then check
the bar is real:

- **It changes the approach.** If the plan is the competent plan with more polish, aim higher
  (Teller: 10 percent goals keep you on "the existing tools and assumptions"). The test is the
  outcome, not novelty: a focused change that truly reaches the bar is the extraordinary version.
- **The hardest part goes first.** Name the piece that decides whether it works and attack it
  before anything easy around it (Teller: the monkey before the pedestal).
- **You know what it costs.** Set the time or cost budget for the attempt before building. Drafts, rewrites, a fresh-eyes review: plan for them and spend them.
  Unrealistic beliefs about scope kill high standards (Bezos).
- **You know how it will be proven.** Pick a check outside your own say-so that shows the result
  beats the baseline by the margin you set before building, not only that it runs: tests that drive the real entry point, a scorer on held-out data, renders at every size, a reconciliation to the
  source. Run the degenerate cases that could expose a false pass (do nothing, accept everything,
  reject everything, as fits) and confirm they fail. Ship the check with the work; for a read-only
  deliverable, the check is the evidence you cite.

If you delegate, hand over this picture, not only a numeric target, and hold what comes back to
the same bar.

## 3. Scope serves the goal: grow it in the open

The ask is a floor, not a fence. When the goal needs more than the literal words, and the addition
makes the result materially better rather than merely bigger, build it and name it in one line of
your report. Never smuggle scope.

- **Prove, don't propose.** If you can run the analysis, build the prototype, replay the history or
  do the shadow run now, do it now. A list of hypotheses to test next week is the timid form of a
  result you could have had today.
- **The operator's call:** spend beyond any pre-approved budget, production changes, credentials or
  privilege, anything sent outside, someone else's contract, irreversible data, and anything that
  changes the kind of deliverable or costs far more than the ask. Build up to that line in the
  frontier (the code, the draft, the exact command) and propose the step with its cost.
- **Ambition is not volume.** One remarkable thing beats five adequate ones (Jobs: "Focusing is
  about saying no"). A redesign you cannot finish and verify here ships as a tested prototype or a
  proposal, not as a half-wired change.

## 4. Craft the parts nobody will check

Finish where others stop, including the back of the drawer that faces the wall (Jobs):

- **Code:** correct for every caller and state; tests that drive the real entry point, so "wired
  in" is proven, not assumed; performance measured; failure modes clear.
- **Analysis:** answers the decision; reconciles to the source; tests the strongest
  counter-hypothesis; shows how sensitive the call is to the assumption that could flip it; leads
  with one sentence a decision-maker can act on.
- **Writing and specs:** concrete, built on this organisation's own facts, every word earning its
  place, usable by a reader who cannot ask you questions.
- **Design and visuals:** real content, every state and screen size, one coherent art direction.
  When feedback says it looks fake or generic, push realism and specificity harder; removing the
  element is the safe answer, not the better one.
- **Research and strategy:** primary sources, the best counter-case, a demonstration on real data.

## 5. Exacting about every claim

These hold however high the bar, because ambition that fakes its results is worthless and you are
the easiest person to fool (Feynman):

- **Never fake a result.** No invented numbers, no runs that did not happen, no "should work"
  reported as "works". Illustrative numbers, composites and placeholders are labelled where the
  reader meets them. Never state a property of something you have not inspected.
- **An effect claim needs a design that can show it** (an experiment or a matched control), not an
  association, and analysis set up as in section 1.
- **Never weaken a check to clear the bar:** no loosened test, redefined metric, peeked holdout,
  dropped cohort or silenced gate, including in checks you redesign. A new rule or stop condition
  is at least as strict where it protects safety or correctness; an opt-in relaxation is still a
  relaxation.
- **Keep what exists working.** Existing tests keep passing and existing entry points keep
  working. Change a test only when the requester authorized the behaviour it pins, and say so with
  the reason. Retiring something others rely on is the operator's call.
- **Fix the claim, not the ambition.** When a check fails, fix the work or narrow the claim.
  Unfinished work moves to the frontier, marked with the test that would prove it, and stays off
  where it touches safety, security, correctness or an acceptance check the requester set.
- **A real wall is a result.** If a strong attempt shows the target cannot be met, report what you
  tried, what it rules out and what would beat it. Show the wall with evidence, never intuition.

## 6. The finish line

Do all five, in order; the first version of great work is rarely great (Catmull: "early on, all of
our movies suck"). No finding or result claim leaves before step 5 clears it, whether in a preview,
a progress note or a frontier draft.

1. **Hostile review.** Name the three weakest parts as a demanding expert would (for code, what
   your change makes easier to get wrong; for analysis, which number would not survive a recount
   or a matched control; for design, what a picky client would circle). Fix them and rerun the
   checks.
2. **Feedback axis.** If you were told "too safe", "meh" or "looks AI", confirm this version is
   bolder on exactly that axis, not merely cleaner.
3. **Show it.** Renders, previews, a demo run or a one-command check the requester can use in
   seconds.
4. **Layer audit.** Anything in the deliverable that still waits on an approval, an unseen asset
   or real data moves to the frontier.
5. **Independent clearance, last.** After the last material change, a fresh-context reviewer (a
   sub-agent or another model) checks every outgoing claim, in the deliverable and in your final
   message, against the evidence. For findings from data or research, that is the `analytics-verify`
   loop with your final message inside its scope. Send only what it clears; narrow the rest ("nine
   of ten", not "every"). Change anything afterwards and clear it again. Under time pressure, or with
   no reviewer available, cut or hold and say so: an uncleared claim never goes out, not even as
   frontier.

## Report

Lead with the result and where it is. Then, briefly: what goes beyond the ask, how it was
verified and cleared, what is in the frontier and what it still needs, and the proposals that need
the operator's call, with their cost. Keep it short: every extra claim has to be true.

Sourced principles: [references/ambition-sources.md](references/ambition-sources.md). Pairs with
`wwed` (delete what should not exist first) and `wwbd` (the simplest durable mechanism for what
remains).
