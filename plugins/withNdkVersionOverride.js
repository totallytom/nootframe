const { withProjectBuildGradle } = require('@expo/config-plugins');

// Expo SDK 54 pins NDK 27.1.12297006 by default (expo-root-project's
// ExpoRootProjectPlugin sets rootProject.ext.ndkVersion via setIfNotExist,
// so it only takes the app.json value if... there IS no app.json field for
// this at all — `android.ndkVersion` isn't a recognized Expo config key).
// NDK 27.1.12297006 has a known Windows-specific linker bug where CMake/Ninja
// C++ builds fail to link libc++, producing dozens of "undefined symbol"
// errors for basic runtime functions (std::terminate, __cxa_throw, etc.) in
// expo-modules-core / react-native-nitro-modules / reanimated / worklets.
// Setting rootProject.ext.ndkVersion here (before "apply plugin: expo-root-project"
// runs) works because that plugin uses setIfNotExist and respects a value
// that's already present.
const NDK_VERSION = '26.1.10909125';
const MARKER = 'NOOKFRAME_NDK_OVERRIDE';

module.exports = function withNdkVersionOverride(config) {
  return withProjectBuildGradle(config, (config) => {
    if (config.modResults.contents.includes(MARKER)) {
      return config;
    }

    // Belt-and-suspenders: some native modules (e.g. react-native-nitro-screen-recorder)
    // don't reference rootProject.ext.ndkVersion in their own build.gradle at all, so they
    // fall back to whatever NDK version the Android Gradle Plugin defaults to instead of
    // ours. Force it on every Android subproject after it's configured. This block must
    // register its afterEvaluate hooks BEFORE "apply plugin: expo-root-project" runs,
    // because that plugin's autolinking logic eagerly evaluates subprojects — calling
    // afterEvaluate on an already-evaluated project throws.
    const injected = `// ${MARKER}
ext.ndkVersion = "${NDK_VERSION}"

subprojects { subproject ->
  afterEvaluate {
    if (subproject.hasProperty('android')) {
      subproject.android.ndkVersion = "${NDK_VERSION}"
    }
  }
}

apply plugin: "expo-root-project"`;

    config.modResults.contents = config.modResults.contents.replace(
      /apply plugin: "expo-root-project"/,
      injected
    );

    return config;
  });
};
