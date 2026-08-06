const { withAppBuildGradle } = require('@expo/config-plugins');

// Adds a `release` signingConfig that reads the keystore path/passwords from
// environment variables, and points buildTypes.release at it instead of the
// debug keystore. Keeps secrets out of the generated (git-ignored) android/
// directory entirely — set NOOKFRAME_KEYSTORE_PATH / NOOKFRAME_KEYSTORE_PASSWORD
// / NOOKFRAME_KEY_ALIAS / NOOKFRAME_KEY_PASSWORD before running a local
// `./gradlew bundleRelease`. Not needed for EAS builds (EAS manages its own
// credentials remotely).

const MARKER = 'NOOKFRAME_RELEASE_SIGNING';

module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (config) => {
    let contents = config.modResults.contents;

    if (contents.includes(MARKER)) {
      return config;
    }

    contents = contents.replace(/signingConfigs\s*\{/, (match) => {
      return `${match}
        release {
            // ${MARKER}
            storeFile file(System.getenv("NOOKFRAME_KEYSTORE_PATH") ?: "../../credentials/nookframe-release.keystore")
            storePassword System.getenv("NOOKFRAME_KEYSTORE_PASSWORD")
            keyAlias System.getenv("NOOKFRAME_KEY_ALIAS") ?: "nookframe"
            // PKCS12 keystores use the same password for the store and the key.
            keyPassword System.getenv("NOOKFRAME_KEYSTORE_PASSWORD")
        }`;
    });

    // Anchor on the distinctive comment inside buildTypes.release (rather than the
    // word "release" alone) to avoid also matching the signingConfigs.release block
    // we just inserted above, or buildTypes.debug.
    contents = contents.replace(
      /(\/\/ Caution! In production[\s\S]*?signingConfig\s+signingConfigs\.)debug/,
      '$1release'
    );

    config.modResults.contents = contents;
    return config;
  });
};
