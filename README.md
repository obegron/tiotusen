# TioTusen

Choose two to six players in any mix of humans and bots. Share a device for human turns or set human players to zero to watch a bot game.
Race to 10,000 points, bank at least 1,000 to get on the board, and decide
when to risk your pot for another roll. Games and table records stay on the device.

**[Play on the web](https://obegron.github.io/tiotusen/)** or [download the Android APK](https://github.com/obegron/tiotusen/releases/latest).

<img src="docs/gameplay.png" width="360" alt="A turn against Tio and Sixten with three fours selected for 400 points">

## Bot banter

Choose **Occasional** (default), **Lively** or **Off** in the lobby. The built-in bots use short, prewritten lines. They remember streaks, costly busts and recent overtakes within each game. A rival may call out a boast after a bust. Mood labels in Table talk explain the reactions. Try saying hello, offering a compliment or daring a bot. Replies use simple keyword matching. Winners can comment on defending a lead, overtaking on their final turn, winning by 250 points or less, or sharing first place. Built-in bots use each banter template at most once per game, even across a reload. The device remembers recent lines across games to vary rematches. The dice seed controls when bots speak, while dialogue history also affects which lines they pick.

Banter works offline on Android and in the browser. It uses no model server and leaves built-in move selection and dice rolls unchanged. If you add a local AI player, its Table talk setting also controls whether anyone can chat in that game.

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
node tests/test_local_ai.mjs
node tests/test_banter.mjs
```

## Releases

Tagged releases publish a signed APK on [GitHub Releases](https://github.com/obegron/tiotusen/releases). Changes to `web/` on `main` deploy automatically to GitHub Pages.

### Browser challenger

Select **Siv, The Socialite** to play V32 alongside Tio. Her 77,500-update network uses a specialized branch at five and six seats. The browser fetches her 6.2 MB weight file on first use. V32 is excluded from the Android build. The engine tests compare its move choices and scores with Python on the same game positions.

### Local AI players in the browser

Local AI starts off. To play, run a llama.cpp server on the same device as your browser. Open **Advanced → Local AI players**, enable the switch and enter the server URL. The default is `http://127.0.0.1:9931/v1`. Choose **Test connection**, allow local access if prompted, then **Save settings**. Invite Ada, Bosse, Greta or your custom guest. Click a card repeatedly for copies. Set humans to zero to watch a game.

Testing lists models and sends a sample move to each selected model. Players share the first detected model unless you assign model IDs under **Models by player**. During games the browser sends player names, dice, scores, legal moves, personality and the previous turn’s result directly to the local endpoint. With table talk enabled it adds up to ten messages and six recent banks or busts. Use **Send** or Enter to join in, including while spectating. Choose **Speak as** at shared tables. Bots can answer your message on their next decision even if they already spoke this turn. The game stores settings and recent games with up to 400 comments per table in browser storage. Disabling table talk stops sharing chat. Bust reactions are optional extra requests.

With table talk enabled, each winner gets one closing line after the last turn. Human winners can type a victory speech on the results screen. One bot responds. Name a bot to invite it, or the highest-scoring eligible opponent answers. Offline bots recognize rematch requests, compliments and boasts. A local AI responder receives the speech and recent chat in one extra request with an eight-second timeout. The response is saved alongside the speech. Each winning AI makes one final request with an eight-second timeout. Built-in bots and unavailable models use a preset line. Reopening the results restores the lines from chat.

Only loopback addresses are supported. The server must allow the game origin through CORS and support `/v1/models` and structured JSON via `/v1/chat/completions`. If a browser blocks access, try serving `web/` locally on the same device. Keep the model server bound to loopback. Failed decisions use the built-in balanced policy. The Android package remains offline.
