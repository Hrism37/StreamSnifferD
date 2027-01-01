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
    val variantLabel: String? = null,
    val audioUri: String? = null,
    val audioLabel: String? = null,
    val subtitleUri: String? = null,
    val subtitleLabel: String? = null,
    val concurrency: Int = 8,
    val retries: Int = 5,
    val liveMaxDurationSec: Int = 1800,
    val status: TaskStatus = TaskStatus.QUEUED,
    val progress: Float = 0f,
    val completedSegments: Int = 0,
    val totalSegments: Int = 0,
    val bytesDownloaded: Long = 0L,
    val speedBytesPerSec: Long = 0L,
    val etaSeconds: Long? = null,
    val totalDuration: Double = 0.0,
    val format: String = "ts",
    val isLive: Boolean = false,
    val message: String? = null,
    val error: String? = null,
    val outputPath: String? = null,
    val audioPath: String? = null,
    val subtitlePath: String? = null,
    val exported: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val startedAt: Long? = null,
    val updatedAt: Long = System.currentTimeMillis(),
) {
    val isActive: Boolean get() = status == TaskStatus.QUEUED || status == TaskStatus.RUNNING
}

/** 开始任务时由界面传入的可选项；缺省值保持与旧调用兼容。 */
data class DownloadOptions(
    val concurrency: Int? = null,
    val retries: Int? = null,
    val liveMaxDurationSec: Int? = null,
    val variantLabel: String? = null,
    val audioUri: String? = null,
    val audioLabel: String? = null,
    val subtitleUri: String? = null,
    val subtitleLabel: String? = null,
)
