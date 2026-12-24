use std::fs;
use std::path::PathBuf;

#[cfg_attr(target_os = "macos", allow(dead_code))]
const CREDENTIAL_PREFIX: &str = "Stealth-Screen:BYOK:";
#[cfg(target_os = "macos")]
const KEYCHAIN_SERVICE: &str = "Stealth-Screen:BYOK";

/// `.env` variable names mapped to the provider IDs used in saved keys.
const DOTENV_KEY_PROVIDERS: &[(&str, &str)] = &[
    ("GEMINI_API_KEY", "gemini"),
    ("GROQ_API_KEY", "groq"),
    ("OPENROUTER_API_KEY", "openrouter"),
    ("OPENAI_API_KEY", "openai"),
    ("ANTHROPIC_API_KEY", "anthropic"),
    ("DEEPSEEK_API_KEY", "deepseek"),
    ("XAI_API_KEY", "xai"),
    ("NVIDIA_API_KEY", "nvidia"),
    ("MISTRAL_API_KEY", "mistral"),
    ("CUSTOM_API_KEY", "custom"),
    ("DEEPGRAM_API_KEY", "deepgram"),
    ("AZURE_SPEECH_KEY", "azure_speech"),
    ("AZURE_SPEECH_REGION", "azure_region"),
];

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn target_name(provider: &str) -> String {
    format!(
        "{CREDENTIAL_PREFIX}{}",
        provider.trim().to_ascii_lowercase()
    )
}

#[cfg(target_os = "windows")]
mod imp {
    use super::target_name;
    use std::slice;
    use windows::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    };
    use windows::core::{HSTRING, PWSTR};

    pub fn store_api_key(provider: &str, secret: &str) -> Result<(), String> {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            return delete_api_key(provider);
        }

        let target = HSTRING::from(target_name(provider));
        let mut secret_bytes = trimmed.as_bytes().to_vec();
        let user = HSTRING::from("stealth-screen-local-user");

        let cred = CREDENTIALW {
            Flags: Default::default(),
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_ptr().cast_mut()),
            Comment: PWSTR::null(),
            LastWritten: Default::default(),
            CredentialBlobSize: secret_bytes.len() as u32,
            CredentialBlob: secret_bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: PWSTR::null(),
            UserName: PWSTR(user.as_ptr().cast_mut()),
        };

        unsafe { CredWriteW(&cred, 0) }
            .map_err(|e| format!("CredWriteW failed for provider `{provider}`: {e}"))
    }

    pub fn load_api_key(provider: &str) -> Option<String> {
        let target = HSTRING::from(target_name(provider));
        let mut cred_ptr: *mut CREDENTIALW = std::ptr::null_mut();

        let ok = unsafe { CredReadW(&target, CRED_TYPE_GENERIC, None, &mut cred_ptr) };
        if ok.is_err() || cred_ptr.is_null() {
            return None;
        }

        let extracted = unsafe {
            let cred = &*cred_ptr;
            if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                None
            } else {
                let bytes =
                    slice::from_raw_parts(cred.CredentialBlob, cred.CredentialBlobSize as usize);
                String::from_utf8(bytes.to_vec()).ok()
            }
        };
        unsafe {
            CredFree(cred_ptr.cast());
        }
        extracted.filter(|s| !s.is_empty())
    }

    pub fn delete_api_key(provider: &str) -> Result<(), String> {
        let target = HSTRING::from(target_name(provider));
        let _ = unsafe { CredDeleteW(&target, CRED_TYPE_GENERIC, None) };
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::KEYCHAIN_SERVICE;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    fn account_name(provider: &str) -> String {
        provider.trim().to_ascii_lowercase()
    }

    pub fn store_api_key(provider: &str, secret: &str) -> Result<(), String> {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            return delete_api_key(provider);
        }
        let account = account_name(provider);
        set_generic_password(KEYCHAIN_SERVICE, &account, trimmed.as_bytes())
            .map_err(|e| format!("macOS Keychain save failed for `{provider}`: {e}"))
    }

    pub fn load_api_key(provider: &str) -> Option<String> {
        let account = account_name(provider);
        let bytes = get_generic_password(KEYCHAIN_SERVICE, &account).ok()?;
        String::from_utf8(bytes).ok().filter(|s| !s.is_empty())
    }

    pub fn delete_api_key(provider: &str) -> Result<(), String> {
        let account = account_name(provider);
        let _ = delete_generic_password(KEYCHAIN_SERVICE, &account);
        Ok(())
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod imp {
    use super::target_name;

    pub fn store_api_key(provider: &str, _secret: &str) -> Result<(), String> {
        Err(format!(
            "Secure credential storage unavailable for `{}` on this OS",
            target_name(provider)
        ))
    }

    pub fn load_api_key(_provider: &str) -> Option<String> {
        None
    }

    pub fn delete_api_key(_provider: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Persists a provider API key in OS-native encrypted storage (Windows Credential Manager / macOS Keychain).
pub fn store_api_key(provider: &str, secret: &str) -> Result<(), String> {
    imp::store_api_key(provider, secret)
}

/// Retrieves a provider API key from OS-native encrypted storage if present.
pub fn load_api_key(provider: &str) -> Option<String> {
    imp::load_api_key(provider)
}

/// Removes a stored provider API key from OS-native encrypted storage.
pub fn delete_api_key(provider: &str) -> Result<(), String> {
    imp::delete_api_key(provider)
}

/// Reads simple `KEY=value` lines from `.env` text. It skips blank lines and `#` comments,
/// allows an `export ` prefix, and strips matching single or double quotes around values.
fn parse_dotenv(text: &str) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line
            .strip_prefix("export ")
            .map(str::trim_start)
            .unwrap_or(line);
        let Some((name, raw_value)) = line.split_once('=') else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        let raw_value = raw_value.trim();
        let value = if raw_value.starts_with(['"', '\'']) {
            let quote = raw_value.chars().next().unwrap_or('"');
            raw_value[1..].split(quote).next().unwrap_or("").trim()
        } else {
            raw_value
                .find(" #")
                .map(|idx| raw_value[..idx].trim_end())
                .unwrap_or(raw_value)
        };
        entries.push((name.to_ascii_uppercase(), value.to_string()));
    }
    entries
}

/// Maps a `.env` variable name to its provider ID.
fn dotenv_provider_for(name: &str) -> Option<&'static str> {
    DOTENV_KEY_PROVIDERS
        .iter()
        .find(|(env_name, _)| *env_name == name)
        .map(|(_, provider)| *provider)
}

fn dotenv_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(".env"));
    }
    if let Ok(exe) = std::env::current_exe() {
        for dir in exe.ancestors().skip(1).take(6) {
            candidates.push(dir.join(".env"));
        }
    }
    candidates
}

/// Imports known API keys from the nearest `.env` file into OS storage. A key already saved
/// by the user (Settings -> AI Models) is never replaced. Returns the number of keys imported.
pub fn import_dotenv_keys() -> usize {
    let Some(path) = dotenv_candidates().into_iter().find(|p| p.is_file()) else {
        return 0;
    };
    let Ok(text) = fs::read_to_string(path) else {
        return 0;
    };
    let mut imported = 0;
    for (name, value) in parse_dotenv(&text) {
        let Some(provider) = dotenv_provider_for(&name) else {
            continue;
        };
        if value.is_empty() || load_api_key(provider).is_some() {
            continue;
        }
        if store_api_key(provider, &value).is_ok() {
            imported += 1;
        }
    }
    imported
}

/// Redacts common API key prefixes and bearer secrets before writing diagnostics or logs.
pub fn redact_sensitive_tokens(text: &str) -> String {
    text.split_whitespace()
        .map(|token| {
            let lower = token.to_ascii_lowercase();
            if token.starts_with("AIza")
                || token.starts_with("sk-")
                || token.starts_with("gsk_")
                || lower.starts_with("bearer=")
            {
                "[REDACTED]".to_string()
            } else {
                token.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_sensitive_tokens_masks_provider_secrets() {
        let line = "Authorization failed key sk-1234567890 AIzaSyTest123 bearer=abc";
        let redacted = redact_sensitive_tokens(line);
        assert!(!redacted.contains("sk-1234567890"));
        assert!(!redacted.contains("AIzaSyTest123"));
        assert!(!redacted.contains("bearer=abc"));
        assert!(redacted.contains("[REDACTED]"));
    }

    #[test]
    fn target_name_normalizes_provider_case() {
        assert_eq!(target_name("  Gemini "), "Stealth-Screen:BYOK:gemini");
    }

    #[test]
    fn parse_dotenv_reads_quotes_comments_export_and_blank_values() {
        let text = "# comment\n\nGEMINI_API_KEY=AIza-demo\nexport GROQ_API_KEY=\"gsk_quoted\"\nNVIDIA_API_KEY='nvapi-quoted' # trailing\nMISTRAL_API_KEY=mistral-demo\nOPENAI_API_KEY=\nMALFORMED LINE\n";
        let parsed = parse_dotenv(text);
        assert_eq!(
            parsed,
            vec![
                ("GEMINI_API_KEY".to_string(), "AIza-demo".to_string()),
                ("GROQ_API_KEY".to_string(), "gsk_quoted".to_string()),
                ("NVIDIA_API_KEY".to_string(), "nvapi-quoted".to_string()),
                ("MISTRAL_API_KEY".to_string(), "mistral-demo".to_string()),
                ("OPENAI_API_KEY".to_string(), String::new()),
            ]
        );
    }

    #[test]
    fn dotenv_names_map_to_provider_ids() {
        assert_eq!(dotenv_provider_for("GEMINI_API_KEY"), Some("gemini"));
        assert_eq!(dotenv_provider_for("GROQ_API_KEY"), Some("groq"));
        assert_eq!(dotenv_provider_for("NVIDIA_API_KEY"), Some("nvidia"));
        assert_eq!(dotenv_provider_for("MISTRAL_API_KEY"), Some("mistral"));
        assert_eq!(
            dotenv_provider_for("AZURE_SPEECH_REGION"),
            Some("azure_region")
        );
        assert_eq!(dotenv_provider_for("WHISPER_COMMAND"), None);
    }
}
