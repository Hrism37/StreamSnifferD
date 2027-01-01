package com.streamsnifferd.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.streamsnifferd.app.browser.ClipboardMonitor
import com.streamsnifferd.app.ui.StreamSnifferAppRoot
import com.streamsnifferd.app.ui.theme.StreamSnifferTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            StreamSnifferTheme {
                StreamSnifferAppRoot()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        ClipboardMonitor.check(this)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) ClipboardMonitor.check(this)
    }
}
