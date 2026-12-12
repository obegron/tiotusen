# TioTusen

An offline Android dice game for one human and up to five computer opponents.
Race to 10,000 points, bank at least 1,000 to get on the board, and decide
when to risk your pot for another roll. Games and table records stay on the device.

[Download the latest release APK](https://github.com/obegron/tiotusen/releases/latest)

<img src="docs/gameplay.png" width="360" alt="A turn against Tio and Sixten with three fours selected for 400 points">

## Local builds

Use JDK 17, Bash, zip, Android platform 36 and Android build-tools 35.0.0.
Set `ANDROID_HOME` to the SDK directory. No Gradle, Python, training data or server is required.

```sh
sdkmanager "platforms;android-36" "build-tools;35.0.0"
./build.sh
adb install -r build/tiotusen-debug.apk
```

Debug builds use a separate package and a local development key in `build/`.
They do not share saves with the release app. For a browser preview, serve
`web/` with a local HTTP server. The game includes the exported bot models.

## Tests

Run with Node.js 22 or later. No npm dependencies are needed.

```sh
node tests/test_records.mjs
node tests/test_engine.mjs
```

## Releases

Main branch pushes and pull requests build a debug APK under Actions.
Pushing a tag like `v1.0.1` builds a release with the tag as the version name.
The Android version code is the workflow run number plus one. Publish tags in
order and keep the workflow run counter when changing the pipeline.

The release job signs package `se.tiotusen.app`, verifies its certificate,
then publishes the APK on GitHub Releases. Configure the repository's Actions
settings before the first release.

- Secret `TIOTUSEN_RELEASE_KEYSTORE_BASE64` holds the base64-encoded keystore with one signing key.
- Secret `TIOTUSEN_RELEASE_STORE_PASSWORD` unlocks both the store and key.
- Variable `TIOTUSEN_RELEASE_CERT_SHA256` holds the lowercase SHA-256 fingerprint of the trusted certificate without colons.

Keep an independent backup of the signing key. Never commit it or its password.
