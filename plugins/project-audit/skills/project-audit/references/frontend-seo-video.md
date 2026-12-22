# Frontend design systems, SEO and programmatic video

Load for component libraries and design tokens, marketing or content sites, SEO and
answer-engine metadata, animation-heavy UI, and video rendered from code. Trace one page
as a crawler sees it without JavaScript, then through hydration, first interaction and a
route change; trace one video from composition props to a probed output file.

## Silent failures and bugs

- **Focus lost.** Modals with no trap, no Escape or no focus return; clickable `div`s with
  no role or key handler; `outline: none` with no `:focus-visible`; focus dropped to
  `body` after a route change or a deleted list item.
  PROVEN: an automated scan, or a keyboard-only local run naming the step focus vanishes.
- **ARIA that lies.** `aria-hidden` on something focusable; redundant or wrong roles;
  unlabeled inputs; chatty `alt` on decorative images. No ARIA beats wrong ARIA.
- **States below contrast.** Disabled, placeholder and token-overridden dark-mode states
  under WCAG AA; animation ignoring `prefers-reduced-motion`.
- **Core Web Vitals regressions.** A lazy-loaded or client-rendered hero with no
  `fetchpriority`; media without dimensions; font swaps with no fallback metrics; banners
  injected above content; long tasks in input handlers; hydrating a mostly static page.
  PROVEN: a local lab run or trace naming the element or task (a proxy; say so when
  field data is unavailable).
- **Indexing failures.** JSON-LD that fails to parse or describes content not on the page;
  canonicals that are relative, all point home, or point at a redirect; a staging
  `noindex` or `Disallow: /` shipped to production; sitemaps listing redirects or
  stamping every `lastmod` with the build time; relative OG image URLs.
- **Answer-engine gaps.** Main content only after client JavaScript; `div` soup instead of
  headings, lists and tables; an `llms.txt` (a proposed convention) drifted from the site;
  AI crawler rules contradicting stated policy; counts hardcoded in metadata that go stale.
- **Motion jank.** Animating `top`, `left`, `width` or `height` instead of `transform` and
  `opacity`; layout reads inside a style-writing loop; permanent `will-change`;
  uninterruptible keyframes on interactive state; exit animations that block input.
- **Non-deterministic video.** Timing from wall-clock, `setTimeout` or CSS animation instead
  of the frame and fps; unseeded `Math.random()`, so parallel chunks disagree; assets not
  loaded before capture (the hold-until-ready call missing or never released); 29.97
  versus 30 fps drifting audio and captions; durations hardcoded instead of derived.
  PROVEN: render one still twice and compare hashes, or probe the output and show the
  wrong duration, frame rate or stream offset.

## Workslop traps

- **Over-engineering.** A themable multi-brand design-system package for one product;
  CSS-in-JS, tokens and a utility framework layered together; a headless CMS and
  incremental-regeneration pipeline for a few static pages.
- **Reinvented wheels.** Custom modals, menus, comboboxes or date pickers (where most focus
  bugs live) instead of native `<dialog>` or an accessible headless primitive; hand-built
  sitemaps, image optimization or carousels the framework or platform provides; an
  animation library added for one fade.
- **Over-testing.** Snapshot walls of styled trees that churn on every token change;
  visual diffs with thresholds so loose they never fail; a11y assertions the automated
  scan already makes. A raw-value lint rule on colors and spacing catches token drift.
- **Dead weight.** Unused components and variants, duplicate icon sets, font weights
  loaded and never used, stale redirect maps, compositions no render script references.

## Track 1 smells

- Repeated "spacing is off" or "wrong color on mobile": tokens bypassed with raw values.
- Repeated "you broke keyboard navigation": no shared dialog primitive or CI a11y scan.
- A frame, caption or font wrong only in the final render: no headless key-frame check.
- Hand edits to generated sitemaps, metadata or token output.

## Static checks (read-only)

```bash
git ls-files | grep -E '(components|tokens|styles|compositions?)/|robots\.txt|sitemap|llms\.txt' | head -50
git grep -noE "loading=['\"]lazy|outline:[[:space:]]*none|<div[^>]*onClick" -- '*.tsx' '*.jsx' '*.css' | cut -c1-200 | head -40
git grep -noE '(transition:|animate\()[^;]{0,60}(top|left|width|height)' -- '*.css' '*.scss' '*.tsx' '*.jsx' '*.ts' '*.js' | head
git grep -noE "Math\.random\(|Date\.now\(|setTimeout\(" -- '*composition*' '*video*' | head
git grep -l 'application/ld+json' | head        # JSON-LD sources; parse each block with JSON.parse
RENDER="out/video.mp4"
ffprobe -v error -show_entries stream=codec_type,r_frame_rate,duration -of json "$RENDER"   # existing output
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

Accessibility scans, lab performance runs and still renders need a build, so run them in
the disposable copy against a local server.

Never submit sitemaps, ping search engines or upload renders to prove a finding.

## Do not flag

- Animation on decorative elements that already respect reduced motion.
- `noindex` on pages that are deliberately private or duplicate by design.
- Hardcoded values inside the token definitions themselves.
