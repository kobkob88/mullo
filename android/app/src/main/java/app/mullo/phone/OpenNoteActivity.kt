package app.mullo.phone

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

class OpenNoteActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val segment = intent?.data?.takeIf { it.scheme == "mullo" && it.host == "note" }?.pathSegments?.singleOrNull()
        val id = segment?.takeIf { Inbox.validId(it) && Push.validId(it) }
        val open = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (segment != null && Morning.isMorningNote(segment)) {
            open.setAction(Morning.ACTION_OPEN)
        } else if (id != null) {
            open.setAction(Push.ACTION_OPEN_NOTE).setData(Uri.parse("mullo-note://open/$id")).putExtra(Push.EXTRA_NOTE, id)
        }
        startActivity(open)
        finish()
    }
}
