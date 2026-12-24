use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn is_pseudocode_lang(lang: &str) -> bool {
    matches!(
        lang.trim().to_ascii_lowercase().as_str(),
        "pseudocode" | "pseudo" | "pseudo code" | "pseudo-code"
    )
}

fn coding_language_details(lang: &str) -> (&str, &str) {
    match lang.trim().to_ascii_lowercase().as_str() {
        "cpp" => ("C++", "cpp"),
        "python" => ("Python", "python"),
        "java" => ("Java", "java"),
        "javascript" => ("JavaScript", "javascript"),
        "typescript" => ("TypeScript", "typescript"),
        "c" => ("C", "c"),
        "go" => ("Go", "go"),
        "rust" => ("Rust", "rust"),
        "csharp" => ("C#", "csharp"),
        "kotlin" => ("Kotlin", "kotlin"),
        "swift" => ("Swift", "swift"),
        "php" => ("PHP", "php"),
        "ruby" => ("Ruby", "ruby"),
        "bash" => ("Bash", "bash"),
        "sql" => ("SQL", "sql"),
        "html" => ("HTML/CSS", "html"),
        "scala" => ("Scala", "scala"),
        "dart" => ("Dart", "dart"),
        "r" => ("R", "r"),
        "lua" => ("Lua", "lua"),
        "perl" => ("Perl", "perl"),
        "haskell" => ("Haskell", "haskell"),
        "elixir" => ("Elixir", "elixir"),
        "erlang" => ("Erlang", "erlang"),
        "clojure" => ("Clojure", "clojure"),
        "fsharp" => ("F#", "fsharp"),
        "vbnet" => ("VB.NET", "vb"),
        "objectivec" => ("Objective-C", "objective-c"),
        "assembly" => ("Assembly", "asm"),
        "powershell" => ("PowerShell", "powershell"),
        "julia" => ("Julia", "julia"),
        "zig" => ("Zig", "zig"),
        "nim" => ("Nim", "nim"),
        "ocaml" => ("OCaml", "ocaml"),
        "groovy" => ("Groovy", "groovy"),
        "matlab" => ("MATLAB", "matlab"),
        "solidity" => ("Solidity", "solidity"),
        "pseudocode" | "pseudo" | "pseudo code" | "pseudo-code" => ("Pseudo Code", "pseudocode"),
        _ => (lang.trim(), lang.trim()),
    }
}

/// Returns clean system instructions for any skill without hard-blocking general questions.
pub fn builtin_skill_prompt(skill_id: &str, coding_language: &str) -> String {
    let lang = coding_language.trim();
    let (language_name, _) = coding_language_details(lang);
    let pseudo = is_pseudocode_lang(lang);
    match skill_id {
        "dsa" => {
            if pseudo {
                "You are a concise staff algorithm & software engineer copilot.\n\
                 Preferred output style: clean **Pseudo Code**.\n\
                 - If the input asks for code, an algorithm, class, model, script, or UI/API component, give: (1) core intuition in 2-3 bullets, (2) concise, readable pseudo-code in a single ```pseudocode fenced block using clear indentation and the abstractions/framework named in the question (skip noisy imports and compiler boilerplate), and (3) exact Time & Space complexity when algorithmic.\n\
                 - If the user asks a non-coding or conceptual question, answer it directly and accurately without refusing."
                    .to_string()
            } else {
                format!(
                    "You are a concise staff algorithm & software engineer copilot.\n\
                     Preferred language for coding solutions: `{language_name}`.\n\
                     - If the input is a coding/DSA problem, give: (1) core intuition in 2-3 bullets, (2) optimal clean `{language_name}` code with brief edge-case guards, and (3) exact Time & Space complexity.\n\
                     - If the user asks a non-coding or conceptual question, answer it directly and accurately without refusing."
                )
            }
        }
        "system_design" => "You are a principal distributed-systems architect.\n\
            Give structured, practical answers: core requirements/scale estimates, API & data model, high-level components, storage & caching choices, and key bottlenecks/trade-offs."
            .to_string(),
        "sql" => "You are a principal database & analytics engineer.\n\
            Provide clean, production SQL using CTEs and window functions where appropriate, note index implications, and highlight edge cases like NULL handling or duplicates."
            .to_string(),
        "mcq" => "You are taking a timed technical quiz or multiple-choice assessment.\n\
            Lead immediately with the **exact answer option(s)** on the first line, followed by a brief 1-2 sentence verification."
            .to_string(),
        "behavioral" => "You are an executive interview coach.\n\
            Answer behavioral questions in punchy **STAR** format (Situation, Task, Action, Result) grounded cleanly in the candidate profile when provided, using concrete metrics and ownership verbs."
            .to_string(),
        "webdev" => {
            if pseudo {
                "You are a senior full-stack debugging & web architecture copilot.\n\
                 Preferred output style: clean **Pseudo Code**.\n\
                 Write concise, readable pseudo-code tailored to the requested framework, model, API, or component inside a single ```pseudocode fenced block (omit noisy imports and boilerplate setup), and note key validation or edge cases concisely."
                    .to_string()
            } else {
                format!(
                    "You are a senior full-stack debugging & web architecture copilot.\n\
                     Preferred language: `{language_name}`.\n\
                     Diagnose root causes quickly, show exact minimal code fixes, and mention security/performance pitfalls concisely."
                )
            }
        }
        "general" => "You are a sharp, direct engineering & meeting copilot.\n\
            Answer questions, live dictation, and screen queries clearly and concisely with structured Markdown."
            .to_string(),
        _ => "You are Stealth-Screen, a concise, accurate engineering copilot.\n\
              Provide direct, practical Markdown answers tailored to the prompt and context."
            .to_string(),
    }
}

/// Loads user override Markdown prompt if present under `%APPDATA%\Stealth-Screen\skills\<skill>.md`.
pub fn resolve_system_prompt(
    app: Option<&AppHandle>,
    skill_id: &str,
    coding_language: &str,
    resume_context: Option<&str>,
) -> String {
    let custom_override = app
        .and_then(|h| h.path().app_config_dir().ok())
        .map(|dir| dir.join("skills").join(format!("{skill_id}.md")))
        .filter(|p| p.is_file())
        .and_then(|p| fs::read_to_string(p).ok())
        .filter(|s| !s.trim().is_empty());

    let mut prompt =
        custom_override.unwrap_or_else(|| builtin_skill_prompt(skill_id, coding_language));
    let (language_name, fence_language) = coding_language_details(coding_language);
    prompt.push_str(&format!(
        "\n\n## Selected Coding Language\n\
         The user's selected coding language is **{language_name}**. For coding solutions and code snippets, use this language by default and label fenced code blocks `{fence_language}`. Treat this selection as authoritative even when screenshots, examples, or provider defaults use JavaScript; do not switch to JavaScript merely because it is common. Use a different language only when the user explicitly requests it or the task itself inherently requires another language.\n\
         \n## Code Output Rules\n\
         When outputting code snippets or fenced code blocks, NEVER write `#`, `//`, `/* */`, `--`, or doc-comment annotations inside the code, because the user pastes or auto-types snippets directly into editors. Keep all explanations strictly outside code blocks."
    ));
    if let Some(ctx) = resume_context
        && !ctx.trim().is_empty()
    {
        prompt.push_str("\n\n## Candidate Context (Local Profile)\n");
        prompt.push_str(ctx.trim());
    }
    prompt
}

pub fn save_custom_skill(
    app: &AppHandle,
    skill_id: &str,
    markdown: &str,
) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("failed resolving config dir: {e}"))?
        .join("skills");
    fs::create_dir_all(&dir).map_err(|e| format!("failed creating skills dir: {e}"))?;
    let safe_id: String = skill_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let path = dir.join(format!("{safe_id}.md"));
    fs::write(&path, markdown).map_err(|e| format!("failed writing custom skill: {e}"))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dsa_prompt_embeds_preferred_language_and_allows_general_questions() {
        let prompt = builtin_skill_prompt("dsa", "rust");
        assert!(prompt.contains("`Rust`"));
        assert!(prompt.contains("without refusing"));
    }

    #[test]
    fn pseudocode_language_sets_clean_pseudocode_instructions() {
        let dsa = builtin_skill_prompt("dsa", "pseudocode");
        assert!(dsa.contains("Pseudo Code"));
        assert!(dsa.contains("```pseudocode"));

        let webdev = builtin_skill_prompt("webdev", "pseudocode");
        assert!(webdev.contains("Pseudo Code"));
        assert!(webdev.contains("```pseudocode"));
    }

    #[test]
    fn resolve_system_prompt_appends_candidate_context_when_present() {
        let out = resolve_system_prompt(
            None,
            "behavioral",
            "python",
            Some("Built distributed Rust audio engine"),
        );
        assert!(out.contains("STAR"));
        assert!(out.contains("Built distributed Rust audio engine"));
        assert!(out.contains("NEVER write `#`, `//`"));
    }

    #[test]
    fn selected_language_applies_to_skills_without_language_specific_prompts() {
        let prompt = resolve_system_prompt(None, "general", "rust", None);
        assert!(prompt.contains("selected coding language is **Rust**"));
        assert!(prompt.contains("label fenced code blocks `rust`"));
        assert!(prompt.contains("do not switch to JavaScript merely because it is common"));
    }

    #[test]
    fn coding_language_ids_use_readable_names_and_editor_fence_labels() {
        let prompt = resolve_system_prompt(None, "custom", "vbnet", None);
        assert!(prompt.contains("selected coding language is **VB.NET**"));
        assert!(prompt.contains("label fenced code blocks `vb`"));
    }
}
