use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[cfg(windows)]
const EXECUTABLE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/binaries/tunnel-client-",
    env!("BETTERCHAT_TARGET_TRIPLE"),
    ".exe"
));
#[cfg(not(windows))]
const EXECUTABLE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/binaries/tunnel-client-",
    env!("BETTERCHAT_TARGET_TRIPLE")
));

pub fn notices() -> String {
    format!("OpenAI tunnel-client v0.0.22\nhttps://github.com/openai/tunnel-client/releases/tag/v0.0.22\n\n{}\n\nThird-party notices\n{}", include_str!("../../third-party/tunnel-client/LICENSE"), include_str!("../../third-party/tunnel-client/THIRD_PARTY_LICENSES.txt"))
}

pub fn install(directory: &Path) -> Result<PathBuf, String> {
    let digest = Sha256::digest(EXECUTABLE);
    let fingerprint = digest
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let directory = directory
        .join("helpers")
        .join(format!("tunnel-client-0.0.22-{fingerprint}"));
    let target = directory.join(if cfg!(windows) {
        "tunnel-client.exe"
    } else {
        "tunnel-client"
    });
    if let Ok(bytes) = std::fs::read(&target) {
        if Sha256::digest(&bytes) == digest {
            return Ok(target);
        }
    }
    std::fs::create_dir_all(&directory)
        .map_err(|_| "Could not prepare the bundled connection helper.")?;
    let temporary = directory.join(format!("helper-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        std::fs::write(&temporary, EXECUTABLE)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o700))?;
        }
        std::fs::rename(&temporary, &target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
        return Err("Could not install the bundled connection helper. Close other BetterChat windows and try again.".into());
    }
    Ok(target)
}
