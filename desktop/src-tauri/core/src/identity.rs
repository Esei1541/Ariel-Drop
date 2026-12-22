use std::{fs, io, path::Path};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use p256::{
    ecdsa::{signature::Signer, DerSignature, SigningKey},
    pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey},
};
use sha2::{Digest, Sha256};

pub const EMPTY_BODY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
pub const UNSIGNED_PAYLOAD: &str = "UNSIGNED-PAYLOAD";

/// The key this computer signs its requests with. The server only ever sees the public half.
pub struct DeviceKey(SigningKey);

impl DeviceKey {
    /// Reads the stored key, or makes a new one when there is none or it cannot be read any more.
    pub fn load_or_create(path: &Path) -> io::Result<Self> {
        if let Ok(stored) = fs::read(path) {
            if let Some(key) = protect::open(&stored).and_then(|der| SigningKey::from_pkcs8_der(&der).ok()) {
                return Ok(Self(key));
            }
        }
        let key = SigningKey::random(&mut rand_core::OsRng);
        let der = key.to_pkcs8_der().map_err(io::Error::other)?;
        crate::store::write_private(path, &protect::seal(der.as_bytes())?)?;
        Ok(Self(key))
    }

    fn public_key_der(&self) -> Vec<u8> {
        self.0.verifying_key().to_public_key_der().expect("a P-256 public key encodes").into_vec()
    }

    pub fn public_key_base64(&self) -> String {
        STANDARD.encode(self.public_key_der())
    }

    /// The fingerprint the server shows for this key.
    pub fn fingerprint(&self) -> String {
        sha256_hex(&self.public_key_der())
    }

    /// Base64 DER signature of the request as the server rebuilds it.
    pub fn sign(
        &self,
        method: &str,
        path_and_query: &str,
        timestamp: u64,
        nonce: &str,
        body_sha256: &str,
    ) -> String {
        let message = format!("{method}\n{path_and_query}\n{timestamp}\n{nonce}\n{body_sha256}");
        let signature: DerSignature = self.0.sign(message.as_bytes());
        STANDARD.encode(signature.as_bytes())
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// On Windows the key file is readable by this Windows account only, through DPAPI.
#[cfg(windows)]
mod protect {
    use std::{io, ptr};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };

    fn run(
        input: &[u8],
        call: impl FnOnce(*const CRYPT_INTEGER_BLOB, *mut CRYPT_INTEGER_BLOB) -> i32,
    ) -> io::Result<Vec<u8>> {
        let source = CRYPT_INTEGER_BLOB { cbData: input.len() as u32, pbData: input.as_ptr().cast_mut() };
        let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
        if call(&source, &mut output) == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: on success the system returns `cbData` bytes that the caller frees with LocalFree.
        unsafe {
            let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(output.pbData.cast());
            Ok(bytes)
        }
    }

    pub fn seal(plain: &[u8]) -> io::Result<Vec<u8>> {
        // SAFETY: both blobs outlive the call and the optional arguments are null.
        run(plain, |i, o| unsafe {
            CryptProtectData(
                i,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                o,
            )
        })
    }

    pub fn open(sealed: &[u8]) -> Option<Vec<u8>> {
        // SAFETY: both blobs outlive the call and the optional arguments are null.
        run(sealed, |i, o| unsafe {
            CryptUnprotectData(
                i,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                o,
            )
        })
        .ok()
    }
}

/// Elsewhere the file mode (owner only) protects the key. Without a paid developer certificate the
/// macOS keychain would ask for the password again after every update.
#[cfg(not(windows))]
mod protect {
    pub fn seal(plain: &[u8]) -> std::io::Result<Vec<u8>> {
        Ok(plain.to_vec())
    }

    pub fn open(sealed: &[u8]) -> Option<Vec<u8>> {
        Some(sealed.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_key_and_replaces_an_unreadable_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device.key");
        let first = DeviceKey::load_or_create(&path).unwrap().public_key_base64();
        assert_eq!(DeviceKey::load_or_create(&path).unwrap().public_key_base64(), first);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&path, b"broken").unwrap();
        let replaced = DeviceKey::load_or_create(&path).unwrap().public_key_base64();
        assert_ne!(replaced, first);
        assert_eq!(DeviceKey::load_or_create(&path).unwrap().public_key_base64(), replaced);
    }
}
