package chat.agentes.apkinstaller

import android.content.Context
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.util.Log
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
  companion object {
    const val TAG = "ApkInstaller"
    const val APK_MIME = "application/vnd.android.package-archive"

    /** The package installer action is handled correctly by Android and OEM installers. */
    internal fun installIntent(uri: Uri): Intent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
      setDataAndType(uri, APK_MIME)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun file(path: String): File {
    val parsed = runCatching { Uri.parse(path) }.getOrNull()
    val raw = when (parsed?.scheme?.lowercase()) {
      null, "" -> path
      "file" -> parsed.path
      else -> throw IllegalArgumentException("unsupported update file URI: ${parsed.scheme}")
    }
    val file = File(requireNotNull(raw) { "no file path" })
    require(file.exists() && file.isFile) { "no file at $path" }
    return file
  }

  /**
   * Keep the APK under this app's cache root. Expo's cache URI normally already is there, but explicitly staging it
   * avoids OEM FileProvider implementations rejecting a provider path produced by a different Expo module.
   */
  private fun stage(file: File): File {
    val directory = File(context.cacheDir, "apk-installer").apply { mkdirs() }
    val target = File(directory, "update.apk")
    if (file.absoluteFile != target.absoluteFile) {
      file.inputStream().use { input -> target.outputStream().use { output -> input.copyTo(output) } }
    }
    require(target.exists() && target.isFile && target.length() > 0) { "could not stage update APK" }
    return target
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
      val source = file(path)
      val staged = stage(source)
      val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.FileSystemFileProvider",
        staged,
      )
      Log.i(TAG, "starting package installer: source=${source.absolutePath}, staged=${staged.absolutePath}, uri=$uri")
      val intent = installIntent(uri)
      try {
        context.startActivity(intent)
      } catch (_: ActivityNotFoundException) {
        // A few older vendor builds do not advertise ACTION_INSTALL_PACKAGE. Keep a compatibility fallback.
        Log.w(TAG, "ACTION_INSTALL_PACKAGE unavailable; falling back to ACTION_VIEW")
        context.startActivity(Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, APK_MIME)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        })
      }
      Unit
    }
  }
}
