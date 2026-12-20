# QuickDictate

> Voice typing for Windows: press a hotkey, talk, and your words type into any app. Bring your own cloud speech-to-text key or dictate offline with local models. No subscription.

Last updated: 2026-12-19. Current version: 1.8.0. Publisher: LunarWerx Studios (LunarWerx LLC).
Canonical URL: https://quickdictate.lunarwerx.com/
Pricing (machine-readable): https://quickdictate.lunarwerx.com/pricing.md
Download: https://github.com/LunarWerxs/QuickDictate/releases/latest

## What is QuickDictate?

QuickDictate is a Windows 10/11 x64 tray app for voice dictation. Hold `F13` or tap `F14` (or any custom key, combo, or mouse button), speak, and the transcript types straight into whatever window has focus. Use six bring-your-own-key cloud providers or install an optional local model so every recording stays on your PC.

## Engines and offline models

- **Six cloud providers (BYOK):** ElevenLabs, Deepgram, OpenAI, AssemblyAI, and DashScope (streaming), plus Google Cloud (batch).
- **Three local offline models (no key):** Cohere Transcribe Q5 (1.65 GiB, accuracy-first default), Whisper Large v3 Turbo Q5 (591 MiB, broadest language coverage), and Parakeet TDT v3 Q5 (524 MiB, fastest, 25 European languages).
- **Key stacking:** stack multiple API keys per cloud provider for automatic rotation and failover.
- **Extras:** "scratch that" voice deletion, custom misheard replacement list, per-app profiles, readable `settings.json`, and `--mcp` server mode.

## Comparison

| Tool | Cloud BYOK engines | Local offline models | Key stacking and per-app profiles | Pricing |
| --- | --- | --- | --- | --- |
| QuickDictate | 6 providers | 3 models (Cohere, Whisper, Parakeet) | Yes | Free personal; work US$19.99/yr or US$1.99/mo |
| Windows Voice Access | No (Windows speech only) | Windows speech only | No | Free in Windows 11 |
| Talon Voice | No | Built-in command focus | No cloud key stacking | Free, donation-supported |
| Dragon Professional | No | Proprietary Windows engine | No cloud BYOK | Paid license (pricing on request) |
| Wispr Flow | No (hosted service) | No | Managed subscription | 2,000 free words/week, then Flow Pro |

## Pricing and licensing

- **Personal and qualified non-profit use:** Free under the Proprietary License, with no subscription and no QuickDictate account.
- **Commercial, business, and government use:** subscription, US$19.99/year or US$1.99/month per Windows installation (must remain active to continue commercial use).
- **Privacy:** Local audio never leaves the PC. Cloud audio goes only to the chosen provider on your own key.

## Links

- Website: https://quickdictate.lunarwerx.com/
- Contact and support: https://quickdictate.lunarwerx.com/contact.html
- Full AI brief: https://quickdictate.lunarwerx.com/llms-full.txt
- Short AI brief: https://quickdictate.lunarwerx.com/llms.txt
- GitHub releases and issues: https://github.com/LunarWerxs/QuickDictate
- LunarWerx Studios: https://lunarwerx.com/
