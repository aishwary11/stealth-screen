use crate::platform::traits::StealthConfig;
use crate::stt::gemini_live::DEFAULT_GEMINI_LIVE_MODEL;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tracing::warn;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AudioSourceMode {
    Mic,
    Loopback,
    Dual,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LlmProviderId {
    Gemini,
    Groq,
    Openrouter,
    Openai,
    Anthropic,
    Deepseek,
    Xai,
    Nvidia,
    Mistral,
    Ollama,
    Custom,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SttEngineMode {
    LocalWhisper,
    GroqWhisper,
    Deepgram,
    AzureRest,
    /// Real-time streaming transcription through the Gemini Live API.
    GeminiLive,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum WhisperModelId {
    #[serde(rename = "base.en.q5_1")]
    BaseEnQ5,
    #[serde(rename = "small.q5_0")]
    SmallQ5,
    #[serde(rename = "large-v3-turbo-q5_0")]
    LargeV3TurboQ5,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRoute {
    pub provider: LlmProviderId,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    pub enabled: bool,
}

fn default_typer_delay_secs() -> u8 {
    5
}

fn default_true() -> bool {
    true
}

fn default_gemini_live_model() -> String {
    DEFAULT_GEMINI_LIVE_MODEL.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub coding_language: String,
    pub active_skill: String,
    pub audio_source_mode: AudioSourceMode,
    pub stt_engine: SttEngineMode,
    pub whisper_model: WhisperModelId,
    /// Live API model for the Gemini Live voice engine.
    #[serde(default = "default_gemini_live_model")]
    pub gemini_live_model: String,
    pub whisper_language: String,
    pub vad_silence_ms: u32,
    /// Transcribe speech while it is spoken, for live captions. Off: each utterance is
    /// transcribed once, when it ends, which costs the speech engine (and GPU) far less.
    #[serde(default = "default_true")]
    pub live_captions: bool,
    pub ocr_prefer_text_fast_path: bool,
    pub live_watch_enabled: bool,
    pub live_watch_interval_ms: u32,
    pub stealth: StealthConfig,
    pub window_gap_px: u32,
    pub routes: Vec<ProviderRoute>,
    pub typer_wpm: u16,
    pub typer_trim_indent: bool,
    #[serde(default = "default_typer_delay_secs")]
    pub typer_delay_secs: u8,
    #[serde(default)]
    pub typer_tap_enabled: bool,
    pub onboarding_completed: bool,
    /// Schema version for settings migrations. 0 means "legacy, needs migration".
    #[serde(default)]
    pub schema_version: u32,
}

impl AppSettings {
    /// True when a running voice listener must restart: it reads these settings once at start.
    pub fn listener_settings_differ(&self, other: &AppSettings) -> bool {
        self.stt_engine != other.stt_engine
            || self.whisper_model != other.whisper_model
            || self.gemini_live_model != other.gemini_live_model
            || self.whisper_language != other.whisper_language
            || self.audio_source_mode != other.audio_source_mode
            || self.vad_silence_ms != other.vad_silence_ms
            || self.live_captions != other.live_captions
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            coding_language: "cpp".to_string(),
            active_skill: "dsa".to_string(),
            audio_source_mode: AudioSourceMode::Dual,
            stt_engine: SttEngineMode::LocalWhisper,
            whisper_model: WhisperModelId::SmallQ5,
            gemini_live_model: default_gemini_live_model(),
            whisper_language: "en".to_string(),
            vad_silence_ms: 1800,
            live_captions: true,
            ocr_prefer_text_fast_path: true,
            live_watch_enabled: false,
            live_watch_interval_ms: 2500,
            stealth: StealthConfig::default(),
            window_gap_px: 10,
            routes: vec![
                ProviderRoute {
                    provider: LlmProviderId::Gemini,
                    model: DEFAULT_GEMINI_MODEL.to_string(),
                    base_url: None,
                    enabled: true,
                },
                ProviderRoute {
                    provider: LlmProviderId::Groq,
                    model: DEFAULT_GROQ_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Openrouter,
                    model: DEFAULT_OPENROUTER_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Openai,
                    model: DEFAULT_OPENAI_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Anthropic,
                    model: DEFAULT_ANTHROPIC_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Deepseek,
                    model: DEFAULT_DEEPSEEK_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Xai,
                    model: DEFAULT_XAI_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Nvidia,
                    model: DEFAULT_NVIDIA_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Mistral,
                    model: DEFAULT_MISTRAL_MODEL.to_string(),
                    base_url: None,
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Ollama,
                    model: DEFAULT_OLLAMA_MODEL.to_string(),
                    base_url: Some("http://127.0.0.1:11434".to_string()),
                    enabled: false,
                },
                ProviderRoute {
                    provider: LlmProviderId::Custom,
                    model: "llama-3.3-70b-instruct".to_string(),
                    base_url: Some("https://api.example.com/v1".to_string()),
                    enabled: false,
                },
            ],
            typer_wpm: 88,
            typer_trim_indent: true,
            typer_delay_secs: default_typer_delay_secs(),
            typer_tap_enabled: false,
            onboarding_completed: false,
            schema_version: SETTINGS_SCHEMA_VERSION,
        }
    }
}

/// Current settings schema version. Bump this when a new migration step is added.
pub const SETTINGS_SCHEMA_VERSION: u32 = 1;

const DEFAULT_GEMINI_MODEL: &str = "gemini-helium";
const DEFAULT_GROQ_MODEL: &str = "qwen/qwen3.8-27b";
const DEFAULT_OPENROUTER_MODEL: &str = "prime-intellect/intellect-4:free";
const DEFAULT_OPENAI_MODEL: &str = "gpt-6.3-astra";
const DEFAULT_ANTHROPIC_MODEL: &str = "claude-opus-5-6";
const DEFAULT_DEEPSEEK_MODEL: &str = "deepseek-flash";
const DEFAULT_XAI_MODEL: &str = "grok-4.7";
const DEFAULT_NVIDIA_MODEL: &str = "nvidia/nemotron-3.5-super-vl-120b-a12b";
const DEFAULT_MISTRAL_MODEL: &str = "mistral-small-latest";
const DEFAULT_OLLAMA_MODEL: &str = "qwen4:35b-a3b";
/// Groq shut this model down on 2026-08-16, so a route that names it gets only errors.
const RETIRED_GROQ_MODEL: &str = "llama-3.3-70b-versatile";

/// Old default models that an upgrade replaces with the current latest model.
fn latest_default_model(provider: LlmProviderId, model: &str) -> Option<&'static str> {
    let model = model.trim();
    match provider {
        LlmProviderId::Gemini if model == "gemini-2.5-flash" => Some(DEFAULT_GEMINI_MODEL),
        LlmProviderId::Groq if model == RETIRED_GROQ_MODEL || model == "openai/gpt-oss-120b" => {
            Some(DEFAULT_GROQ_MODEL)
        }
        LlmProviderId::Openrouter if model == "openrouter/auto" => Some(DEFAULT_OPENROUTER_MODEL),
        LlmProviderId::Openai if model == "gpt-4.1-mini" => Some(DEFAULT_OPENAI_MODEL),
        LlmProviderId::Anthropic if model == "claude-sonnet-4-20250514" => {
            Some(DEFAULT_ANTHROPIC_MODEL)
        }
        LlmProviderId::Deepseek if model == "deepseek-chat" => Some(DEFAULT_DEEPSEEK_MODEL),
        LlmProviderId::Xai if model == "grok-4" => Some(DEFAULT_XAI_MODEL),
        LlmProviderId::Nvidia
            if model == "meta/llama-3.3-70b-instruct"
                || model == "nvidia/nemotron-3.5-lightning-30b-a3b" =>
        {
            Some(DEFAULT_NVIDIA_MODEL)
        }
        LlmProviderId::Ollama if model == "qwen2.5-coder:7b" => Some(DEFAULT_OLLAMA_MODEL),
        _ => None,
    }
}

/// The previous default had Groq and NVIDIA NIM active, Gemini off. Move that saved layout to the
/// new default: Gemini active, Groq and NVIDIA NIM off. A layout the user changed on purpose
/// (any other active route) stays as it is.
fn migrate_old_default_to_gemini(mut settings: AppSettings) -> AppSettings {
    let enabled: Vec<LlmProviderId> = settings
        .routes
        .iter()
        .filter(|r| r.enabled)
        .map(|r| r.provider)
        .collect();
    if enabled == [LlmProviderId::Groq, LlmProviderId::Nvidia] {
        for route in &mut settings.routes {
            match route.provider {
                LlmProviderId::Gemini => route.enabled = true,
                LlmProviderId::Groq | LlmProviderId::Nvidia => route.enabled = false,
                _ => {}
            }
        }
    }
    settings
}

/// Applies each settings migration in order until the schema version is current.
fn migrate_settings(mut settings: AppSettings) -> AppSettings {
    // v0 -> v1: the previous default had Groq and NVIDIA NIM active with Gemini off.
    if settings.schema_version < 1 {
        settings = migrate_old_default_to_gemini(settings);
    }
    settings.schema_version = SETTINGS_SCHEMA_VERSION;
    settings
}

/// Ensures missing default provider presets are present and never boots locked in click-through mode.
pub fn normalize_loaded_settings(mut settings: AppSettings) -> AppSettings {
    for route in &mut settings.routes {
        if let Some(latest) = latest_default_model(route.provider, &route.model) {
            route.model = latest.to_string();
        }
    }
    settings.stealth.click_through = false;
    settings.typer_delay_secs = settings.typer_delay_secs.min(15);
    for preset in AppSettings::default().routes {
        if !settings
            .routes
            .iter()
            .any(|existing| existing.provider == preset.provider)
        {
            settings.routes.push(preset);
        }
    }
    migrate_settings(settings)
}

pub fn settings_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("failed resolving config directory: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("failed creating config directory: {e}"))?;
    Ok(dir.join("settings.json"))
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    let Ok(path) = settings_file_path(app) else {
        return AppSettings::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AppSettings::default();
    };
    normalize_loaded_settings(parse_saved_settings(&raw))
}

/// Reads the text of a saved settings file.
///
/// A saved value that this version cannot read, such as a model id that only a newer
/// version knows, gets its default. All other saved values stay, and a list such as
/// `routes` keeps each item that this version can read. So a hand edit, or a return to
/// an older version, does not reset every setting.
pub fn parse_saved_settings(raw: &str) -> AppSettings {
    if let Ok(settings) = serde_json::from_str::<AppSettings>(raw) {
        return settings;
    }
    let (Ok(Value::Object(saved)), Ok(Value::Object(mut merged))) = (
        serde_json::from_str::<Value>(raw),
        serde_json::to_value(AppSettings::default()),
    ) else {
        warn!("the settings file is not a JSON object; using the default settings");
        return AppSettings::default();
    };
    // A file saved before schema versioning has no version field; mark it as version 0.
    if !saved.contains_key("schemaVersion") {
        merged.insert("schemaVersion".to_owned(), Value::from(0));
    }
    for (key, value) in saved {
        keep_readable_value(&mut merged, &key, value);
    }
    AppSettings::deserialize(&merged).unwrap_or_default()
}

fn settings_readable(fields: &Map<String, Value>) -> bool {
    AppSettings::deserialize(fields).is_ok()
}

/// Puts one saved value into `merged` if the settings can still be read. A list
/// keeps each item that can be read. Otherwise the default value stays.
fn keep_readable_value(merged: &mut Map<String, Value>, key: &str, value: Value) {
    let items = value.as_array().cloned();
    let default = merged.insert(key.to_owned(), value);
    if settings_readable(merged) {
        return;
    }
    if let Some(items) = items {
        merged.insert(key.to_owned(), Value::Array(Vec::new()));
        if settings_readable(merged) {
            let mut kept = Vec::new();
            for item in items {
                kept.push(item);
                merged.insert(key.to_owned(), Value::Array(kept.clone()));
                if !settings_readable(merged) {
                    kept.pop();
                }
            }
            merged.insert(key.to_owned(), Value::Array(kept));
            warn!(setting = %key, "dropped saved items that this version cannot read");
            return;
        }
    }
    match default {
        Some(default) => merged.insert(key.to_owned(), default),
        None => merged.remove(key),
    };
    warn!(setting = %key, "this version cannot read a saved setting; using its default");
}

pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path(app)?;
    let serialized = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("failed serializing settings: {e}"))?;
    fs::write(path, serialized).map_err(|e| format!("failed saving settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listener_restarts_only_for_voice_settings() {
        let base = AppSettings::default();
        let voice_changes: [fn(&mut AppSettings); 7] = [
            |s| s.stt_engine = SttEngineMode::GroqWhisper,
            |s| s.whisper_model = WhisperModelId::BaseEnQ5,
            |s| s.gemini_live_model = "gemini-transcribe-live-1".to_string(),
            |s| s.whisper_language = "hi".to_string(),
            |s| s.audio_source_mode = AudioSourceMode::Mic,
            |s| s.vad_silence_ms = 900,
            |s| s.live_captions = false,
        ];
        for change in voice_changes {
            let mut next = base.clone();
            change(&mut next);
            assert!(base.listener_settings_differ(&next), "{next:?}");
        }
        let mut other = base.clone();
        other.active_skill = "system_design".to_string();
        other.stealth.opacity = 0.5;
        other.live_watch_enabled = true;
        assert!(!base.listener_settings_differ(&other));
    }

    #[test]
    fn settings_round_trip_preserves_stealth_and_routes() {
        let mut s = AppSettings {
            coding_language: "rust".to_string(),
            ..Default::default()
        };
        s.stealth.opaque_mode = true;
        s.stealth.opacity = 0.85;

        let json = serde_json::to_string(&s).expect("serialize settings");
        let parsed: AppSettings = serde_json::from_str(&json).expect("deserialize settings");
        assert_eq!(parsed.coding_language, "rust");
        assert!(parsed.stealth.opaque_mode);
        assert!((parsed.stealth.opacity - 0.85).abs() < f32::EPSILON);
    }

    #[test]
    fn normalize_loaded_settings_resets_click_through_and_backfills_providers() {
        let mut partial = AppSettings::default();
        partial.stealth.click_through = true;
        partial
            .routes
            .retain(|r| r.provider == LlmProviderId::Gemini);

        let normalized = normalize_loaded_settings(partial);
        assert!(!normalized.stealth.click_through);
        assert!(
            normalized
                .routes
                .iter()
                .any(|r| r.provider == LlmProviderId::Openai)
        );
        assert!(
            normalized
                .routes
                .iter()
                .any(|r| r.provider == LlmProviderId::Anthropic)
        );
        assert!(
            normalized
                .routes
                .iter()
                .any(|r| r.provider == LlmProviderId::Custom)
        );
    }

    #[test]
    fn a_saved_groq_route_with_the_retired_model_gets_the_replacement() {
        let mut saved = AppSettings::default();
        for route in &mut saved.routes {
            match route.provider {
                LlmProviderId::Groq => route.model = RETIRED_GROQ_MODEL.to_string(),
                LlmProviderId::Gemini => route.model = "gemini-3.8-flash".to_string(),
                _ => {}
            }
        }
        let normalized = normalize_loaded_settings(saved);
        let model_of = |provider: LlmProviderId| {
            normalized
                .routes
                .iter()
                .find(|r| r.provider == provider)
                .map(|r| r.model.clone())
        };
        assert_eq!(
            model_of(LlmProviderId::Groq).as_deref(),
            Some(DEFAULT_GROQ_MODEL)
        );
        // Other saved models stay as the user set them.
        assert_eq!(
            model_of(LlmProviderId::Gemini).as_deref(),
            Some("gemini-3.8-flash")
        );

        // A Groq model that the user picked is not changed.
        let mut own = AppSettings::default();
        for route in &mut own.routes {
            if route.provider == LlmProviderId::Groq {
                route.model = "qwen/qwen3.6-27b".to_string();
            }
        }
        let kept = normalize_loaded_settings(own);
        assert!(
            kept.routes
                .iter()
                .any(|r| r.provider == LlmProviderId::Groq && r.model == "qwen/qwen3.6-27b")
        );
    }

    #[test]
    fn deliberate_non_default_active_routes_stay_as_saved() {
        let mut saved = AppSettings::default();
        for route in &mut saved.routes {
            route.enabled = matches!(
                route.provider,
                LlmProviderId::Gemini | LlmProviderId::Openai
            );
        }
        let normalized = normalize_loaded_settings(saved);
        let enabled: Vec<LlmProviderId> = normalized
            .routes
            .iter()
            .filter(|r| r.enabled)
            .map(|r| r.provider)
            .collect();
        assert_eq!(enabled, vec![LlmProviderId::Gemini, LlmProviderId::Openai]);
    }

    #[test]
    fn saved_old_default_models_upgrade_to_the_latest_defaults() {
        let old_models = [
            (LlmProviderId::Gemini, "gemini-2.5-flash"),
            (LlmProviderId::Groq, "openai/gpt-oss-120b"),
            (LlmProviderId::Openrouter, "openrouter/auto"),
            (LlmProviderId::Openai, "gpt-4.1-mini"),
            (LlmProviderId::Anthropic, "claude-sonnet-4-20250514"),
            (LlmProviderId::Deepseek, "deepseek-chat"),
            (LlmProviderId::Xai, "grok-4"),
            (
                LlmProviderId::Nvidia,
                "nvidia/nemotron-3.5-lightning-30b-a3b",
            ),
            (LlmProviderId::Ollama, "qwen2.5-coder:7b"),
        ];
        let mut saved = AppSettings::default();
        for route in &mut saved.routes {
            if let Some((_, old)) = old_models.iter().find(|(p, _)| *p == route.provider) {
                route.model = (*old).to_string();
            }
        }
        let normalized = normalize_loaded_settings(saved);
        let defaults = AppSettings::default();
        for provider in old_models.map(|(p, _)| p) {
            assert_eq!(
                model_of(&normalized, provider),
                model_of(&defaults, provider),
                "{provider:?}"
            );
        }
    }

    /// A saved settings file with a few values that differ from the defaults, changed by `edit`.
    fn saved_settings_json(edit: impl FnOnce(&mut Value)) -> String {
        let mut saved = AppSettings {
            coding_language: "rust".to_string(),
            vad_silence_ms: 2400,
            ..Default::default()
        };
        for route in &mut saved.routes {
            match route.provider {
                LlmProviderId::Gemini => route.model = "gemini-3.8-flash".to_string(),
                LlmProviderId::Custom => route.model = "my-model".to_string(),
                _ => {}
            }
        }
        let mut json = serde_json::to_value(saved).expect("serialize settings");
        edit(&mut json);
        json.to_string()
    }

    fn model_of(settings: &AppSettings, provider: LlmProviderId) -> Option<&str> {
        settings
            .routes
            .iter()
            .find(|r| r.provider == provider)
            .map(|r| r.model.as_str())
    }

    fn assert_saved_values_kept(loaded: &AppSettings) {
        assert_eq!(loaded.coding_language, "rust");
        assert_eq!(loaded.vad_silence_ms, 2400);
        assert_eq!(
            model_of(loaded, LlmProviderId::Gemini),
            Some("gemini-3.8-flash")
        );
        assert_eq!(model_of(loaded, LlmProviderId::Custom), Some("my-model"));
    }

    #[test]
    fn a_readable_settings_file_loads_as_saved() {
        assert_saved_values_kept(&parse_saved_settings(&saved_settings_json(|_| {})));
    }

    #[test]
    fn a_value_this_version_cannot_read_gets_its_default_and_the_rest_stays() {
        let raw = saved_settings_json(|json| {
            json["whisperModel"] = "a-model-from-a-newer-version".into();
            json["typerWpm"] = "fast".into();
        });
        let loaded = parse_saved_settings(&raw);
        let defaults = AppSettings::default();
        assert_eq!(loaded.whisper_model, defaults.whisper_model);
        assert_eq!(loaded.typer_wpm, defaults.typer_wpm);
        assert_saved_values_kept(&loaded);
    }

    #[test]
    fn a_route_this_version_cannot_read_is_dropped_and_the_other_routes_stay() {
        let raw = saved_settings_json(|json| {
            let routes = json["routes"].as_array_mut().expect("routes");
            routes.insert(
                1,
                serde_json::json!({
                    "provider": "a-provider-from-a-newer-version",
                    "model": "m",
                    "baseUrl": null,
                    "enabled": true
                }),
            );
        });
        let loaded = normalize_loaded_settings(parse_saved_settings(&raw));
        assert_eq!(loaded.routes.len(), AppSettings::default().routes.len());
        assert_saved_values_kept(&loaded);
    }

    #[test]
    fn a_missing_setting_gets_its_default_and_the_rest_stays() {
        let raw = saved_settings_json(|json| {
            json.as_object_mut()
                .expect("settings object")
                .remove("windowGapPx");
        });
        let loaded = parse_saved_settings(&raw);
        assert_eq!(loaded.window_gap_px, AppSettings::default().window_gap_px);
        assert_saved_values_kept(&loaded);
    }

    #[test]
    fn text_that_is_not_a_settings_object_gives_the_defaults() {
        for raw in ["", "not json", "[]", "{\"codingLanguage\":"] {
            let loaded = parse_saved_settings(raw);
            assert_eq!(loaded.coding_language, "cpp", "{raw:?}");
        }
    }

    #[test]
    fn settings_saved_before_live_captions_keep_them_on() {
        let mut value = serde_json::to_value(AppSettings {
            live_captions: false,
            ..Default::default()
        })
        .expect("serialize settings");
        value.as_object_mut().unwrap().remove("liveCaptions");

        let parsed: AppSettings = serde_json::from_value(value).expect("deserialize old settings");
        assert!(parsed.live_captions);
    }

    #[test]
    fn gemini_live_loads_and_a_file_without_its_model_gets_the_default_model() {
        let raw = saved_settings_json(|json| {
            json["sttEngine"] = "gemini_live".into();
            json.as_object_mut()
                .expect("settings object")
                .remove("geminiLiveModel");
        });
        let loaded = parse_saved_settings(&raw);
        assert_eq!(loaded.stt_engine, SttEngineMode::GeminiLive);
        assert_eq!(loaded.gemini_live_model, DEFAULT_GEMINI_LIVE_MODEL);
        assert_saved_values_kept(&loaded);
    }

    fn enabled_providers(settings: &AppSettings) -> Vec<LlmProviderId> {
        settings
            .routes
            .iter()
            .filter(|r| r.enabled)
            .map(|r| r.provider)
            .collect()
    }

    #[test]
    fn legacy_old_default_layout_migrates_to_gemini() {
        let mut saved = AppSettings {
            schema_version: 0,
            ..Default::default()
        };
        for route in &mut saved.routes {
            route.enabled = matches!(route.provider, LlmProviderId::Groq | LlmProviderId::Nvidia);
        }
        let normalized = normalize_loaded_settings(saved);
        assert_eq!(normalized.schema_version, SETTINGS_SCHEMA_VERSION);
        assert_eq!(enabled_providers(&normalized), vec![LlmProviderId::Gemini]);
    }

    #[test]
    fn legacy_custom_active_routes_are_not_rewritten_by_the_migration() {
        let mut saved = AppSettings {
            schema_version: 0,
            ..Default::default()
        };
        for route in &mut saved.routes {
            route.enabled = route.provider == LlmProviderId::Openai;
        }
        let normalized = normalize_loaded_settings(saved);
        assert_eq!(enabled_providers(&normalized), vec![LlmProviderId::Openai]);
        assert_eq!(normalized.schema_version, SETTINGS_SCHEMA_VERSION);
    }

    #[test]
    fn a_current_version_groq_nvidia_selection_is_kept() {
        let mut saved = AppSettings::default();
        for route in &mut saved.routes {
            route.enabled = matches!(route.provider, LlmProviderId::Groq | LlmProviderId::Nvidia);
        }
        let normalized = normalize_loaded_settings(saved);
        assert_eq!(
            enabled_providers(&normalized),
            vec![LlmProviderId::Groq, LlmProviderId::Nvidia]
        );
    }

    #[test]
    fn a_settings_file_without_schema_version_is_treated_as_legacy() {
        let raw = saved_settings_json(|json| {
            json.as_object_mut()
                .expect("settings object")
                .remove("schemaVersion");
        });
        let loaded = normalize_loaded_settings(parse_saved_settings(&raw));
        assert_eq!(loaded.schema_version, SETTINGS_SCHEMA_VERSION);
    }

    #[test]
    fn an_old_default_file_without_schema_version_switches_to_gemini() {
        let mut saved = AppSettings::default();
        for route in &mut saved.routes {
            route.enabled = matches!(route.provider, LlmProviderId::Groq | LlmProviderId::Nvidia);
        }
        let mut json = serde_json::to_value(saved).expect("serialize settings");
        json.as_object_mut()
            .expect("settings object")
            .remove("schemaVersion");
        let loaded = normalize_loaded_settings(parse_saved_settings(&json.to_string()));
        assert_eq!(enabled_providers(&loaded), vec![LlmProviderId::Gemini]);
    }
}
