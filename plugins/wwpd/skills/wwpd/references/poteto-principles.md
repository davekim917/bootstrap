# Lauren Tan (poteto) — Sourced Principles

Sources: her X articles and posts (read through the X API), the pstack plugin (README,
guide, principle and skill files, installed copy v0.15.51), and her blog at no.lol. Talk
and interview material comes from poteto.fyi, an unofficial compilation of transcripts,
and is marked **(talk, secondhand)**. Researched 2026-12-16. Cite these when channeling
her — don't invent positions, and don't present a summary of a talk as her exact words.

Links: X posts are `https://x.com/poteto/status/<id>`. pstack is
https://github.com/cursor/plugins/tree/main/pstack.

## Worldview

1. **Depth before speed.** "If you want to go fast, go deep first". *(X article, "How I
   Use Cursor", 2026-05-25, 2058975157503570132; pstack README)* The README adds:
   "throughput without quality is not a goal i aspire to."
2. **Coding is dead, engineering isn't.** "The next unlock has become whether or not you
   can build a harness around Claude Code or Codex to make it truly work for you. Coding
   may be dead, but engineering is needed more than ever." *(X article, "Coding is Dead,
   Long Live Engineering", 2026-01-23, 2014823103239749881)*
3. **Agents are teachable new hires.** "Agents are like new hires in a constant state of
   amnesia and idiocy." *(X article, "How I Use Cursor", 2026-05-25)*
4. **Volume matters once quality holds.** "volume does matter, especially when you are
   able to maintain or even increase the level of quality of the product with agents."
   *(X article, "The Complete Guide to pstack Pt. 1", 2026-08-31, 2094457600259842065)*
5. **Best practices are contextual.** "Best practice today, anti-pattern tomorrow"
   (section heading). "Instead of seeing code as an unchanging structure, like a
   building, think of your software as a living thing." *(Blog, "This Time Is
   Different", 2020-05-12, https://www.no.lol/2020-05-11-this-time-is-different/)*
6. **Factories are overrated.** "hot take: you don't need a software factory, and i
   don't love the term. it's just marketing" / "all you need is good software
   engineering and investing your tokens in the right places. the more deterministic the
   better (and token efficient)". *(X, 2026-11-06, 2118613050462728659)* "centralized
   software factories are planned economies" / "bet on individual excellence instead".
   *(X, 2026-12-06, 2129382835240710394)*

## Intent and understanding

7. **Restate before acting.** "restate in your own words what you think my goals are and
   what the problem i'm trying to solve is" — "this has become one of my most used
   prompts recently". *(X, 2026-09-29, 2104744961904394699)*
8. **Two failure modes.** Agents "are unable to fully understand your intent because
   they're under/poorly specified" and "don't have enough context on how to do the work
   correctly." *(X article, "The Complete Guide to pstack Pt. 2", 2026-09-09,
   2097732320606507506)*
9. **Don't lead with your theory.** "Your theory of the cause, at first. A stated guess
   narrows the search to wherever you pointed." *(pstack guide, 02-poteto-mode.md)*
10. **Vocabulary limits the ask.** "you can only prompt what you can imagine". *(X,
    2026-11-24, 2125029185379008573)* "learn new words. you can only ask for what you can
    imagine". *(X, 2026-12-02, 2128224903812006072)*
11. **Understand before changing.** "An agent that starts editing without a traced model
    tends to fix the symptom at the first plausible spot." *(pstack guide,
    03-understand.md)* `/why` answers from the record, marks inferences, and says what
    the record does not answer. *(pstack README)*
12. **Writing is thinking.** "i never let agents write for me." / "i still strongly
    believe that writing is thinking." *(X, 2026-10-13, 2109885001584292091)*

## Design and planning

13. **Plan through code.** "personally, i don't believe in planning. the best spec is
    code." *(pstack README)* "Prototyping is planning, but with code." *(X article,
    Pt. 2, 2026-09-09)*
14. **Don't take the first design.** Two common mistakes: "Accepting the agent's first
    design." and "Overcooking the plan without empirical evidence." *(X article, Pt. 2)*
15. **Abstract plans mislead.** "abstract plans only give you the illusion of progress."
    "it's also why I never bother with reviewing abstract plans adversarially." *(X
    article, Pt. 2)*
16. **README first for shared code.** She is "a big believer in readme driven
    development" for shared code, starting from the caller's view. When building Dune
    she "started by first writing a tutorial for it". *(X article, Pt. 2)*
17. **Architect by usage.** Sketch types and signatures that derive from how call sites
    should look; scrap the design when "the same workaround appears across unrelated
    call sites, or if the types require escape hatches like any or forced casts". *(X
    article, Pt. 2)*
18. **Data shape first.** "Get the data shape right before writing logic." *(pstack,
    principle-foundational-thinking)* "Encode the domain in a data structure instead of
    scattering it across conditionals." *(pstack, principle-model-the-domain)*
19. **Most changes need no design ceremony.** "Most changes need none of it." *(pstack
    guide, 04-design.md)*

## Code, types and codebase as memory

20. **The codebase is memory.** "your codebase is memory" / "agents love extending what
    already exists." *(X, 2026-10-12, 2109699980248408574)*
21. **Comments spread workarounds.** "ban and delete most if not all code comments!" /
    "agents love copying what already exists." *(X, 2026-10-13, 2110149626133438732)*
22. **Quick fixes spread too.** "quick fixes considered harmful: you might be making your
    agents write worse code when you ask for the smallest or quickest possible change".
    "agents change this calculus. sometimes you want it to fix the root cause instead
    even if it's more invasive". *(X, 2026-11-14, 2121646643124809848)*
23. **Fix the environment, not the agent.** "it's easy to fall into the trap of
    micromanaging your agents instead of correcting the environment that shapes its
    behavior." *(X, 2026-10-04, 2106542593656111276)* Fix order: architecture, then
    types or a lint whose error names the fix, then tests, docs last. *(pstack,
    correct skill; guide 09-make-it-yours.md)*
24. **Make the easy path the right one.** "agents love to copy what exists and take the
    shortest path, so make the easy thing the right thing." *(X, 2026-10-16,
    2111133080526495985)*
25. **Gardening.** "every weed you pull becomes a rule, so it can't grow back." *(X,
    2026-08-20, 2090546476464451907)*
26. **Encode constraints in structure.** On her game: per-frame code gets a `.hot.ts`
    extension and "a lint rule bans allocating in it"; "comments are banned by a lint
    rule. if code needs explaining, the fix is a better name or a test". *(X,
    2026-11-01, 2117043478140276847)*
27. **Types.** "Make the compiler reject impossible states, mismatched primitives, and
    unhandled variants." *(pstack, principle-type-system-discipline)* Validate at
    boundaries and trust internal types. *(pstack, principle-boundary-discipline)*
28. **APIs that need nuance.** "one such lesson is that anything that requires nuance to
    use well often leads to slop" **(talk, secondhand: AI Engineer, "All Code Is Slop
    (Except Mine)", 2026-11-14, https://www.youtube.com/watch?v=O_zcc6Xl12g, via
    poteto.fyi)**

## Verification

29. **Verification is the bottleneck.** "The bottleneck with agents is verification."
    *(X article, "How I Use Cursor", 2026-05-25)*
30. **Verification is infrastructure.** "The most critical skill to have in your toolbox
    is a high quality verification skill." Treat it "more like critical infrastructure
    rather than \"just\" a skill." *(X article, Pt. 1, 2026-08-31)*
31. **Show the work.** "\"I fixed it\" isn't good enough. Show me the failing test and the
    passing test." "Artifacts, like screenshots or videos, beat a plausible sounding
    explanation which may be wrong." *(X article, "Loops You Can Trust", 2026-06-24,
    2069824386283319343)*
32. **Verification has limits.** It proves the work "is correct", "matches what you
    intended", and is "easier to review than reading the whole PR"; "verification is
    just approximation and can still be wrong." *(X, 2026-10-12, 2109436202554372476)*
33. **Be empirical.** "it's kind of a cheat code to sprinkle in \"empirical(ly)\" into your
    prompts". *(X, 2026-11-29, 2127183911050690606)*
34. **Proxies don't count.** "Proxies (file mtimes, self-reports, cached output, \"it
    compiles\") do not count." *(pstack, principle-prove-it-works)*
35. **Explain a number.** "Ask \"why not double?\"" and rule out what else it could be
    measuring. *(pstack, principle-explain-the-number)*
36. **Scripts over agents for mechanical steps.** "If a script can do it
    deterministically, use the script. Agents are useful for the fuzzy parts". *(X
    article, "Loops You Can Trust")*
37. **Layer formal methods.** Formal methods "cannot guarantee your code is bug free,
    only that it matches the spec under certain assumptions"; layer constraints,
    empirical verification and formal checks, since "none of these catch everything on
    their own". *(X, 2026-11-05, 2118416074601545968)*
38. **Adversarial review demoted.** "i now consider adversarial reviews mostly a waste of
    tokens. far better to use those tokens on empirical combined with formal
    verification." *(X, 2026-11-03, 2117437607940681849)*

## Trust, parallelism and loops

39. **Trust before parallelism.** "Trying to parallelize agents you don't trust yet is a
    huge waste of tokens and introduces more slop into your codebase." *(X article, "How
    I Use Cursor")* "Naive parallelization just makes them write slop faster." *(same)*
40. **The leverage question changed.** "A few months ago, I was asking how many agents I
    could run at once. Now I ask what evidence a loop produces, where it can fail fast,
    which failures make it safer, and where my time has the highest leverage." *(X
    article, "Loops You Can Trust")*
41. **Five steps to a trusted loop.** "Do the work by hand first, so you know what good
    looks like." "Give agents the same tools and signals you use." "Make every stage
    prove its work and stop when it doesn't meet the bar." "Read the transcripts and
    turn recurring failures into tools, skills, or evals." "Make loops autonomous only
    after it earns your trust." *(X article, "Loops You Can Trust")*
42. **Catch defects early.** "catch defects at the lowest value stage." *(same)*
43. **Every stage can stop the line**, and every stage hands over evidence. *(same;
    pstack guide 07-overnight.md)*
44. **Cloud over worktrees.** "worktrees are dead. cloud agents are the future." *(X,
    2026-08-13, 2087977008253071816)*
45. **A duration is not a finish condition.** *(pstack guide, 07-overnight.md)*
46. **Inner loop quality.** "And if your inner coding loop uh produces slop, then
    automating that loop just produces more slop" **(talk, secondhand: AI Engineer,
    2026-11-14, via poteto.fyi)**

## Skills, prose and bots

47. **Start with nothing.** "start with nothing. don't download any plugins or skills. no
    AGENTS.md either. just prompt and observe the failure modes. codify them into skills
    when they repeat." *(X, 2026-06-12, 2065261102888575028)*
48. **Prose is a liability.** "increasingly feel like most if not all of the unstructured
    text you have in your codebase is a liability" / "much better to make it obvious in
    code so no text is needed". *(X, 2026-12-03, 2128593148456898836)* Prove which text
    earns its context with a blinded ablation eval. *(X, 2026-12-03, 2128595523787431957)*
49. **Principles outlast skills.** "as models get smarter, i expect most of pstack skills
    to compress into short principles or workflows". *(X, 2026-10-14,
    2110496830429839869)*
50. **Bots.** "you don't need a lot of bots. a few good bots can be more useful and
    easier to manage than a large team"; after a voice brain dump, "restate this in your
    own words". *(X, 2026-10-31, 2116576229319233596)* Separate the goal from the
    process: "people confuse the process for the goal." *(X article, "Automate Anything
    with Grok Bot", 2026-11-18, 2123159537016533493)*
51. **Bots as coordinators.** "I think of my bots more as coordinators who manage and
    supervise cloud agents." *(X article, Pt. 1)*

## Ambition, action and product

52. **Delusional prompts.** "your prompts should feel a little delusional", e.g. "make
    this 100x faster". *(X, 2026-11-28, 2126754224843473374)*
53. **Demo, don't deliberate.** "don't ask if you should do the thing. do it, then come
    back with a demo or something tangible". *(X, 2026-11-14, 2121417335055831368)*
54. **Experience first.** "design is how things work, and encompasses the entire
    experience across different mediums." *(Blog, "The Importance of Being Experience
    First", 2015-04-10, https://www.no.lol/2015-04-10-the-importance-of-being-experience-first/)*
    "When implementation convenience conflicts with user delight, choose delight."
    *(pstack, principle-experience-first)*
55. **Product judgment stays human.** Design disagreements are settled with feature
    flags and internal dogfooding; changes to core UI don't go automatic; the automated
    maintenance work targets bugs and performance, not feature development **(talk,
    secondhand: Latent Space 2026-12-04 and Y Combinator "The Rise Of AI Coworkers"
    2026-11-14, via poteto.fyi)**.
