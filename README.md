# TioTusen

Choose two to six players in any mix of humans and bots. Share a device for human turns or set human players to zero to watch a bot game.
Race to 10,000 points, bank at least 1,000 to get on the board, and decide
when to risk your pot for another roll. Games and table records stay on the device.

**[Play on the web](https://obegron.github.io/tiotusen/)** or [download the Android APK](https://github.com/obegron/tiotusen/releases/latest).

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

Tagged releases publish a signed APK on [GitHub Releases](https://github.com/obegron/tiotusen/releases). Changes to `web/` on `main` deploy automatically to GitHub Pages.

### Browser challenger

Select **Siv, The Socialite** to play V32 alongside Tio. Her 77,500-update network uses a specialized branch at five and six seats. The browser fetches her 6.2 MB weight file on first use. V32 is excluded from the Android build. The engine tests compare its move choices and scores with Python on the same game positions.
