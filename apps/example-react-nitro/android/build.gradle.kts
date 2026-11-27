plugins {
  id("com.android.application") version "8.13.2" apply false
  id("com.android.library") version "8.13.2" apply false
  id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}

// Compile the workspace SDK projects with the same NDK as the React Nitro runtime.
subprojects {
  plugins.withId("com.android.library") {
    extensions.configure<com.android.build.gradle.LibraryExtension> {
      ndkVersion = "29.0.14206865"
    }
  }
}

project(":performance-analytics-android") {
  plugins.withId("org.jetbrains.kotlin.android") {
    extensions.configure<org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension> {
      compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_1_8)
    }
  }
}
