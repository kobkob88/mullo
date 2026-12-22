import java.security.MessageDigest
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
}

val upload = Properties().apply {
    val f = file("${System.getProperty("user.home")}/.mullo/upload.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

val sherpaVersion = "2.0.0"
val sherpaSha256 = "f0f8716982d27cb4ce695e3934018b1342d9d3d6fdb6ef1f1658fe8bad50b4fc"
val sherpaAar: File = file("${System.getProperty("user.home")}/.mullo/sherpa-onnx-$sherpaVersion.aar").also { aar ->
    fun sha(f: File) = MessageDigest.getInstance("SHA-256").digest(f.readBytes()).joinToString("") { "%02x".format(it) }
    if (!aar.exists() || sha(aar) != sherpaSha256) {
        aar.parentFile.mkdirs()
        val part = File(aar.path + ".part")
        uri("https://github.com/k2-fsa/sherpa-onnx/releases/download/v$sherpaVersion/sherpa-onnx-$sherpaVersion.aar").toURL()
            .openStream().use { input -> part.outputStream().use { input.copyTo(it) } }
        check(sha(part) == sherpaSha256) { "sherpa-onnx $sherpaVersion: wrong SHA-256, not used" }
        part.renameTo(aar)
    }
}

val home: String = System.getProperty("user.home")
val firebase: Map<String, String> = listOf("$home/.mullo/google-services.json")
    .map(::file).firstOrNull { it.exists() }?.let { f ->
        @Suppress("UNCHECKED_CAST")
        val root = groovy.json.JsonSlurper().parse(f) as Map<String, Any?>
        val project = root["project_info"] as? Map<String, Any?> ?: emptyMap()
        @Suppress("UNCHECKED_CAST")
        val client = (root["client"] as? List<Map<String, Any?>>).orEmpty().firstOrNull {
            ((it["client_info"] as? Map<String, Any?>)?.get("android_client_info") as? Map<String, Any?>)?.get("package_name") == "app.mullo"
        }
        @Suppress("UNCHECKED_CAST")
        val values = mapOf(
            "google_app_id" to (client?.get("client_info") as? Map<String, Any?>)?.get("mobilesdk_app_id"),
            "gcm_defaultSenderId" to project["project_number"],
            "project_id" to project["project_id"],
            "google_api_key" to ((client?.get("api_key") as? List<Map<String, Any?>>)?.firstOrNull()?.get("current_key")),
        )
        if (values.values.all { it is String && it.isNotBlank() }) values.mapValues { it.value as String } else null
    } ?: emptyMap()

val phoneCode = 74

android {
    namespace = "app.mullo.phone"
    compileSdk = 36
    defaultConfig {
        applicationId = "app.mullo"
        minSdk = 30
        targetSdk = 36
        versionCode = phoneCode
        versionName = "0.1.$phoneCode"
        buildConfigField("boolean", "LOCAL_WEB", if (project.hasProperty("localWeb")) "true" else "false")
        buildConfigField("boolean", "PUSH", if (firebase.isNotEmpty()) "true" else "false")
        firebase.forEach { (name, value) -> resValue("string", name, value) }
    }
    buildFeatures { buildConfig = true; resValues = true }
    signingConfigs {
        if (upload.isNotEmpty()) create("release") {
            storeFile = file(upload.getProperty("storeFile"))
            storePassword = upload.getProperty("storePassword")
            keyAlias = upload.getProperty("keyAlias")
            keyPassword = upload.getProperty("keyPassword")
        }
    }
    buildTypes {
        release { signingConfigs.findByName("release")?.let { signingConfig = it } }    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.play.services.wearable)
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.work.runtime)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play)
    implementation(libs.googleid)
    implementation(libs.play.billing)
    implementation(files(sherpaAar))
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
}
