# Deep Link / Invite Flow — Remaining Work

Feature: users share `https://focal.app/gallery/join/<id>` or `https://focal.app/group/join/<id>` links; tapping them opens the app and lands on a join-confirmation screen. The same invites also work as a QR code or an 8-character join code.

## Done

- `useDeepLinks.ts` — parses URLs, stores pending link on cold start, navigates on warm start
- `deepLink.store.ts` — Zustand store holding pending link across auth
- `navigationRef.ts` — imperative navigation ref wired into `NavigationContainer`
- `JoinGalleryScreen` / `JoinGroupScreen` — confirmation UIs (both render `JoinInvite.tsx`)
- `JoinStack.tsx` + `RootStack` `JoinFlow` screen — navigation registered
- `App.tsx` — `useDeepLinks()` mounted, `handleNavReady` flushes pending link after nav ready
- `useAuth.ts` — `processPendingDeepLink()` called after login and register
- iOS `Info.plist` — `focal://` custom URL scheme registered
- Android `AndroidManifest.xml` — `focal://` + `https://focal.app` intent filters added
- Backend `POST /api/v1/galleries/:galleryId/join` — gallery join endpoint
- Backend `POST /api/v1/communities/:groupId/join` — group join
- Backend `GET /api/v1/galleries/:galleryId/share-link` and `GET /api/v1/communities/:groupId/share-link` — returns `{ shareLink, joinCode }`; the code is created on first use
- `ShareGalleryScreen` / `ShareGroupScreen` — share UI (QR code, link and join code)
- Backend `POST /api/v1/join/preview` — takes `{ code }` or `{ type, id }` and returns type, id, name, icon, member count and whether the user is already a member. Signed-in users only
- Backend `POST /api/v1/join` — joins with the same body. The app itself previews first and then joins by id
- Join codes — `libs/joinCode.ts`; lookups by code are limited to 10 per user per 15 minutes (`joinCodeRateLimit.middleware.ts`)
- `ScanJoinScreen` — scans QR codes and accepts a typed code or a pasted link
- Join screens show the name, icon and member count, with loading, not-found and already-a-member states
- After joining, the gallery or group is stored locally and the lists refresh, before its screen opens (`useInvite.ts`)
- Joining is open to anyone with an invite: `joinRequiresApproval` was removed from the schema
- Backend serves `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` for `com.nikhilakiti.photos`

---

## Remaining

### iOS Universal Links (HTTPS links open app, not Safari)

- [x] Add `.entitlements` file to the Xcode project with `com.apple.developer.associated-domains` → `applinks:focal.app`
- [ ] Enable the Associated Domains capability for the App ID in the Apple Developer portal
- [ ] Set `IOS_TEAM_ID` on the backend and make sure `https://focal.app/.well-known/apple-app-site-association` reaches it. The app ID is `<TEAM_ID>.com.nikhilakiti.photos`

### Android App Links (HTTPS links open app, not browser)

- [ ] Set `ANDROID_SHA256_CERT` on the backend to the app's SHA-256 certificate fingerprints (comma-separated) and make sure `https://focal.app/.well-known/assetlinks.json` reaches it. The package is `com.nikhilakiti.photos`

### Join codes

- [ ] There is no way to replace a code or link that has leaked

### Testing

- [ ] Integration test: cold-start deep link → unauthenticated → login → navigates to join screen
- [ ] Integration test: warm-start deep link → already authenticated → navigates directly to join screen
