# TioTusen

Choose two to six players in any mix of humans and bots. Share a device for human turns or set human players to zero to watch a bot game.
Race to 10,000 points, bank at least 1,000 to get on the board, and decide
when to risk your pot for another roll. Games and table records stay on the device.

**[Play on the web](https://obegron.github.io/tiotusen/)** or [download the Android APK](https://github.com/obegron/tiotusen/releases/latest).

<img src="docs/gameplay.png" width="360" alt="A turn against Tio and Sixten with three fours selected for 400 points">

## Bot banter

Choose **Occasional** (default), **Lively** or **Off** in the lobby. The built-in bots use short, prewritten lines. They remember streaks, costly busts and recent overtakes within each game. A rival may call out a boast after a bust. Mood labels in Table talk explain the reactions. Try saying hello, offering a compliment or daring a bot. Replies use simple keyword matching. Winners can comment on defending a lead, overtaking on their final turn, winning by 250 points or less, or sharing first place. Built-in bots use each banter template at most once per game, even across a reload. The device remembers recent lines across games to vary rematches. The dice seed controls when bots speak, while dialogue history also affects which lines they pick.

Banter works offline on Android and in the browser. It uses no model server and leaves built-in move selection and dice rolls unchanged. If you add an AI player from Connections, the Table talk setting also controls whether anyone can chat in that game.

### On-device chat beta for the web

Open **On-device chat · Beta** and load Qwen. Keep bot banter on. All eight built-in personalities can speak, even in a game with zero humans. **Occasional** spaces automatic Qwen messages at least four turns apart. **Lively** allows one every two turns and a single follow-up from a different bot. The bots can comment on their own banks, busts and hot dice, or respond to another player's banter.

Name a bot to choose who answers. Unnamed messages rotate through the built-in bots. Common follow-up questions stay with the previous speaker. Your message takes priority over an automatic exchange. Replies run in the background and can take several seconds. If you refresh mid-game, use the same control above Table talk to load Qwen again.

The game checks for WebGPU and tests a short reply before showing **Ready (GPU)** or **Ready (CPU)**. GPU startup failures automatically retry on CPU with the same model. Select **Use CPU only** before loading to skip the GPU check. If generation fails, use **Retry Qwen on CPU** above the chat. The loader reuses the model when it is still cached.

The optional download uses Qwen 2.5 1.5B Instruct Q4_K_M (1.12 GB from Hugging Face) and the pinned wllama 4.0.0 runtime from jsDelivr. The local gym preview serves both from disk. Loading requires a browser with WebAssembly and enough memory and browser storage. Turn off Qwen in the lobby to release it, or reload the page. The browser may keep a cached copy. Clearing all site data also deletes saved games and records.

Qwen runs locally and reads up to four selected messages from the last twelve plus your current message. It can misremember details. Existing AI guests still follow their own chat sharing settings, including OpenRouter if enabled. Moves, winner announcements and the original scripted banter use the usual game logic. The Android build excludes this feature.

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

### AI players in the browser

Open **AI players → My players** in the lobby. Create a player, pick a portrait, describe their personality, and choose their playing style, talkativeness and provider. A blank model uses the provider default. Styles guide the model’s choices. Quiet players speak for replies and the finish, while lively players may comment on each move. You can save more players than the six seats at a table.

**Export** saves one player as JSON and **Export all** saves the collection. **Import JSON** adds new players with independent identities. Check the names, personality text and model IDs before sharing or using a file. Connection settings, credentials, games and records stay out of these files.

Both providers start off. Under **AI players → Connections**, enable one or both, choose **Test connections**, then **Save connections**. Players appear in the lobby when their provider is enabled. Ada, Bosse and Greta share a provider setting when both are available. Custom players can use different providers at the same table.

- **Local AI** uses llama.cpp on the same device. The default URL is `http://127.0.0.1:9931/v1`. Allow local network access if prompted. Testing lists models and tries a sample move on the first model and any local preset overrides.
- **OpenRouter** uses a dedicated [API key](https://openrouter.ai/settings/keys) and the [free router](https://openrouter.ai/openrouter/free) or a model ID ending in `:free`. The browser sends the key directly to OpenRouter and keeps it in session storage. Disable OpenRouter and save to clear it. Never paste passwords or keys into player descriptions. Testing uses a free request on the default model. Each AI decision consumes a request. Availability, [rate limits](https://openrouter.ai/docs/api_reference/limits) and structured output support vary. After an HTTP 429 the game pauses cloud requests for the indicated retry interval or one minute.

Custom model overrides are used at play time. Before a cloud game, confirm that you want to share player names, dice, scores, legal moves, personality and recent results with OpenRouter and its model providers. With table talk enabled, AI requests can include up to ten messages and six recent banks or busts. Avoid sensitive information. Players using the local connection send game requests to the loopback server. Use **Send** or Enter to join in, including while spectating. Choose **Speak as** at shared tables. The browser saves up to 400 comments per table. Bust reactions are optional extra requests.

With table talk enabled, each winner gets one closing line after the last turn. Human winners can type a victory speech on the results screen. One bot responds. Name a bot to invite it, or the highest-scoring eligible opponent answers. Offline bots recognize rematch requests, compliments and boasts. An AI responder receives the speech and recent chat in one extra request with an eight-second timeout. The response is saved alongside the speech. Each winning AI makes one final request with an eight-second timeout. Built-in bots and unavailable models use a preset line. Reopening the results restores the lines from chat.

For llama.cpp only loopback addresses are supported. The server must allow the game origin through CORS and support `/v1/models` and structured JSON via `/v1/chat/completions`. If a browser blocks access, try serving `web/` locally on the same device. Keep the model server bound to loopback. Failed decisions use the built-in balanced policy. The Android package remains offline.
