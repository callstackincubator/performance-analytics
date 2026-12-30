plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
  id("com.callstack.regression") version "0.3.0"
}

val benchmarkAssets = layout.buildDirectory.dir("benchmark/assets")

android {
  namespace = "com.example.performanceanalyticsexample"
  compileSdk = 36
  ndkVersion = "29.0.14206865"
  defaultConfig {
    applicationId = "com.example.performanceanalyticsexample"
    minSdk = 26
    targetSdk = 36
    testInstrumentationRunner = "com.example.performanceanalyticsexample.BenchmarkInstrumentation"
    versionCode = 1
    versionName = "1.0"
  }
  testBuildType = "release"
  sourceSets["androidTest"].assets.srcDir(benchmarkAssets)
  signingConfigs {
    getByName("debug") {
      storeFile = file("debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
  }
  buildTypes {
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      // Caution! In production, you need to generate your own keystore file.
      // See https://developer.android.com/studio/publish/app-signing.
      signingConfig = signingConfigs.getByName("debug")
    }
  }
}

dependencies {
  val runtime = project(":runtime")
  implementation(runtime)
  val androidSdk = project(":performance-analytics-android")
  androidTestImplementation(androidSdk)
}

val bundleThreadBenchmark = tasks.register<Exec>("bundleThreadBenchmark") {
  val exampleDirectory = rootProject.file("..")
  workingDir(exampleDirectory)
  val output = benchmarkAssets.get().asFile
  commandLine("bun", "benchmarks/bundle.ts", output.absolutePath)
}
tasks.matching { it.name == "mergeReleaseAndroidTestAssets" }.configureEach {
  dependsOn(bundleThreadBenchmark)
}
