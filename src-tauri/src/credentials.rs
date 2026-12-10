#[cfg(windows)]
fn transform(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes
            .len()
            .try_into()
            .map_err(|_| "Credential is too large.")?,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // DPAPI binds the sealed credential to this Windows user. Never allow an OS prompt.
    let success = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if success == 0 {
        return Err(
            "Windows could not unlock the saved connection key. Enter it again to reconnect."
                .into(),
        );
    }
    let result =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as *mut _);
    }
    Ok(result)
}

pub fn seal(key: &str) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        transform(key.as_bytes(), true)
    }
    #[cfg(not(windows))]
    {
        let _ = key;
        Err("In-app secure key storage is currently supported on Windows.".into())
    }
}
pub fn unseal(bytes: &[u8]) -> Result<String, String> {
    #[cfg(windows)]
    {
        String::from_utf8(transform(bytes, false)?)
            .map_err(|_| "The saved connection key is invalid. Enter it again.".into())
    }
    #[cfg(not(windows))]
    {
        let _ = bytes;
        Err("In-app secure key storage is currently supported on Windows.".into())
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn saved_key_is_encrypted_and_bound_to_the_user() {
        let key = "synthetic-runtime-key-for-credential-test";
        let encrypted = super::seal(key).unwrap();
        assert!(!encrypted
            .windows(key.len())
            .any(|part| part == key.as_bytes()));
        assert_eq!(super::unseal(&encrypted).unwrap(), key);
        assert_ne!(super::seal(key).unwrap(), encrypted);
        assert!(super::unseal(b"invalid encrypted key").is_err());
    }
}
