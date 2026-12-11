package chat.agentes.apkinstaller

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.MessageDigest

/**
 * The system's install flow for an app update downloaded inside the app. Android always asks the person to confirm:
 * this only checks the "install unknown apps" switch, hashes the downloaded file, and hands the APK to the installer.
 */
class ApkInstallerModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun file(path: String): File {
    val raw = if (path.startsWith("file://")) Uri.parse(path).path else path
    val file = File(requireNotNull(raw) { "no file path" })
    require(file.exists() && file.isFile) { "no file at $path" }
    return file
  }

  override fun definition() = ModuleDefinition {
    Name("ApkInstaller")

    AsyncFunction("canInstall") {
      context.packageManager.canRequestPackageInstalls()
    }

    AsyncFunction("openInstallSettings") {
      val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
        data = Uri.parse("package:${context.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      Unit
    }

    AsyncFunction("sha256") { path: String ->
      val digest = MessageDigest.getInstance("SHA-256")
      file(path).inputStream().use { input ->
        val buffer = ByteArray(8192)
        while (true) {
          val read = input.read(buffer)
          if (read <= 0) break
          digest.update(buffer, 0, read)
        }
      }
      digest.digest().joinToString("") { "%02x".format(it) }
    }

    AsyncFunction("install") { path: String ->
      val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.FileSystemFileProvider",
        file(path),
      )
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      Unit
    }
  }
}
