# iOS and Android apps

Easy to miss:

- **Background work.** iOS tasks with no expiration handler or never ended; work assumed to finish after
  the app is suspended; an Android plain thread instead of WorkManager or a foreground service; Doze
  ignored for scheduled sync.
- **Restoring state.** iOS restoration never wired; saved state so large that Android throws
  `TransactionTooLargeException`.
- **Offline sync** that settles conflicts by silent last-write-wins.
- **Permissions** beyond yes and no: "allow once", approximate location, revoked later.
- **Release builds** that are debuggable, allow cleartext, expose a test menu or ship debug libraries.
- **Signing material in git** (`.jks`, `.keystore`, `.p12`, `.mobileprovision`), or its passwords in
  `gradle.properties`. Name the file, never the value.
- **Layout.** Content under the system bars (Android 15 enforces edge-to-edge at SDK 35); large font
  scale.

`./gradlew` writes into the checkout and can download: only in a copy.

Not a finding: cleartext limited to debug builds or local hosts; public client keys made to ship;
code for OS versions still supported.
