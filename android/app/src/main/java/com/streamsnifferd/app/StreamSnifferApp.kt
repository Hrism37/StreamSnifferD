package com.streamsnifferd.app

import android.app.Application
import com.streamsnifferd.app.download.DownloadCenter

class StreamSnifferApp : Application() {
    override fun onCreate() {
        super.onCreate()
        DownloadCenter.init(this)
    }
}
