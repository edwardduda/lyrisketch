# LyriSketch on iPhone and iPad

The app bundles the same React editor and assets as the website. The canonical Xcode project is `frontend/ios/App/App.xcodeproj` in this Git repository. It targets iOS/iPadOS 26 and uses the `App` scheme.

## Get running in Xcode

From the Git checkout, with Node 24 LTS and Xcode 26 installed:

```sh
cd frontend
npm ci
npm run open:ios
```

Run `npm run sync:ios` after editing the web interface so Xcode embeds a fresh bundle. Choose an iPhone or iPad simulator and press Run. For a physical device or archive, select the app target, enable automatic signing, and select the team that owns `LyriSketch.LyriSketch-iOS`. If the team is missing, add your Apple Account in Xcode Settings → Accounts.

The app targets `https://lyrisketch.com` by default. No local environment file or secrets are needed. To test a staging deployment, run `VITE_IOS_API_ORIGIN=https://your-staging-host npm run open:ios`. Keep Supabase server keys and AI provider credentials on the server. Do not store them in `VITE_` variables, Xcode, or GitHub.

## GitHub and Xcode

Open this project from your existing Songcraft checkout. The repository remote is `https://github.com/edwardduda/songcraft.git`. Enable source control in Xcode Settings → Source Control. If Xcode prompts for GitHub credentials, add the GitHub account through Xcode’s account setup. Check the repository and current branch in Xcode’s Source Control navigator before committing. You can also commit from Terminal in the Songcraft checkout.

The original Xcode starter is outside the Songcraft checkout. Open the project listed above for development. Do not initialize or commit from the parent home directory.

## Server rollout

1. Confirm the linked Supabase project is LyriSketch (`gsqecjjzjmsqnjbhfgzw`), and take a backup. Apply the mobile migration to staging first. Deploy the matching Worker and asset build, preserving dashboard variables, then verify web login and workspace operations.
2. For production, allow `https://lyrisketch.com/auth/ios-callback` in Supabase Auth redirect URLs. Keep the existing web callback URLs and verify transactional email delivers confirmation and recovery links to external addresses. If the project still uses Supabase’s default sender, configure an authenticated sender before external testing.
3. Verify the deployed `/.well-known/apple-app-site-association` returns JSON over HTTPS without a redirect and matches the team and bundle ID. If building against staging, validate sign-in with password there and test email link handoff against the verified production domain on signed devices.
4. Verify the Worker accepts a preflight from `capacitor://localhost` and returns 401 to unauthenticated library requests. With two dedicated test accounts, confirm tenant separation, reconnect, deduplication, conflict recovery, and account deletion. Include checking the private Critique archive is removed through the scheduled cleanup.
5. Verify live Critique with authorized test lyrics. Its availability depends on server-side provider configuration.

The first app version refreshes paginated library snapshots while the app is active. It stages each refresh and reconciles deletions after the complete download. The queue sends one change at a time with durable retry IDs. File storage is account scoped. Analyze and Compare run against the local lyrics and cached profiles. Changes and analysis requests are synchronized when the app reconnects.

## TestFlight and App Store

Archive a signed build in Xcode with an incremented build number. Upload through Organizer to the matching App Store Connect record and add internal testers. Verify both iPhone and iPad on hardware, including email links, Files export, offline launch after force quit, software and hardware keyboards, rotation, iPad multitasking, VoiceOver, and reduced motion.

Before external testing or submission, complete the public privacy and support URLs, app privacy answers, age rating, screenshots for both device families, and a populated review account. Confirm the privacy policy describes lyrics, local copies, email, the AI provider transfer and retention policy, account deletion, and archive cleanup. Supply review access in App Store Connect. Keep the credentials out of the repository.
