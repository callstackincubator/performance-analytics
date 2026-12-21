#!/usr/bin/env bash
# Verify the app flag survives release shrinking with only the SDK's consumer rules.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/BuildConfig.java" <<'JAVA'
package example.app;
public final class BuildConfig {
  public static final boolean CALLSTACK_REGRESSION_LAB = true;
  public static final boolean UNRELATED = false;
}
JAVA
javac -d "$tmp" "$tmp/BuildConfig.java"
java -cp "${ANDROID_HOME:?}/build-tools/${1:?Pass the installed build-tools version}/lib/d8.jar" \
  com.android.tools.r8.R8 --release --classfile --lib "${JAVA_HOME:?}" \
  --pg-conf packages/android-native-sdk/consumer-rules.pro \
  --output "$tmp/app.jar" "$tmp/example/app/BuildConfig.class"
fields=$(javap -constants -classpath "$tmp/app.jar" example.app.BuildConfig)
grep -F 'public static final boolean CALLSTACK_REGRESSION_LAB = true;' <<< "$fields"
if grep -q UNRELATED <<< "$fields"; then
  echo "Lab rules kept unrelated BuildConfig fields" >&2
  exit 1
fi
