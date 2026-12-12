package chat.agentes.apkinstaller

import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkInstallerIntentTest {
  @Test
  fun usesTheAndroidPackageInstallerActionAndGrantsReadAccess() {
    val uri = Uri.parse("content://chat.agentes.app.FileSystemFileProvider/cache/update.apk")

    val intent = ApkInstallerModule.installIntent(uri)

    assertEquals(Intent.ACTION_INSTALL_PACKAGE, intent.action)
    assertEquals("application/vnd.android.package-archive", intent.type)
    assertEquals(uri, intent.data)
    assertTrue(intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
    assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
  }
}
