package expo.modules.mediahash

import java.io.InputStream
import java.security.MessageDigest

internal fun mediaDigest(input: InputStream, size: Long, canceled: () -> Boolean): String {
  val digest = MessageDigest.getInstance("SHA-256")
  val buffer = ByteArray(256 * 1024)
  var total = 0L
  while (true) {
    check(!canceled())
    val count = input.read(buffer)
    if (count < 0) break
    total += count
    check(count > 0 && total <= size)
    digest.update(buffer, 0, count)
  }
  check(total == size && !canceled())
  return digest.digest().joinToString("") { "%02x".format(it) }
}
