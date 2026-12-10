// The OS closes this handle after normal exit or a crash and terminates only
// the helper process tree assigned by this BetterChat instance.
#[cfg(windows)]
pub struct ChildJob(isize);
#[cfg(not(windows))]
pub struct ChildJob;
impl ChildJob {
    pub fn attach(pid: u32) -> Result<Self, String> {
        #[cfg(windows)]
        {
            use windows_sys::Win32::{
                Foundation::CloseHandle,
                System::{JobObjects::*, Threading::*},
            };
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err("Windows could not supervise the connection helper.".into());
                }
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &limits as *const _ as *const _,
                    std::mem::size_of_val(&limits) as u32,
                ) == 0
                {
                    CloseHandle(job);
                    return Err("Windows could not supervise the connection helper.".into());
                }
                let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if process.is_null() {
                    CloseHandle(job);
                    return Err("Windows could not supervise the connection helper.".into());
                }
                let assigned = AssignProcessToJobObject(job, process);
                CloseHandle(process);
                if assigned == 0 {
                    CloseHandle(job);
                    return Err("Windows could not supervise the connection helper.".into());
                }
                Ok(Self(job as isize))
            }
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            Ok(Self)
        }
    }
}
#[cfg(windows)]
impl Drop for ChildJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0 as *mut _);
        }
    }
}
