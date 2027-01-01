package com.streamsnifferd.app

import android.app.Application
import com.streamsnifferd.app.download.DownloadCenter
import com.streamsnifferd.app.net.CookieStore

class StreamSnifferApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DownloadCenter.init(this)
        CookieStore.init(this)
    }
}
