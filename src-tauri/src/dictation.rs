#[cfg(target_os = "macos")]
mod apple {
    use std::ffi::{CStr, c_char, c_void};
    use tokio::sync::oneshot;
    type Sender = oneshot::Sender<Result<String, String>>;
    type Reply = extern "C" fn(*mut c_void, *const c_char, *const c_char);
    unsafe extern "C" {
        fn pl_listen(context: *mut c_void, reply: Reply, english: i32);
        fn pl_stop(cancel: i32);
    }

    extern "C" fn complete(context: *mut c_void, text: *const c_char, error: *const c_char) {
        // The main-queue session invokes the callback exactly once. Copy both
        // NSString buffers while their owners are still alive on that queue.
        let tx = unsafe { Box::from_raw(context.cast::<Sender>()) };
        let copy = |ptr| {
            unsafe { CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned()
        };
        let value = if !error.is_null() {
            Err(copy(error))
        } else if !text.is_null() {
            Ok(copy(text))
        } else {
            Ok(String::new())
        };
        let _ = tx.send(value);
    }
    pub async fn listen(english: bool) -> Result<String, String> {
        let (tx, rx) = oneshot::channel::<Result<String, String>>();
        // Ownership transfers to complete, even when permissions are denied.
        unsafe { pl_listen(Box::into_raw(Box::new(tx)).cast(), complete, english.into()) };
        rx.await.map_err(|_| "听写已中断".to_string())?
    }
    pub fn stop(cancel: bool) {
        unsafe { pl_stop(cancel.into()) };
    }
}

#[tauri::command]
pub async fn dictate(english: bool) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    return apple::listen(english).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = english;
        Err("仅 Mac 桌面版支持听写".into())
    }
}
#[tauri::command]
pub fn stop_dictation(cancel: bool) {
    #[cfg(target_os = "macos")]
    apple::stop(cancel);
    #[cfg(not(target_os = "macos"))]
    let _ = cancel;
}
