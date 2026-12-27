package com.streamsnifferd.app.common

/** 带错误码的领域异常；message 面向用户，直接显示在界面上。 */
class AppException(
    val code: String,
    message: String,
    val retryable: Boolean = false,
) : Exception(message)
