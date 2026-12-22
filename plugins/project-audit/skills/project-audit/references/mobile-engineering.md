# Mobile engineering (iOS and Android)

Load for native iOS and Android apps and cross-platform apps (React Native, Expo,
Flutter, Kotlin Multiplatform) with `ios/` or `android/` targets. Trace one task across
the device lifecycle (cold start or deep link → write → background → process death →
relaunch), then one release (variant → signing → store artifact → what ships inside it).

## Silent failures and bugs

- **State lost to process death.** State only in memory or a `ViewModel` (survives
  rotation, not process death; needs `SavedStateHandle` or persistence); iOS restoration
  unwired; oversized saved state crashing with `TransactionTooLargeException`.
  PROVEN: on a local emulator, background, kill (`adb shell am kill` or "Don't keep
  activities"), return, and show the lost state.
- **Background work cut off.** iOS tasks with no expiration handler or never ended; work
  assumed to finish after suspension; Android work on a plain thread instead of
  WorkManager or a typed foreground service (Android 14 requires a declared
  `foregroundServiceType`); Doze ignored for scheduled sync.
- **Offline sync that corrupts.** Optimistic updates with no rollback; silent
  last-write-wins; an offline queue in memory or replayed without an idempotency key;
  caches surviving logout; local migrations that fall back to destructive recreation.
  PROVEN: fail the request after an optimistic write and show the UI never reverts, or
  replay the queue twice and show two server writes.
- **Permission dead ends.** No path for denied, "allow once", approximate or later-revoked
  states (iOS asks once; afterwards only Settings); Android 13+ notifications assumed
  without `POST_NOTIFICATIONS`; a missing `Info.plist` usage string (crash on request); a
  privacy manifest missing required-reason APIs the app or its SDKs use.
- **Release-only failures.** Debuggable builds, cleartext traffic or test menus in
  release; a flag defaulting to staging; R8 rules stripping reflection or serialization
  classes, crashing only in release; debug libraries as normal dependencies.
- **Shipped secrets.** Committed keystores, `.p12` or profiles; keystore passwords in
  `gradle.properties`; API secrets in `BuildConfig`, `Info.plist` or JS bundles.
- **Platform parity.** Content under system bars (Android 15 enforces edge-to-edge at SDK
  35); layouts breaking at large font scale or RTL; app links failing verification;
  deep links handled warm but not cold; push tokens never refreshed or environments mixed.

## Workslop traps

- **Over-engineering.** Use-case, repository and mapper classes per screen for a small
  app; a custom navigation framework; a global store plus DI container for a few screens;
  a shared cross-platform core for an app that ships on one platform.
- **Reinvented wheels.** Hand-rolled image caching, retrying networking, keychain or
  keystore wrappers, sync engines or deep-link routers where the platform or a
  maintained library already does it.
- **Over-testing.** UI tests sleeping fixed durations instead of waiting for state;
  snapshots at one device size; mocks of the platform API the test claims to cover. A
  process-death and migration test catches more than many screen snapshots.
- **Dead weight.** Unreachable screens, flavors nobody builds, SDKs and permissions for
  retired features, code below `minSdk`, every ABI packed into one APK.

## Track 1 smells

- "Works in the simulator, broken on device" or "only in release": no release-build check.
- Hand edits to generated native projects (`ios/` from a prebuild step) that get overwritten.
- Signing errors retried with small variations: signing is undocumented or unscripted.
- Lost data after an app update: no migration test.

## Static checks (read-only)

```bash
git ls-files | grep -E 'AndroidManifest\.xml$|build\.gradle(\.kts)?$|Info\.plist$|PrivacyInfo\.xcprivacy$|\.entitlements$' | head -40
git ls-files | grep -E '\.(jks|keystore|p12|mobileprovision)$'          # committed signing material
git grep -noE '(debuggable|usesCleartextTraffic|minifyEnabled|isMinifyEnabled)[^>]{0,20}' -- '*.gradle' '*.gradle.kts' '*.xml' | head
git grep -noE 'NSAllowsArbitraryLoads|NS[A-Za-z]+UsageDescription' -- '*.plist' | head -30
git grep -lE "https?://[^\"' ]*(staging|dev|test|localhost)" -- '*.kt' '*.swift' '*.ts' '*.dart' | head   # files only: URLs can embed credentials
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

`./gradlew` is not read-only: it writes `build/` and `.gradle/` inside the repo and may
download the wrapper and dependencies. To inspect the release dependency tree, run
`./gradlew --offline :app:dependencies --configuration releaseRuntimeClasspath` in the
disposable copy, or list it as a decision-batch item.

Use local emulators and simulators only. Never upload builds, submit to a store,
trigger push sends to real devices, or read signing passwords to prove a bug.

## Do not flag

- Cleartext or relaxed transport limited to a debug build or a local-host exception.
- Public client keys designed to ship in apps, when scoped and rotatable.
- Compatibility code for OS versions still inside the supported range.
