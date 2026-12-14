#!/usr/bin/env bash
# Build the offline APK with the Android command-line tools.
set -euo pipefail
cd "$(dirname "$0")"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/opt/android-sdk}}"
bt="$sdk/build-tools/${BUILD_TOOLS_VERSION:-35.0.0}"
jar="$sdk/platforms/android-36/android.jar"
mode=${1:-debug}
case "$mode" in
  debug|unsigned) ;;
  *) echo "Usage: ./build.sh [debug|unsigned]" >&2; exit 2 ;;
esac
test -f "$jar" && test -x "$bt/aapt2" || { echo "Install Android platform 36 and build-tools 35.0.0" >&2; exit 1; }
mkdir -p build
work=$(mktemp -d build/work.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets" "$work/classes"
cp -R web "$work/assets/www"
# Keep the optional browser challenger out of the offline Android bundle.
mv "$work/assets/www/"{table-talk.js,local-ai.js,ai-settings.js,v32.js,models/v32_siv_77500.bin,avatars/v32.svg} "$work/"
sed -i '/src="table-talk.js"/d; /src="v32.js"/d; /src="local-ai.js"/d; /src="ai-settings.js"/d; /id="ai-open"/d; /Web AI start/,/Web AI end/d' "$work/assets/www/index.html"
"$bt/aapt2" compile --dir android/res -o "$work/res.zip"
args=()
if [[ $mode == debug ]]; then
  args+=(--rename-manifest-package se.tiotusen.app.debug --debug-mode)
fi
if [[ -n ${VERSION_NAME:-} ]]; then
  args+=(--replace-version --version-name "$VERSION_NAME" --version-code "${VERSION_CODE:?Missing version code}")
fi
"$bt/aapt2" link -I "$jar" --manifest android/AndroidManifest.xml -A "$work/assets" \
  "${args[@]}" -0 bin -o "$work/base.apk" "$work/res.zip"
javac -nowarn --release 11 -classpath "$jar" -d "$work/classes" android/src/se/tiotusen/app/MainActivity.java
"$bt/d8" --release --min-api 24 --lib "$jar" --output "$work" "$work"/classes/se/tiotusen/app/*.class
(cd "$work" && zip -q base.apk classes.dex)
"$bt/zipalign" -f -p 4 "$work/base.apk" "$work/aligned.apk"
if [[ $mode == unsigned ]]; then
  mv "$work/aligned.apk" build/tiotusen-unsigned.apk
else
  if [[ ! -f build/debug.keystore ]]; then
    keytool -genkeypair -keystore build/debug.keystore -storepass android -keypass android \
      -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug"
  fi
  "$bt/apksigner" sign --ks build/debug.keystore --ks-pass pass:android \
    --out build/tiotusen-debug.apk "$work/aligned.apk"
  "$bt/apksigner" verify build/tiotusen-debug.apk
fi
echo "Built build/tiotusen-$mode.apk"
