# Security Policy

Stealth-Screen handles local screen captures, microphone/loopback audio, **Windows Credential Manager** API keys, and signed app updates, so security and user privacy are non-negotiable.

## Supported Versions

| Version | Supported | Notes |
| :--- | :--- | :--- |
| **`2.1.x` (Latest on `main`)** | ✅ Yes | Active security fixes |
| Older versions | ❌ No | Please upgrade to the latest version |

---

## Reporting a Vulnerability (Please Don't Drop It in Public Issues)

If you find a security bug, such as:
- HTML/Markdown XSS or UI injection inside the Answer Deck
- API key leakage in logs, requests, or settings files
- Auto-updater signature bypass (`Minisign`)
- Screen-capture / stealth leaks or privilege issues

**Report it privately:**
1. **Preferred:** Open a private report via GitHub Security Advisories:
   [Report a Vulnerability](https://github.com/aishwary11/Stealth-Screen/security/advisories/new)
2. **Or contact the maintainer privately:** `@aishwary11` on GitHub with clear repro steps, affected version, and proof of concept.

We'll acknowledge reports within a few days, validate the root cause, ship a patch + release cleanly, and credit you if you want!
