//! Windows only: the ssh processes we start must not outlive us.
//!
//! On Windows a child keeps running when its parent is gone, whatever ended the parent: Quit,
//! an installer replacing the app, a crash. An orphaned `ssh.exe` keeps its tmux client attached
//! on the host for days. A job object with "kill on close" that holds this process and
//! therefore everything it starts fixes that: the job's only handle is ours, it closes when we
//! exit, and Windows then ends what is left in the job.
#![cfg(windows)]

use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

/// Put this process (and so its future children) into a kill-on-close job. Best effort: on
/// failure nothing changes.
pub fn end_children_with_us() {
    // SAFETY: plain Win32 calls with a zero-initialised, correctly sized limit structure; the
    // job handle is deliberately never closed (it must live as long as the process).
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const info).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if set == 0 || AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            CloseHandle(job);
        }
    }
}
