# Releasing the mobile app

How to build store versions of the iOS and Android apps. Backend deployment is in
[`deployment.md`](./deployment.md).

App ID on both platforms: `com.nikhilakiti.photos`. It must match the apps
registered in Firebase (`google-services.json`, `GoogleService-Info.plist`) and
cannot be changed after the first store release.

## What you must supply

| Item | Where it goes |
|------|---------------|
| **API URL** (https) | `PRODUCTION_API_URL` in `frontend/src/config/api.ts`. Release builds fail while it is empty. |
| **Sentry DSN** (optional) | `SENTRY_DSN` in `frontend/src/config/sentry.ts`. Release builds only warn when it is empty, but crashes are not reported. |
| **Android upload keystore** | Outside the repository; see [Android signing](#android-signing). |
| **Apple Developer team** | Xcode → target `frontend` → Signing & Capabilities. The project already names a team ID; change it if it isn't yours. |
| **App ID capabilities** | In the Apple Developer portal, enable **Push Notifications** and **Associated Domains** for the App ID. |
| **APNs key** (`.p8`) | Create it in the Apple Developer portal, then upload it in Firebase → Project settings → Cloud Messaging. Without it iOS gets no pushes. |
| **App icon** | The current icon is a **placeholder**; see [App icon](#app-icon). |
| **Backend variables for invite links** | `IOS_TEAM_ID`, `IOS_BUNDLE_ID=com.nikhilakiti.photos`, `ANDROID_PACKAGE=com.nikhilakiti.photos`, `ANDROID_SHA256_CERT`. The backend's default IDs (`com.focal.app`) do not match the apps. `focal.app` must be your domain and serve the backend's `/.well-known/` files. |
| **Store listing** | See [Store fields](#store-fields). |

For `ANDROID_SHA256_CERT`, use the **app signing key** certificate from Play
Console → App integrity, not the upload key: Google re-signs the app.

## Before every release

1. Raise the versions:
   - Android: `versionCode` (must increase) and `versionName` in `frontend/android/app/build.gradle`
   - iOS: `CURRENT_PROJECT_VERSION` (must increase) and `MARKETING_VERSION`, in Xcode → General
2. Install dependencies and check the configuration:
   ```bash
   cd frontend
   npm ci
   npm run check:release
   ```

Gradle and Xcode run the same check for release builds. Debug builds skip it. In
Xcode it is a build phase of the app target, so it can run after the pods have
compiled; `npm run check:release` tells you straight away.

## Android

### Android signing

Create the upload key once. Keep the file and its passwords somewhere safe, such as
a password manager:

```bash
keytool -genkeypair -v -storetype PKCS12 -keystore focal-upload.keystore \
  -alias focal-upload -keyalg RSA -keysize 2048 -validity 10000
```

Put these in `~/.gradle/gradle.properties` (not the one in this repository), or set
environment variables with the same names:

```properties
FOCAL_UPLOAD_STORE_FILE=/absolute/path/to/focal-upload.keystore
FOCAL_UPLOAD_STORE_PASSWORD=...
FOCAL_UPLOAD_KEY_ALIAS=focal-upload
FOCAL_UPLOAD_KEY_PASSWORD=...
```

With `keytool`'s PKCS12 format both passwords are the same. A release build stops if
any value is missing. It never falls back to the debug key.

### Build

Needs JDK 17 and the Android SDK (platform 36, build tools 36.0.0, NDK
27.1.12297006).

```bash
cd frontend/android
./gradlew bundleRelease    # app/build/outputs/bundle/release/app-release.aab, for Play Console
./gradlew assembleRelease  # app/build/outputs/apk/release/app-release.apk, to test on a phone
```

## iOS

```bash
cd frontend
bundle install
cd ios
bundle exec pod install
open frontend.xcworkspace
```

1. Select the `frontend` scheme and **Any iOS Device**.
2. Product → Archive.
3. In the Organizer: Distribute App → App Store Connect.

Push uses `APS_ENVIRONMENT`, a build setting that fills in
`frontend.entitlements`: `development` for Debug and `production` for Release. The
provisioning profile decides the final value. To check an exported app:

```bash
codesign -d --entitlements - Payload/frontend.app
```

It should show `aps-environment` as `production` and `applinks:focal.app`.

## App icon

The icon (focus brackets around a ring) is a placeholder drawn by
`frontend/scripts/generate-placeholder-icons.sh`. To replace it:

- **iOS:** `frontend/ios/frontend/Images.xcassets/AppIcon.appiconset/AppIcon.png`,
  1024×1024, no transparency.
- **Android 8+:** `drawable/ic_launcher_foreground.xml` and
  `values/ic_launcher_background.xml` in `frontend/android/app/src/main/res/`. Keep
  the artwork in the middle 66 of 108 dp. Android Studio's Image Asset tool can
  generate all of the Android files.
- **Android 7:** `ic_launcher.png` and `ic_launcher_round.png` in each `mipmap-*dpi`.
- **Play Console** also needs a 512×512 PNG.

## Store fields

- Name, description, category, screenshots, support URL and age rating
- Privacy policy URL. The app links to `https://focal.app/privacy` and
  `https://focal.app/terms`; both must exist.
- A test account for the reviewers, since the app requires login
- App Store privacy answers and Play's Data safety form. They must agree with
  `frontend/ios/frontend/PrivacyInfo.xcprivacy`, which declares email address, name,
  user ID, device ID (push token), photos and other user content (gallery, group and
  tag text). All are linked to the user and used for app functionality. Crash data is
  declared as not linked to the user; it is only sent when a Sentry DSN is set.
  Nothing is used for tracking.

## Known gaps before a store submission

These need code changes that are not done yet:

- **Account deletion.** Both stores require an app with sign-up to offer account
  deletion. Neither the app nor the backend has it.
- **Reporting and blocking.** Apple's rules for user-generated content ask for a way
  to report content and block users. The app has neither.
- **Android 13+ notifications.** The manifest declares `POST_NOTIFICATIONS`, but the
  app never asks for it: `messaging().requestPermission()` does nothing on Android.
  `registerPushToken` in `useAuth.ts` needs a `PermissionsAndroid.request` call.
- **SDWebImage privacy manifest.** `react-native-fast-image` pins SDWebImage 5.11.1,
  which has no privacy manifest. Apple lists SDWebImage among the SDKs that need one,
  so App Store Connect may reject the upload.

- **Location code in VisionCamera.** `$VCEnableLocation = false` in the Podfile turns
  its location feature off, but one unused helper still refers to the location API. If
  App Store Connect reports ITMS-90683, add `NSLocationWhenInUseUsageDescription` to
  `Info.plist` and say that Focal does not use location.

## Development: choosing the backend

Debug builds use port 4000 on your computer: `localhost` on the iOS simulator and
`10.0.2.2` on the Android emulator. On a physical phone, set `DEV_API_URL_OVERRIDE`
in `frontend/src/config/api.ts` to `http://<your-lan-ip>:4000`, and don't commit it.
On an Android phone connected by USB you can instead run `adb reverse tcp:4000 tcp:4000`
and use `http://localhost:4000`.

Plain http works only in Android debug builds. On iOS it works only for local
addresses.
