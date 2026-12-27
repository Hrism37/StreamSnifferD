package com.streamsnifferd.app.download

import com.streamsnifferd.app.net.SessionHeaders

enum class TaskStatus(val label: String) {
    QUEUED("排队中"),
    RUNNING("下载中"),
    PAUSED("已暂停"),
    COMPLETED("已完成"),
    FAILED("失败"),
    CANCELED("已取消"),
}

data class DownloadTask(
    val id: String,
    val title: String,
    val url: String,
    val headers: SessionHeaders = SessionHeaders(),
    val manualKeyText: String? = null,
    val status: TaskStatus = TaskStatus.QUEUED,
    val progress: Float = 0f,
    val completedSegments: Int = 0,
    val totalSegments: Int = 0,
    val bytesDownloaded: Long = 0L,
    val message: String? = null,
    val error: String? = null,
    val outputPath: String? = null,
    val exported: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
) {
    val isActive: Boolean get() = status == TaskStatus.QUEUED || status == TaskStatus.RUNNING
}
