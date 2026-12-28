//! OS file manager integration: Windows Explorer right-click menu (`HKCU`) and macOS Finder Quick Actions.

#[cfg(any(windows, target_os = "macos", test))]
use std::path::Path;

use serde::Serialize;

#[cfg(any(windows, target_os = "macos", test))]
pub const UPLOAD_LABEL: &str = "ArielDrop으로 업로드";
#[cfg(any(windows, target_os = "macos", test))]
pub const DIRECT_LABEL: &str = "ArielDrop 직접 전송";

#[cfg(any(windows, test))]
const WIN_UPLOAD_KEY: &str = r"Software\Classes\*\shell\ArielDropUpload";
#[cfg(any(windows, test))]
const WIN_DIRECT_KEY: &str = r"Software\Classes\*\shell\ArielDropDirect";

#[cfg(any(target_os = "macos", test))]
const MAC_BUNDLE_ID: &str = "com.arieldrop.desktop";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsMenuStatus {
    pub supported: bool,
    pub platform: &'static str,
    pub enabled: bool,
}

#[cfg(windows)]
pub fn status() -> OsMenuStatus {
    OsMenuStatus {
        supported: true,
        platform: "windows",
        enabled: windows_impl::is_enabled(),
    }
}

#[cfg(target_os = "macos")]
pub fn status() -> OsMenuStatus {
    OsMenuStatus {
        supported: true,
        platform: "macos",
        enabled: macos_impl::is_enabled(),
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn status() -> OsMenuStatus {
    OsMenuStatus {
        supported: false,
        platform: "other",
        enabled: false,
    }
}

#[cfg(windows)]
pub fn set_enabled(enabled: bool) -> Result<(), String> {
    windows_impl::set_enabled(enabled)
}

#[cfg(target_os = "macos")]
pub fn set_enabled(enabled: bool) -> Result<(), String> {
    macos_impl::set_enabled(enabled)
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn set_enabled(_enabled: bool) -> Result<(), String> {
    Err("이 운영체제에서는 탐색기 메뉴 연동을 지원하지 않습니다".to_owned())
}

#[cfg(any(windows, test))]
fn windows_icon_value(exe: &Path) -> String {
    format!("\"{}\",0", exe.to_string_lossy())
}

#[cfg(any(windows, test))]
fn windows_command_value(exe: &Path, flag: &str) -> String {
    format!("\"{}\" {flag} \"%1\"", exe.to_string_lossy())
}

#[cfg(any(target_os = "macos", test))]
fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(any(target_os = "macos", test))]
fn shell_single_quote(input: &str) -> String {
    format!("'{}'", input.replace('\'', "'\\''"))
}

#[cfg(any(target_os = "macos", test))]
fn macos_workflow_dir(services_dir: &Path, label: &str) -> std::path::PathBuf {
    services_dir.join(format!("{label}.workflow"))
}

#[cfg(any(target_os = "macos", test))]
fn build_macos_info_plist(label: &str) -> String {
    let escaped = xml_escape(label);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSBackgroundColorName</key>
			<string>background</string>
			<key>NSIconName</key>
			<string>NSActionTemplate</string>
			<key>NSMenuItem</key>
			<dict>
				<key>default</key>
				<string>{escaped}</string>
			</dict>
			<key>NSMessage</key>
			<string>runWorkflowAsService</string>
			<key>NSRequiredContext</key>
			<dict>
				<key>NSApplicationIdentifier</key>
				<string>com.apple.finder</string>
			</dict>
			<key>NSSendFileTypes</key>
			<array>
				<string>public.item</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
"#
    )
}

#[cfg(any(target_os = "macos", test))]
fn build_macos_shell_script(exe: &Path, flag: &str) -> String {
    let quoted_bin = shell_single_quote(&exe.to_string_lossy());
    format!(
        r#"APP_BIN={quoted_bin}
if [ ! -x "$APP_BIN" ]; then
  APP_PATH="$(mdfind "kMDItemCFBundleIdentifier == '{MAC_BUNDLE_ID}'" | head -n 1)"
  if [ -n "$APP_PATH" ]; then
    APP_BIN="$APP_PATH/Contents/MacOS/ArielDrop"
  fi
fi
if pgrep -x "ArielDrop" >/dev/null 2>&1 && [ -x "$APP_BIN" ]; then
  "$APP_BIN" {flag} "$@" >/dev/null 2>&1 &
else
  open -b "{MAC_BUNDLE_ID}" --args {flag} "$@"
fi"#
    )
}

#[cfg(any(target_os = "macos", test))]
fn build_macos_document_wflow(exe: &Path, flag: &str) -> String {
    let script = xml_escape(&build_macos_shell_script(exe, flag));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>AMApplicationBuild</key>
	<string>523</string>
	<key>AMApplicationVersion</key>
	<string>2.10</string>
	<key>AMDocumentVersion</key>
	<string>2</string>
	<key>actions</key>
	<array>
		<dict>
			<key>action</key>
			<dict>
				<key>AMAccepts</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Optional</key>
					<true/>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>AMActionVersion</key>
				<string>2.0.3</string>
				<key>AMApplication</key>
				<array>
					<string>Automator</string>
				</array>
				<key>AMParameterProperties</key>
				<dict>
					<key>COMMAND_STRING</key>
					<dict/>
					<key>CheckedForUserDefaultShell</key>
					<dict/>
					<key>inputMethod</key>
					<dict/>
					<key>shell</key>
					<dict/>
					<key>source</key>
					<dict/>
				</dict>
				<key>AMProvides</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>ActionBundlePath</key>
				<string>/System/Library/Automator/Run Shell Script.action</string>
				<key>ActionName</key>
				<string>Run Shell Script</string>
				<key>ActionParameters</key>
				<dict>
					<key>COMMAND_STRING</key>
					<string>{script}</string>
					<key>CheckedForUserDefaultShell</key>
					<true/>
					<key>inputMethod</key>
					<integer>1</integer>
					<key>shell</key>
					<string>/bin/bash</string>
					<key>source</key>
					<string></string>
				</dict>
				<key>BundleIdentifier</key>
				<string>com.apple.RunShellScript</string>
				<key>CFBundleVersion</key>
				<string>2.0.3</string>
				<key>CanShowSelectedItemsWhenRun</key>
				<false/>
				<key>CanShowWhenRun</key>
				<true/>
				<key>Category</key>
				<array>
					<string>AMCategoryUtilities</string>
				</array>
				<key>Class Name</key>
				<string>RunShellScriptAction</string>
				<key>InputUUID</key>
				<string>B1A00001-0000-4000-8000-000000000001</string>
				<key>Keywords</key>
				<array>
					<string>Shell</string>
					<string>Script</string>
				</array>
				<key>OutputUUID</key>
				<string>B1A00001-0000-4000-8000-000000000002</string>
				<key>UUID</key>
				<string>B1A00001-0000-4000-8000-000000000003</string>
				<key>UnlocalizedApplications</key>
				<array>
					<string>Automator</string>
				</array>
			</dict>
		</dict>
	</array>
	<key>connectors</key>
	<dict/>
	<key>workflowMetaData</key>
	<dict>
		<key>applicationBundleID</key>
		<string>com.apple.finder</string>
		<key>applicationBundleIDsByPath</key>
		<dict>
			<key>/System/Library/CoreServices/Finder.app</key>
			<string>com.apple.finder</string>
		</dict>
		<key>applicationPath</key>
		<string>/System/Library/CoreServices/Finder.app</string>
		<key>applicationPaths</key>
		<array>
			<string>/System/Library/CoreServices/Finder.app</string>
		</array>
		<key>inputTypeIdentifier</key>
		<string>com.apple.Automator.fileSystemObject</string>
		<key>outputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>presentationMode</key>
		<integer>15</integer>
		<key>processesInput</key>
		<false/>
		<key>serviceApplicationBundleID</key>
		<string>com.apple.finder</string>
		<key>serviceApplicationPath</key>
		<string>/System/Library/CoreServices/Finder.app</string>
		<key>serviceInputTypeIdentifier</key>
		<string>com.apple.Automator.fileSystemObject</string>
		<key>serviceOutputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>serviceProcessesInput</key>
		<false/>
		<key>systemImageName</key>
		<string>NSActionTemplate</string>
		<key>useAutomaticInputType</key>
		<false/>
		<key>workflowTypeIdentifier</key>
		<string>com.apple.Automator.servicesMenu</string>
	</dict>
</dict>
</plist>
"#
    )
}

#[cfg(any(target_os = "macos", test))]
fn write_macos_workflows(services_dir: &Path, exe: &Path) -> Result<(), String> {
    for (label, flag) in [(UPLOAD_LABEL, "--upload"), (DIRECT_LABEL, "--direct")] {
        let contents = macos_workflow_dir(services_dir, label).join("Contents");
        std::fs::create_dir_all(&contents)
            .map_err(|error| format!("빠른 동작 폴더를 만들지 못했습니다: {error}"))?;
        std::fs::write(contents.join("Info.plist"), build_macos_info_plist(label))
            .map_err(|error| format!("빠른 동작 설정을 저장하지 못했습니다: {error}"))?;
        std::fs::write(contents.join("document.wflow"), build_macos_document_wflow(exe, flag))
            .map_err(|error| format!("빠른 동작 스크립트를 저장하지 못했습니다: {error}"))?;
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn remove_macos_workflows(services_dir: &Path) -> Result<(), String> {
    for label in [UPLOAD_LABEL, DIRECT_LABEL] {
        let bundle = macos_workflow_dir(services_dir, label);
        if bundle.exists() {
            std::fs::remove_dir_all(&bundle)
                .map_err(|error| format!("빠른 동작을 제거하지 못했습니다: {error}"))?;
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn has_macos_workflows(services_dir: &Path) -> bool {
    [UPLOAD_LABEL, DIRECT_LABEL]
        .iter()
        .all(|label| macos_workflow_dir(services_dir, label).join("Contents/document.wflow").is_file())
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use std::path::PathBuf;

    use super::{has_macos_workflows, remove_macos_workflows, write_macos_workflows};

    fn services_dir() -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME").ok_or_else(|| "사용자 홈 폴더를 찾지 못했습니다".to_owned())?;
        Ok(PathBuf::from(home).join("Library/Services"))
    }

    pub fn is_enabled() -> bool {
        services_dir().is_ok_and(|dir| has_macos_workflows(&dir))
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let dir = services_dir()?;
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|error| format!("앱 실행 경로를 확인하지 못했습니다: {error}"))?;
            write_macos_workflows(&dir, &exe)?;
        } else {
            remove_macos_workflows(&dir)?;
        }
        let _ = std::process::Command::new("/System/Library/CoreServices/pbs").arg("-update").status();
        Ok(())
    }
}

#[cfg(windows)]
mod windows_impl {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, path::Path, ptr};

    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegOpenKeyExW, RegSetValueExW, HKEY,
            HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
        },
    };

    use super::{
        windows_command_value, windows_icon_value, DIRECT_LABEL, UPLOAD_LABEL, WIN_DIRECT_KEY,
        WIN_UPLOAD_KEY,
    };

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn key_exists(subkey: &str) -> bool {
        let mut handle: HKEY = ptr::null_mut();
        let wide_key = wide(subkey);
        let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, wide_key.as_ptr(), 0, KEY_READ, &mut handle) };
        if status == ERROR_SUCCESS {
            unsafe { RegCloseKey(handle) };
            true
        } else {
            false
        }
    }

    fn set_reg_sz(handle: HKEY, name: Option<&str>, value: &str) -> Result<(), String> {
        let wide_name = name.map(wide);
        let wide_val = wide(value);
        let byte_len = (wide_val.len() * std::mem::size_of::<u16>()) as u32;
        let status = unsafe {
            RegSetValueExW(
                handle,
                wide_name.as_ref().map_or(ptr::null(), |n| n.as_ptr()),
                0,
                REG_SZ,
                wide_val.as_ptr().cast::<u8>(),
                byte_len,
            )
        };
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(format!("레지스트리 값을 저장하지 못했습니다 (오류 {status})"))
        }
    }

    fn register_verb(subkey: &str, label: &str, exe: &Path, flag: &str) -> Result<(), String> {
        let mut key: HKEY = ptr::null_mut();
        let wide_key = wide(subkey);
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wide_key.as_ptr(),
                0,
                ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                ptr::null(),
                &mut key,
                ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("탐색기 메뉴 키를 만들지 못했습니다 (오류 {status})"));
        }
        let main_result = (|| {
            set_reg_sz(key, None, label)?;
            set_reg_sz(key, Some("Icon"), &windows_icon_value(exe))
        })();
        unsafe { RegCloseKey(key) };
        main_result?;

        let cmd_key_path = format!(r"{subkey}\command");
        let mut cmd_key: HKEY = ptr::null_mut();
        let wide_cmd = wide(&cmd_key_path);
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wide_cmd.as_ptr(),
                0,
                ptr::null_mut(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                ptr::null(),
                &mut cmd_key,
                ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("탐색기 실행 명령 키를 만들지 못했습니다 (오류 {status})"));
        }
        let cmd_result = set_reg_sz(cmd_key, None, &windows_command_value(exe, flag));
        unsafe { RegCloseKey(cmd_key) };
        cmd_result
    }

    fn delete_verb(subkey: &str) -> Result<(), String> {
        let wide_key = wide(subkey);
        let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide_key.as_ptr()) };
        if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(format!("탐색기 메뉴를 제거하지 못했습니다 (오류 {status})"))
        }
    }

    pub fn is_enabled() -> bool {
        key_exists(&format!(r"{WIN_UPLOAD_KEY}\command")) && key_exists(&format!(r"{WIN_DIRECT_KEY}\command"))
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|error| format!("앱 실행 경로를 확인하지 못했습니다: {error}"))?;
            register_verb(WIN_UPLOAD_KEY, UPLOAD_LABEL, &exe, "--upload")?;
            register_verb(WIN_DIRECT_KEY, DIRECT_LABEL, &exe, "--direct")?;
        } else {
            delete_verb(WIN_UPLOAD_KEY)?;
            delete_verb(WIN_DIRECT_KEY)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn builds_windows_registry_values() {
        let exe = Path::new(r"C:\Program Files\ArielDrop\ArielDrop.exe");
        assert_eq!(windows_icon_value(exe), r#""C:\Program Files\ArielDrop\ArielDrop.exe",0"#);
        assert_eq!(
            windows_command_value(exe, "--upload"),
            r#""C:\Program Files\ArielDrop\ArielDrop.exe" --upload "%1""#
        );
        assert_eq!(
            windows_command_value(exe, "--direct"),
            r#""C:\Program Files\ArielDrop\ArielDrop.exe" --direct "%1""#
        );
        assert_eq!(WIN_UPLOAD_KEY, r"Software\Classes\*\shell\ArielDropUpload");
        assert_eq!(WIN_DIRECT_KEY, r"Software\Classes\*\shell\ArielDropDirect");
    }

    #[test]
    fn writes_and_removes_macos_quick_action_workflows() {
        let dir = std::env::temp_dir().join(format!("ariel-os-menu-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = PathBuf::from("/Applications/ArielDrop's & App/Contents/MacOS/ArielDrop");

        assert!(!has_macos_workflows(&dir));
        write_macos_workflows(&dir, &exe).unwrap();
        assert!(has_macos_workflows(&dir));

        let upload_plist = std::fs::read_to_string(
            macos_workflow_dir(&dir, UPLOAD_LABEL).join("Contents/Info.plist"),
        )
        .unwrap();
        assert!(upload_plist.contains(UPLOAD_LABEL));
        assert!(upload_plist.contains("com.apple.finder"));

        let direct_wflow = std::fs::read_to_string(
            macos_workflow_dir(&dir, DIRECT_LABEL).join("Contents/document.wflow"),
        )
        .unwrap();
        assert!(direct_wflow.contains("--direct"));
        assert!(direct_wflow.contains("&amp;"));
        assert!(direct_wflow.contains("com.arieldrop.desktop"));

        remove_macos_workflows(&dir).unwrap();
        assert!(!has_macos_workflows(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
